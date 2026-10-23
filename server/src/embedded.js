// 单文件二进制（bun build --compile）要带上的静态资源：管理后台、数据库迁移。
// 后台是 admin/build.ts 打包出来的 admin/dist（先打包再启动：bun run dev / bun run start；测试前没打包过会自动打包）。
// 开发时这些 import 指向仓库里的文件，重新打包后刷新就能看到；编译时打进二进制。
// 新增迁移时要加在这里（test/embedded.test.ts 会检查有没有漏，也会检查后台产物都嵌入了）。
// 用 JS 写是因为 TS 不认 import 属性 type: "file"；类型见 embedded.d.ts。
import adminIndex from "../admin/dist/index.html" with { type: "file" };
import adminScript from "../admin/dist/index.js" with { type: "file" };
import adminStyle from "../admin/dist/index.css" with { type: "file" };
import journal from "../drizzle/meta/_journal.json" with { type: "json" };
import m0000 from "../drizzle/0000_init.sql" with { type: "text" };
import m0001 from "../drizzle/0001_libraries.sql" with { type: "text" };
import m0002 from "../drizzle/0002_series.sql" with { type: "text" };
import m0003 from "../drizzle/0003_home.sql" with { type: "text" };

/** 后台文件名 → 文件路径（开发时是仓库里的路径，编译后是 /$bunfs/ 下的路径） */
export const ADMIN_FILES = {
  "index.html": adminIndex,
  "index.js": adminScript,
  "index.css": adminStyle,
};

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
