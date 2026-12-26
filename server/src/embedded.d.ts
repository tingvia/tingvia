/** 后台文件名 → 文件路径（开发时是 admin/dist 里的路径，编译后是 /$bunfs/ 下的路径） */
export const ADMIN_FILES: Record<string, string>;
/** 网页收听文件名 → 文件路径（web/dist） */
export const WEB_FILES: Record<string, string>;
/** 语音程序包里的文件名 → 文件路径（tts-worker） */
export const WORKER_FILES: Record<string, string>;
/** 下载并运行它的脚本 */
export const WORKER_CONNECT: string;
export const MIGRATIONS: {
  journal: { entries: { tag: string }[] } & Record<string, unknown>;
  sql: Record<string, string>;
};
