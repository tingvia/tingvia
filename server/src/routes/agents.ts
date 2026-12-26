import { Hono, type Context } from "hono";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { getInviteAddresses, type AppContext } from "../context";
import type { DB } from "../db";
import { agentTokens, assets, changeEntries, episodes, works } from "../db/schema";
import type { Placement } from "../library/documents";
import { batchStatus, coversDir, editPair, getBatch, inspect, listBatches, purgeChanges, undoBatch, type BatchRow, type BatchSummary, type ChangeRow, type CoverValue, type EntryState } from "../agents/changes";
import { connectSnippetUrls } from "../agents/connect";
import { activeCount } from "../agents/conversions";
import { ToolError } from "../agents/errors";
import { checkTarget, linkOfTarget, pairCandidates, syncPairs } from "../agents/links";
import { AGENT_CLIENTS, AGENT_PERMISSIONS, type AgentClient, type AgentPermission } from "../agents/schema";
import { createAgent, listAgents, revokeAgent, type AgentRow } from "../agents/tokens";
import { computer } from "../tts/computers";
import { jsonBody } from "../lib/body";
import { apiError } from "../lib/errors";
import { fileResponse } from "../lib/range";
import { storedToAbsolute } from "../lib/managed-path";
import { servablePath } from "../lib/safe-path";

// 后台「Agent」「改动记录」的接口（/admin/api/agents/*，Cookie 登录）。不属于客户端协议。

const MAX_AGENTS = 50;
const MAX_VALUE = 500;
const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());

export function agentAdminRoutes(ctx: AppContext) {
  const app = new Hono();
  const { db } = ctx;

  const agentDto = (a: AgentRow) => ({
    id: a.id,
    client: a.client,
    name: a.name,
    permissions: a.permissions,
    createdAt: iso(a.createdAt),
    lastUsedAt: iso(a.lastUsedAt),
    revokedAt: iso(a.revokedAt),
    activeConversions: activeCount(db, a.id),
  });

  // ───────────── 接入 ─────────────

  /** 已接入的，和界面预览命令用的地址、模板（密钥处是 {token}） */
  app.get("/agents", (c) => c.json({ items: listAgents(db).map(agentDto), connect: connectSnippetUrls(getInviteAddresses(ctx, c.req.url)) }));

  /** 新接入一个。token 和带密钥的命令只在这次响应里有 */
  app.post("/agents", async (c) => {
    const body = await jsonBody<{ client?: string; name?: string | null; permissions?: unknown[] }>(c, { client: "string", name: "string|null", permissions: "array" });
    if (body instanceof Response) return body;
    if (!(AGENT_CLIENTS as readonly string[]).includes(body.client ?? "")) return apiError(c, 400, "invalid_request", "请选择用的是哪种助手");
    const permissions = body.permissions ?? [];
    if (permissions.some((p) => !(AGENT_PERMISSIONS as readonly unknown[]).includes(p))) return apiError(c, 400, "invalid_request", "未知的权限");
    if (listAgents(db).length >= MAX_AGENTS) return apiError(c, 409, "too_many_agents", "接入的 Agent 太多了（最多 {max} 个），请先断开不用的", { max: MAX_AGENTS });
    const { agent, token } = createAgent(db, { client: body.client as AgentClient, name: body.name?.trim().slice(0, 100) || null, permissions: permissions as AgentPermission[] });
    c.header("Cache-Control", "no-store");
    return c.json({ agent: agentDto(agent), token, connect: connectSnippetUrls(getInviteAddresses(ctx, c.req.url), token) }, 201);
  });

  /** 断开：令牌马上失效；它做过的改动、排给别的来源的书不受影响 */
  app.delete("/agents/:id", async (c) => {
    const id = c.req.param("id");
    if (!revokeAgent(db, id)) return apiError(c, 404, "not_found", "没有这个接入");
    // 它领走、正在自己转的那本停在「在等电脑」，由用户决定换谁
    const machine = computer(db, id);
    if (machine) await ctx.tts.disconnect(machine);
    return c.body(null, 204);
  });

  // ───────────── 改动记录 ─────────────

  const agentsOf = (batches: BatchRow[]) => {
    const ids = [...new Set(batches.map((b) => b.tokenId))];
    return new Map(ids.length === 0 ? [] : db.select().from(agentTokens).where(inArray(agentTokens.id, ids)).all().map((a) => [a.id, a]));
  };
  const batchDto = (s: BatchSummary, agent: AgentRow | undefined) => ({
    id: s.batch.id,
    title: s.batch.title,
    note: s.batch.note,
    agent: agent ? { id: agent.id, client: agent.client, name: agent.name, revoked: agent.revokedAt != null } : null,
    createdAt: iso(s.batch.createdAt),
    updatedAt: iso(s.batch.updatedAt),
    works: s.works,
    changes: s.changes,
    /** 每个字段改了几处：{ title: 40, ebook: 6 } */
    fields: s.fields,
    status: batchStatus(s),
  });
  const page = (c: Context, fallback: number, max: number) => ({
    limit: Math.min(Math.max(Math.trunc(Number(c.req.query("limit"))) || fallback, 1), max),
    offset: Math.max(Math.trunc(Number(c.req.query("cursor"))) || 0, 0),
  });

  app.get("/agents/batches", (c) => {
    const { limit, offset } = page(c, 50, 200);
    const { items, more } = listBatches(db, { limit, offset });
    const agents = agentsOf(items.map((i) => i.batch));
    return c.json({ items: items.map((s) => batchDto(s, agents.get(s.batch.tokenId))), nextCursor: more ? String(offset + items.length) : null });
  });

  const summarize = (batch: BatchRow, entries: ChangeRow[]): BatchSummary => {
    const fields: Record<string, number> = {};
    for (const e of entries) fields[e.field] = (fields[e.field] ?? 0) + 1;
    return { batch, works: new Set(entries.map((e) => e.workId)).size, changes: entries.length, undone: entries.filter((e) => e.undoneAt != null).length, fields };
  };

  /** 一批的明细：按作品分页。每条带现在能不能撤销，不能的带原因和现在的值 */
  const batchDetail = (c: Context, batch: BatchRow) => {
    const { limit, offset } = page(c, 50, 200);
    const list = inspect(db, batch.id).reverse();
    const byWork = new Map<string, typeof list>();
    for (const i of list) {
      const l = byWork.get(i.entry.workId);
      if (l) l.push(i);
      else byWork.set(i.entry.workId, [i]);
    }
    const all = [...byWork];
    const shown = all.slice(offset, offset + limit);
    const now = new Map(shown.length === 0 ? [] : db.select().from(works).where(and(inArray(works.id, shown.map(([id]) => id)), isNull(works.deletedAt))).all().map((w) => [w.id, w]));
    const has = (state: EntryState["state"]) => all.filter(([, l]) => l.some((i) => i.status.state === state)).length;
    return {
      ...batchDto(summarize(batch, list.map((i) => i.entry)), agentsOf([batch]).get(batch.tokenId)),
      /** 按作品数：还能撤销的、撤销时会保留现状的（一部作品可能两边都算） */
      undoableWorks: has("undoable"),
      keptWorks: has("kept"),
      items: shown.map(([workId, l]) => {
        const w = now.get(workId);
        return {
          workId,
          /** 改之前的书名 */
          title: l[0]!.entry.workTitle,
          currentTitle: w?.title ?? null,
          coverUrl: w?.coverPath ? `/api/v1/works/${w.id}/cover?v=${w.updatedAt}` : null,
          changes: l.map(({ entry, status }) => ({
            id: entry.seq,
            field: entry.field,
            before: display(db, entry, "before"),
            after: display(db, entry, "after"),
            state: status.state,
            reason: status.reason ?? null,
            ...(status.current !== undefined && { current: shape(db, entry, status.current) }),
            createdAt: iso(entry.createdAt),
          })),
        };
      }),
      nextCursor: offset + shown.length < all.length ? String(offset + shown.length) : null,
    };
  };

  app.get("/agents/batches/:id", (c) => {
    const batch = getBatch(db, c.req.param("id"));
    return batch ? c.json(batchDetail(c, batch)) : apiError(c, 404, "not_found", "没有这批改动");
  });

  /** 撤销整批；返回撤了多少、保留了多少，和撤销后的明细第一页 */
  app.post("/agents/batches/:id/undo", (c) => {
    const batch = getBatch(db, c.req.param("id"));
    if (!batch) return apiError(c, 404, "not_found", "没有这批改动");
    const r = undoBatch(db, ctx.config, batch.id);
    return c.json({
      undone: r.undone,
      kept: { works: new Set(r.kept.map((k) => k.entry.workId)).size, changes: r.kept.length },
      batch: batchDetail(c, batch),
    });
  });

  /** 改封面的那条的旧图 / 新图（?side=before|after）；图已经不在了是 404 */
  app.get("/agents/changes/:id/cover", async (c) => {
    const e = db.select().from(changeEntries).where(and(eq(changeEntries.seq, Number(c.req.param("id")) || 0), eq(changeEntries.field, "cover"))).get();
    const v = (c.req.query("side") === "after" ? e?.after : e?.before) as CoverValue | null | undefined;
    if (!v) return apiError(c, 404, "not_found", "没有封面");
    // kept 是我们自己起的文件名，不来自外面；其余的和别的封面一样检查是不是在允许的目录里
    const kept = v.kept ? join(coversDir(ctx.config), v.kept) : null;
    const path = kept && existsSync(kept) ? kept : await servablePath(ctx, storedToAbsolute(ctx.config.mediaDir, v.path));
    if (!path) return apiError(c, 404, "not_found", "没有封面");
    return fileResponse(c.req.raw, path, { mime: v.mime ?? "image/jpeg" });
  });

  // ───────────── 配对 ─────────────

  /** 检查没过的原因翻成给人看的话；别的错照旧抛 */
  const refused = (c: Context, e: unknown) => {
    if (!(e instanceof ToolError) || !e.shown) throw e;
    return apiError(c, e.status, e.status === 404 ? "not_found" : "cannot_pair", e.shown);
  };

  /** 能配给这部有声书的电子书，书名相近的在前。documentId 为空时要从 documents 里选一份 */
  app.get("/works/:id/ebook-candidates", (c) => {
    try {
      const target = checkTarget(db, c.req.param("id"));
      return c.json({
        items: pairCandidates(db, target).map(({ work: w, documentId, documents }) => ({
          id: w.id,
          title: w.title,
          author: w.author,
          coverUrl: w.coverPath ? `/api/v1/works/${w.id}/cover?v=${w.updatedAt}` : null,
          updatedAt: iso(w.updatedAt),
          documentId,
          documents: documents.map((d) => ({ assetId: d.id, fileName: d.fileName, mediaType: d.mediaType })),
        })),
      });
    } catch (e) {
      return refused(c, e);
    }
  });

  /** 配对：把一部只有电子书的作品配给这部有声书 */
  app.put("/works/:id/paired-ebook", async (c) => {
    const body = await jsonBody<{ ebookWorkId?: string; documentId?: string | null }>(c, { ebookWorkId: "string", documentId: "string|null" });
    if (body instanceof Response) return body;
    const { ebookWorkId, documentId } = body;
    if (!ebookWorkId) return apiError(c, 400, "invalid_request", "请选择一本电子书");
    const w = db.select().from(works).where(and(eq(works.id, c.req.param("id")), isNull(works.deletedAt))).get();
    if (!w) return apiError(c, 404, "not_found", "作品不存在");
    try {
      db.transaction((tx) => editPair(tx as unknown as DB, w, ebookWorkId, documentId ?? undefined));
    } catch (e) {
      return refused(c, e);
    }
    return c.body(null, 204);
  });

  /** 取消配对：改动记录过了 90 天，也还能在作品页上拆开 */
  app.delete("/works/:id/paired-ebook", (c) => {
    const w = db.select().from(works).where(eq(works.id, c.req.param("id"))).get();
    if (!w || !linkOfTarget(db, w.id)) return apiError(c, 404, "not_found", "没有配对的电子书");
    db.transaction((tx) => editPair(tx as unknown as DB, w, null));
    return c.body(null, 204);
  });

  return app;
}

/** 给界面看的值：很长的简介截短；封面不给路径，只给图片地址；文档归属带上文件名和集名 */
function display(db: DB, e: ChangeRow, side: "before" | "after"): unknown {
  if (e.field === "cover") return e[side] ? { url: `/admin/api/agents/changes/${e.seq}/cover?side=${side}` } : null;
  return shape(db, e, e[side]);
}
function shape(db: DB, e: ChangeRow, v: unknown): unknown {
  if (e.field === "cover") return v ? { url: null } : null;
  if (e.field === "documents") {
    return ((v ?? []) as Placement[]).map((p) => ({
      ...p,
      fileName: db.select({ name: assets.fileName }).from(assets).where(eq(assets.id, p.assetId)).get()?.name ?? null,
      episodeTitle: db.select({ title: episodes.title }).from(episodes).where(eq(episodes.id, p.episodeId)).get()?.title ?? null,
    }));
  }
  return typeof v === "string" && v.length > MAX_VALUE ? `${v.slice(0, MAX_VALUE)}…` : v;
}

/** 启动时和每天清理一次过期的改动记录；顺便对一遍配对 */
export function startChangeCleanup(ctx: AppContext) {
  const run = () => {
    try {
      purgeChanges(ctx.db, ctx.config);
      syncPairs(ctx.db);
    } catch (e) {
      console.error("[tingvia] Couldn't clean up the change history:", (e as Error).message);
    }
  };
  run();
  setInterval(run, 24 * 3600_000).unref();
}
