import { existsSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_DIST, ADMIN_EMBED, buildAdmin } from "../admin/build";

// 已经打包过就不再打包：每次跑测试（哪怕只跑一个文件）都完整打包太慢，
// 而且会删掉 bun run dev 正在用的 admin/dist。测试只关心产物在不在，要新的产物先 bun run build:admin
if (!existsSync(ADMIN_EMBED) || !["index.html", "index.js", "index.css"].every((f) => existsSync(join(ADMIN_DIST, f)))) await buildAdmin();
