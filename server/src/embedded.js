// 单文件二进制（bun build --compile）要带上的静态资源：管理后台、数据库迁移。
// 开发时（bun src/index.ts）这些 import 指向仓库里的文件，改了刷新就能看到；编译时打进二进制。
// 新增后台文件或迁移时要加在这里（test/embedded.test.ts 会检查有没有漏）。
// 用 JS 写是因为 TS 不认 import 属性 type: "file"；类型见 embedded.d.ts。
import adminIndex from "../admin/index.html" with { type: "file" };
import adminApp from "../admin/app.js" with { type: "file" };
import adminStyle from "../admin/style.css" with { type: "file" };
import journal from "../drizzle/meta/_journal.json" with { type: "json" };
import m0000 from "../drizzle/0000_init.sql" with { type: "text" };
import m0001 from "../drizzle/0001_libraries.sql" with { type: "text" };
import m0002 from "../drizzle/0002_series.sql" with { type: "text" };

/** 后台文件名 → 文件路径（开发时是仓库里的路径，编译后是 /$bunfs/ 下的路径） */
export const ADMIN_FILES = {
  "index.html": adminIndex,
  "app.js": adminApp,
  "style.css": adminStyle,
};

/** drizzle 迁移：journal 和每个迁移的 SQL 原文 */
export const MIGRATIONS = {
  journal,
  sql: {
    "0000_init": m0000,
    "0001_libraries": m0001,
    "0002_series": m0002,
  },
};
