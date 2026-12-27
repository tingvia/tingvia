// 前端打包：管理后台（admin/ → admin/dist，挂在 /admin/）和网页收听（web/ → web/dist，挂在 /），React、Tailwind 都在这一步处理。
// 两个前端共用这一个脚本：网页收听复用后台的主题、组件和 i18n 工具（直接 import ../admin/src/...），一起打包、一起嵌入。
// index.html / index.js / index.css 文件名固定；图片、字体等素材带内容 hash（可以长缓存）。
// 打包完各写一份产物清单 src/embedded-admin.js / src/embedded-web.js，逐个 import 产物，单文件二进制靠它把前端嵌进去（不进 git）；
// 引用路径带各自的前缀（/admin/、/）。
//   bun admin/build.ts            打包一次（压缩）
//   bun admin/build.ts --reuse    浏览器测试和联调脚本用：设了 SKIP_BUILD=1、产物又在，就不重新打包（几个脚本并行时不会互相打坏）
//   bun admin/build.ts --watch    开发：源码一改就重新打包（不压缩），服务端每次都从磁盘读，刷新就能看到
//   bun admin/build.ts --watch --serve
//                                 bun run dev：打包一次后再启动服务端（bun --watch src/index.ts），
//                                 服务端是这里的子进程，Ctrl+C 一起退出，不会留下没人管的监听进程
import tailwind from "bun-plugin-tailwind";
import { copyFile, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { watch } from "node:fs";
import { basename, dirname, join } from "node:path";

const SERVER = join(import.meta.dir, "..");

/**
 * publicDir：原样复制到 dist 的文件（PWA 的 manifest、图标、sw.js 要固定地址，不能带 hash）；
 * head：打包后加进 index.html <head> 的标签（引用 publicDir 里的文件，Bun 打包 HTML 时会试图解析这些地址，所以不写在源文件里）
 */
type Frontend = { name: "admin" | "web"; root: string; dist: string; embed: string; exportName: string; publicPath: string; publicDir?: string; head?: string };
export const FRONTENDS: Frontend[] = [
  { name: "admin", root: join(SERVER, "admin"), dist: join(SERVER, "admin/dist"), embed: join(SERVER, "src/embedded-admin.js"), exportName: "ADMIN_FILES", publicPath: "/admin/" },
  { name: "web", root: join(SERVER, "web"), dist: join(SERVER, "web/dist"), embed: join(SERVER, "src/embedded-web.js"), exportName: "WEB_FILES", publicPath: "/", publicDir: join(SERVER, "web/public"),
    head: '<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon-192.png" type="image/png"><link rel="apple-touch-icon" href="/apple-touch-icon.png">' },
];

/** 打包全部前端 */
export async function buildFrontends({ dev = false } = {}) {
  for (const f of FRONTENDS) await buildOne(f, dev);
}

async function buildOne(f: Frontend, dev: boolean) {
  if (!dev) await rm(f.dist, { recursive: true, force: true });
  const result = await Bun.build({
    entrypoints: [join(f.root, "index.html")],
    outdir: f.dist,
    minify: !dev,
    publicPath: f.publicPath,
    naming: { entry: "[name].[ext]", chunk: "[name].[ext]", asset: "[name]-[hash].[ext]" },
    plugins: [tailwind],
    define: { "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production") },
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error(f.name === "admin" ? "管理后台打包失败" : "网页收听打包失败");
  }
  const names = result.outputs.map((o) => basename(o.path));
  if (f.head) {
    const html = join(f.dist, "index.html");
    await writeFile(html, (await Bun.file(html).text()).replace("</head>", `${f.head}</head>`));
  }
  if (f.publicDir) {
    for (const file of await readdir(f.publicDir)) {
      if (names.includes(file)) throw new Error(`${f.publicDir}/${file} 和打包产物重名`);
      await copyFile(join(f.publicDir, file), join(f.dist, file));
      names.push(file);
    }
  }
  names.sort();
  // 开发时不清空 dist：素材一改 hash 就变，旧文件删掉，免得越积越多、也免得嵌入清单和目录对不上
  for (const file of await readdir(f.dist)) if (!names.includes(file)) await rm(join(f.dist, file), { force: true });
  await writeEmbedList(f, names);
}

/** 产物清单 → src/embedded-<name>.js（with { type: "file" }：编译时打进二进制，开发时就是 dist 里的路径） */
async function writeEmbedList(f: Frontend, names: string[]) {
  const rel = f.name === "admin" ? "../admin/dist" : "../web/dist";
  const lines = [
    `// 由 admin/build.ts 生成，别手改（不进 git）。${f.name === "admin" ? "管理后台" : "网页收听"}打包产物，src/embedded.js 从这里导出 ${f.exportName}`,
    ...names.map((n, i) => `import f${i} from "${rel}/${n}" with { type: "file" };`),
    `export const ${f.exportName} = {`,
    ...names.map((n, i) => `  ${JSON.stringify(n)}: f${i},`),
    "};",
    "",
  ];
  const text = lines.join("\n");
  // 内容没变不重写：bun --watch 盯着 src/，每次重新打包都改它会让服务端白白重启
  const old = await Bun.file(f.embed).text().catch(() => "");
  if (old === text) return;
  // Docker 的打包阶段只复制了 admin/、web/，没有 src/ 目录
  await mkdir(dirname(f.embed), { recursive: true });
  await writeFile(f.embed, text);
}

const built = async () => (await Promise.all(FRONTENDS.flatMap((f) => [join(f.dist, "index.html"), f.embed]).map((p) => Bun.file(p).exists()))).every(Boolean);

if (import.meta.main && process.argv.includes("--reuse") && process.env.SKIP_BUILD === "1" && (await built())) {
  console.log("[frontend] SKIP_BUILD=1：用已有的产物");
} else if (import.meta.main) {
  const dev = process.argv.includes("--watch");
  const run = async () => {
    const t = performance.now();
    try {
      await buildFrontends({ dev });
      console.log(`[frontend] 已打包到 admin/dist、web/dist（${Math.round(performance.now() - t)} ms）`);
      return true;
    } catch (err) {
      console.error(`[frontend] ${(err as Error).message}`);
      if (!dev) process.exit(1);
      return false;
    }
  };
  const ok = await run();
  if (dev && process.argv.includes("--serve")) {
    if (!ok) process.exit(1); // 第一次就打包失败：没有产物，服务端起不来
    const server = Bun.spawn(["bun", "--watch", "src/index.ts"], { cwd: SERVER, stdio: ["inherit", "inherit", "inherit"] });
    // Ctrl+C 会同时发给服务端（同一个进程组）；被单独 kill 时也带上服务端
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { server.kill(sig); process.exit(0); });
    server.exited.then((code) => process.exit(code ?? 1));
  }
  if (dev) {
    let timer: Timer | undefined;
    const again = () => { clearTimeout(timer); timer = setTimeout(run, 80); };
    for (const f of FRONTENDS) {
      watch(join(f.root, "src"), { recursive: true }, again);
      watch(join(f.root, "index.html"), again);
      if (f.publicDir) watch(f.publicDir, again);
    }
  }
}
