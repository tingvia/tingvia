import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import type { AppContext } from "../context";
import type { DB } from "../db";
import { works } from "../db/schema";
import { newId, randomToken, sha256 } from "../lib/crypto";
import { isAnyAbsolute, storedToAbsolute } from "../lib/managed-path";
import { coversDir, openBatch, recordCover, type CoverValue } from "./changes";
import { ToolError } from "./errors";
import { liveAgent } from "./tokens";

// 换封面：工具只发一个一次性上传地址，图片由 Agent 用 curl 之类直接传上来，不经过模型。

export const COVER_MAX_BYTES = 10 * 1024 * 1024;
export const TICKET_TTL_MS = 10 * 60_000;
const MAX_TICKETS = 2000;

type Ticket = { agentId: string; batchId: string; workId: string; expiresAt: number };

/** 上传地址：只记在内存里（重启就失效），也只存哈希。成功用过一次、过期、Agent 断开都不能再用 */
export class CoverTickets {
  private readonly tickets = new Map<string, Ticket>();

  create(t: Omit<Ticket, "expiresAt">, now = Date.now()): { secret: string; expiresAt: number } {
    for (const [k, v] of this.tickets) if (v.expiresAt <= now) this.tickets.delete(k);
    if (this.tickets.size >= MAX_TICKETS) throw new ToolError("Too many pending cover uploads. Upload the covers you already have addresses for, then ask for more.");
    const secret = randomToken();
    const expiresAt = now + TICKET_TTL_MS;
    this.tickets.set(sha256(secret), { ...t, expiresAt });
    return { secret, expiresAt };
  }

  /** 取走：同一个地址同时传两次，只有一次拿得到 */
  take(secret: string, now = Date.now()): Ticket | null {
    const key = sha256(secret);
    const t = this.tickets.get(key);
    this.tickets.delete(key);
    return t && t.expiresAt > now ? t : null;
  }

  /** 图片不对：放回去，过期前可以换一张再传 */
  putBack(secret: string, t: Ticket) {
    this.tickets.set(sha256(secret), t);
  }
}

/** 只看文件头，不信请求头里写的类型 */
export function imageType(b: Uint8Array): { mime: string; ext: string } | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", ext: ".jpg" };
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return { mime: "image/png", ext: ".png" };
  const text = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return { mime: "image/webp", ext: ".webp" };
  return null;
}

/** 边读边数，超过上限马上停；返回 null 表示太大 */
export async function readLimited(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (body) {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * 换上新封面。旧图是我们自己存的就挪到 agent-covers 留着（撤销用），媒体库、缓存里的旧图还在原处。
 * 全部同步完成：中间不会插进后台的上传
 */
export function applyCover(ctx: AppContext, ticket: Ticket, image: Uint8Array, type: { mime: string; ext: string }, now = Date.now()) {
  const { config } = ctx;
  const agent = liveAgent(ctx.db, ticket.agentId);
  if (!agent?.permissions.includes("organize")) throw new ToolError("This connection has been removed.");
  const batch = openBatch(ctx.db, agent, ticket.batchId);
  const w = ctx.db.select().from(works).where(and(eq(works.id, ticket.workId), isNull(works.deletedAt))).get();
  if (!w) throw new ToolError("The work no longer exists.");

  const path = `${w.id}/cover-${newId()}${type.ext}`;
  const file = storedToAbsolute(config.mediaDir, path);
  mkdirSync(dirname(file), { recursive: true });
  // .uploading：写到一半断电留下的，下次启动会清掉（index.ts removeStaleUploads）
  writeFileSync(`${file}.uploading`, image);
  renameSync(`${file}.uploading`, file);

  let before: CoverValue | null = w.coverPath ? { path: w.coverPath, mime: w.coverMime } : null;
  const old = before && !isAnyAbsolute(before.path) ? storedToAbsolute(config.mediaDir, before.path) : null;
  if (before && old && existsSync(old)) {
    const kept = `${newId()}${extname(old)}`;
    mkdirSync(coversDir(config), { recursive: true });
    copyFileSync(old, join(coversDir(config), kept));
    before = { ...before, kept };
  }
  try {
    ctx.db.transaction((tx) => recordCover(tx as unknown as DB, batch, w, before, { path, mime: type.mime }, now));
  } catch (e) {
    rmSync(file, { force: true });
    if (before?.kept) rmSync(join(coversDir(config), before.kept), { force: true });
    throw e;
  }
  if (old) rmSync(old, { force: true });
  return { workId: w.id, title: w.title };
}
