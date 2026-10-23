// 管理后台打包：admin/index.html + admin/src → admin/dist（React、Tailwind 都在这一步处理）。
// 产物文件名固定（index.html / index.js / index.css），src/embedded.js 按名字把它们嵌进单文件二进制；
// 后台只在 /admin/ 下提供，所以引用路径都带 /admin/ 前缀。
//   bun admin/build.ts            打包一次（压缩）
//   bun admin/build.ts --watch    开发：源码一改就重新打包（不压缩），服务端每次都从磁盘读，刷新就能看到
//   bun admin/build.ts --watch --serve
//                                 bun run dev：打包一次后再启动服务端（bun --watch src/index.ts），
//                                 服务端是这里的子进程，Ctrl+C 一起退出，不会留下没人管的监听进程
import tailwind from "bun-plugin-tailwind";
import { rm } from "node:fs/promises";
import { watch } from "node:fs";
import { join } from "node:path";

const ROOT = import.meta.dir;
export const ADMIN_DIST = join(ROOT, "dist");

export async function buildAdmin({ dev = false } = {}) {
  if (!dev) await rm(ADMIN_DIST, { recursive: true, force: true });
  const result = await Bun.build({
    entrypoints: [join(ROOT, "index.html")],
    outdir: ADMIN_DIST,
    minify: !dev,
    publicPath: "/admin/",
    naming: { entry: "[name].[ext]", chunk: "[name].[ext]", asset: "[name].[ext]" },
    plugins: [tailwind],
    define: { "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production") },
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error("管理后台打包失败");
  }
  return result.outputs.map((o) => o.path);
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
