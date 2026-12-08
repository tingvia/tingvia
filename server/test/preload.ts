import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildFrontends, FRONTENDS } from "../admin/build";

// 已经打包过就不再打包：每次跑测试（哪怕只跑一个文件）都完整打包太慢，
// 而且会删掉 bun run dev 正在用的 admin/dist、web/dist。测试只关心产物在不在，要新的产物先 bun run build:admin
const built = FRONTENDS.every((f) => existsSync(f.embed) && ["index.html", "index.js", "index.css"].every((n) => existsSync(join(f.dist, n))));
if (!built) await buildFrontends();
