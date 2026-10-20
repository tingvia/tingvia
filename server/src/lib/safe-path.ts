import { realpathSync } from "node:fs";
import { sep } from "node:path";
import type { AppContext } from "../context";

const real = (p: string): string | null => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/**
 * 要发给客户端的文件解析符号链接后必须还在数据目录的 media / cache 或某个媒体库里。
 * 防止有媒体目录写权限的人把已入库的文件换成指向数据库（或任何别的文件）的链接。
 * 返回解析后的真实路径；不在允许范围内或文件不存在时返回 null。
 */
export function servablePath(ctx: AppContext, path: string): string | null {
  const file = real(path);
  if (!file) return null;
  const roots = [ctx.config.mediaDir, ctx.config.cacheDir, ...ctx.libraries.list().map((l) => l.path)];
  for (const root of roots) {
    const r = real(root);
    if (r && (file === r || file.startsWith(r.endsWith(sep) ? r : r + sep))) return file;
  }
  return null;
}
