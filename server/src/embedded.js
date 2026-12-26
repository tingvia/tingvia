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
import m0004 from "../drizzle/0004_tts.sql" with { type: "text" };
import m0005 from "../drizzle/0005_agents.sql" with { type: "text" };
import m0006 from "../drizzle/0006_computers.sql" with { type: "text" };
import m0007 from "../drizzle/0007_follow.sql" with { type: "text" };

import workerProgram from "../tts-worker/tingvia_tts.py" with { type: "file" };
import workerReadme from "../tts-worker/README.md" with { type: "file" };
import workerConnect from "../tts-worker/connect.sh" with { type: "file" };
import workerVoices from "../tts-worker/voices/voices.json" with { type: "file" };
import v_arthur from "../tts-worker/voices/arthur.flac" with { type: "file" };
import v_cedar from "../tts-worker/voices/cedar.flac" with { type: "file" };
import v_claire from "../tts-worker/voices/claire.flac" with { type: "file" };
import v_clara from "../tts-worker/voices/clara.flac" with { type: "file" };
import v_emma from "../tts-worker/voices/emma.flac" with { type: "file" };
import v_hazel from "../tts-worker/voices/hazel.flac" with { type: "file" };
import v_james from "../tts-worker/voices/james.flac" with { type: "file" };
import v_lan from "../tts-worker/voices/lan.flac" with { type: "file" };
import v_ming from "../tts-worker/voices/ming.flac" with { type: "file" };
import v_ning from "../tts-worker/voices/ning.flac" with { type: "file" };
import v_reed from "../tts-worker/voices/reed.flac" with { type: "file" };
import v_river from "../tts-worker/voices/river.flac" with { type: "file" };
import v_shu from "../tts-worker/voices/shu.flac" with { type: "file" };
import v_su from "../tts-worker/voices/su.flac" with { type: "file" };
import v_summer from "../tts-worker/voices/summer.flac" with { type: "file" };
import v_wen from "../tts-worker/voices/wen.flac" with { type: "file" };
import v_yun from "../tts-worker/voices/yun.flac" with { type: "file" };
import v_zhou from "../tts-worker/voices/zhou.flac" with { type: "file" };

/** 语音程序：电脑从服务端下载，版本总是一致 */
export const WORKER_CONNECT = workerConnect;
export const WORKER_FILES = {
  "tingvia_tts.py": workerProgram,
  "README.md": workerReadme,
  "voices/voices.json": workerVoices,
  "voices/arthur.flac": v_arthur,
  "voices/cedar.flac": v_cedar,
  "voices/claire.flac": v_claire,
  "voices/clara.flac": v_clara,
  "voices/emma.flac": v_emma,
  "voices/hazel.flac": v_hazel,
  "voices/james.flac": v_james,
  "voices/lan.flac": v_lan,
  "voices/ming.flac": v_ming,
  "voices/ning.flac": v_ning,
  "voices/reed.flac": v_reed,
  "voices/river.flac": v_river,
  "voices/shu.flac": v_shu,
  "voices/su.flac": v_su,
  "voices/summer.flac": v_summer,
  "voices/wen.flac": v_wen,
  "voices/yun.flac": v_yun,
  "voices/zhou.flac": v_zhou,
};

/** drizzle 迁移：journal 和每个迁移的 SQL 原文 */
export const MIGRATIONS = {
  journal,
  sql: {
    "0000_init": m0000,
    "0001_libraries": m0001,
    "0002_series": m0002,
    "0003_home": m0003,
    "0004_tts": m0004,
    "0005_agents": m0005,
    "0006_computers": m0006,
    "0007_follow": m0007,
  },
};
