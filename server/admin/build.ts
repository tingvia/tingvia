// 管理后台打包：admin/index.html + admin/src → admin/dist（React、Tailwind 都在这一步处理）。
// index.html / index.js / index.css 文件名固定；图片、字体等素材带内容 hash（可以长缓存）。
// 打包完写一份 src/embedded-admin.js，逐个 import 产物，单文件二进制靠它把后台嵌进去（这个文件不进 git）；
// 后台只在 /admin/ 下提供，所以引用路径都带 /admin/ 前缀。
//   bun admin/build.ts            打包一次（压缩）
//   bun admin/build.ts --watch    开发：源码一改就重新打包（不压缩），服务端每次都从磁盘读，刷新就能看到
//   bun admin/build.ts --watch --serve
//                                 bun run dev：打包一次后再启动服务端（bun --watch src/index.ts），
//                                 服务端是这里的子进程，Ctrl+C 一起退出，不会留下没人管的监听进程
import tailwind from "bun-plugin-tailwind";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { watch } from "node:fs";
import { basename, dirname, join } from "node:path";

const ROOT = import.meta.dir;
export const ADMIN_DIST = join(ROOT, "dist");
export const ADMIN_EMBED = join(ROOT, "../src/embedded-admin.js");

export async function buildAdmin({ dev = false } = {}) {
  if (!dev) await rm(ADMIN_DIST, { recursive: true, force: true });
  const result = await Bun.build({
    entrypoints: [join(ROOT, "index.html")],
    outdir: ADMIN_DIST,
    minify: !dev,
    publicPath: "/admin/",
    naming: { entry: "[name].[ext]", chunk: "[name].[ext]", asset: "[name]-[hash].[ext]" },
    plugins: [tailwind],
    define: { "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production") },
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error("管理后台打包失败");
  }
  const names = result.outputs.map((o) => basename(o.path)).sort();
  // 开发时不清空 dist：素材一改 hash 就变，旧文件删掉，免得越积越多、也免得嵌入清单和目录对不上
  for (const f of await readdir(ADMIN_DIST)) if (!names.includes(f)) await rm(join(ADMIN_DIST, f), { force: true });
  await writeEmbedList(names);
  return result.outputs.map((o) => o.path);
}

/** 产物清单 → src/embedded-admin.js（with { type: "file" }：编译时打进二进制，开发时就是 dist 里的路径） */
async function writeEmbedList(names: string[]) {
  const lines = [
    "// 由 admin/build.ts 生成，别手改（不进 git）。管理后台打包产物，src/embedded.js 从这里导出 ADMIN_FILES",
    ...names.map((n, i) => `import f${i} from "../admin/dist/${n}" with { type: "file" };`),
    "export const ADMIN_FILES = {",
    ...names.map((n, i) => `  ${JSON.stringify(n)}: f${i},`),
    "};",
    "",
  ];
  const text = lines.join("\n");
  // 内容没变不重写：bun --watch 盯着 src/，每次重新打包都改它会让服务端白白重启
  const old = await Bun.file(ADMIN_EMBED).text().catch(() => "");
  if (old === text) return;
  // Docker 的打包阶段只复制了 admin/，没有 src/ 目录
  await mkdir(dirname(ADMIN_EMBED), { recursive: true });
  await writeFile(ADMIN_EMBED, text);
}

if (import.meta.main) {
  const dev = process.argv.includes("--watch");
  const run = async () => {
    const t = performance.now();
    try {
      await buildAdmin({ dev });
      console.log(`[admin] 已打包到 admin/dist（${Math.round(performance.now() - t)} ms）`);
      return true;
    } catch (err) {
      console.error(`[admin] ${(err as Error).message}`);
      if (!dev) process.exit(1);
      return false;
    }
  };
  const ok = await run();
  if (dev && process.argv.includes("--serve")) {
    if (!ok) process.exit(1); // 第一次就打包失败：没有产物，服务端起不来
    const server = Bun.spawn(["bun", "--watch", "src/index.ts"], { cwd: join(ROOT, ".."), stdio: ["inherit", "inherit", "inherit"] });
    // Ctrl+C 会同时发给服务端（同一个进程组）；被单独 kill 时也带上服务端
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { server.kill(sig); process.exit(0); });
    server.exited.then((code) => process.exit(code ?? 1));
  }
  if (dev) {
    let timer: Timer | undefined;
    const again = () => { clearTimeout(timer); timer = setTimeout(run, 80); };
    watch(join(ROOT, "src"), { recursive: true }, again);
    watch(join(ROOT, "index.html"), again);
  }
}
