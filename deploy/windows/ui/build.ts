// 打包小程序的界面 → ui/dist。主题、组件、插画、字体直接用管理后台的（server/admin），不另存一份。
//   bun build.ts             正式打包
//   bun build.ts --preview   另外打一份假数据的预览页 dist-preview/，在浏览器里看各个画面（见 src/preview.tsx）
import { existsSync } from "node:fs";
import { rm, symlink } from "node:fs/promises";
import { join } from "node:path";

const UI = import.meta.dir;
const SERVER = join(UI, "../../../server");

// React、Tailwind 用服务端装好的那份
if (!existsSync(join(SERVER, "node_modules/react"))) throw new Error("先在 server/ 里跑 bun install");
if (!existsSync(join(UI, "node_modules"))) {
  await rm(join(UI, "node_modules"), { force: true });
  await symlink(join(SERVER, "node_modules"), join(UI, "node_modules"), "junction");
  // 这个进程已经记住「没有 node_modules」了，换一个进程打包
  process.exit(Bun.spawnSync([process.execPath, import.meta.path, ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] }).exitCode ?? 1);
}
const { default: tailwind } = await import(join(SERVER, "node_modules/bun-plugin-tailwind"));

async function build(entry: string, outdir: string) {
  await rm(outdir, { recursive: true, force: true });
  const result = await Bun.build({
    entrypoints: [join(UI, entry)],
    outdir,
    minify: true,
    publicPath: "./",
    naming: { entry: "index.[ext]", chunk: "[name].[ext]", asset: "[name]-[hash].[ext]" },
    plugins: [tailwind],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
}

await build("index.html", join(UI, "dist"));
if (process.argv.includes("--preview")) await build("preview.html", join(UI, "dist-preview"));
