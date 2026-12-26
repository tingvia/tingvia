import { realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import type { AppContext } from "../context";

// 异步 realpath：媒体库在掉线的 SMB/NFS 上时只卡这一个请求，不卡住整个服务
const real = (p: string): Promise<string | null> => realpath(p).catch(() => null);

/** 根目录的真实路径缓存一会儿：播放时每个 Range 请求都要检查，不用每次都重新解析每个媒体库 */
const ROOT_TTL_MS = 60_000;
const rootCache = new Map<string, { real: string; at: number }>();

async function realRoot(root: string, now: number): Promise<string | null> {
  const hit = rootCache.get(root);
  if (hit && now - hit.at < ROOT_TTL_MS) return hit.real;
  const r = await real(root);
  // 解析失败（目录不在、挂载断了）不缓存，下次再试
  if (r) rootCache.set(root, { real: r, at: now });
  else rootCache.delete(root);
  return r;
}

const inside = (file: string, root: string) => file === root || file.startsWith(root.endsWith(sep) ? root : root + sep);

/**
 * 要发给客户端的文件解析符号链接后必须还在数据目录的 media / cache / generated（生成的有声版）或某个媒体库里。
 * 防止有媒体目录写权限的人把已入库的文件换成指向数据库（或任何别的文件）的链接。
 * 返回解析后的真实路径；不在允许范围内或文件不存在时返回 null。
 */
export async function servablePath(ctx: AppContext, path: string): Promise<string | null> {
  const file = await real(path);
  if (!file) return null;
  const now = Date.now();
  const roots = [ctx.config.mediaDir, ctx.config.cacheDir, join(ctx.config.dataDir, "generated"), ...ctx.libraries.list().map((l) => l.path)];
  for (const root of roots) {
    const r = await realRoot(root, now);
    if (r && inside(file, r)) return file;
  }
  return null;
}
