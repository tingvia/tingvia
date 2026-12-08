// 单文件二进制（bun build --compile）要带上的静态资源：管理后台、网页收听、数据库迁移。
// 前端是 admin/build.ts 打包出来的 admin/dist、web/dist，产物清单由它生成到 embedded-admin.js、embedded-web.js
// （先打包再启动：bun run dev / bun run start；测试前没打包过会自动打包）。
// 开发时这些 import 指向仓库里的文件，重新打包后刷新就能看到；编译时打进二进制。
// 新增迁移时要加在这里（test/embedded.test.ts 会检查有没有漏，也会检查后台产物都嵌入了）。
// 用 JS 写是因为 TS 不认 import 属性 type: "file"；类型见 embedded.d.ts。
export { ADMIN_FILES } from "./embedded-admin.js";
export { WEB_FILES } from "./embedded-web.js";
import journal from "../drizzle/meta/_journal.json" with { type: "json" };
import m0000 from "../drizzle/0000_init.sql" with { type: "text" };
import m0001 from "../drizzle/0001_libraries.sql" with { type: "text" };
import m0002 from "../drizzle/0002_series.sql" with { type: "text" };
import m0003 from "../drizzle/0003_home.sql" with { type: "text" };

/** drizzle 迁移：journal 和每个迁移的 SQL 原文 */
export const MIGRATIONS = {
  journal,
  sql: {
    "0000_init": m0000,
    "0001_libraries": m0001,
    "0002_series": m0002,
    "0003_home": m0003,
  },
};
