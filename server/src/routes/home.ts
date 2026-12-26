import { Hono } from "hono";
import { and, asc, desc, eq, inArray, isNull, max } from "drizzle-orm";
import type { DB } from "../db";
import { featured, notices, works } from "../db/schema";
import type { AppContext } from "../context";
import { newId } from "../lib/crypto";
import { apiError } from "../lib/errors";
import { msg } from "../i18n";
import { pairedTargets } from "../agents/links";

// 首页推荐和服务器公告：后台编辑，客户端从 /home 一次拿到（spec/openapi.yaml `/home`）。

export const BLURB_MAX = 60;
export const NOTICE_TITLE_MAX = 40;
export const NOTICE_BODY_MAX = 500;

type FeaturedRow = typeof featured.$inferSelect;
type NoticeRow = typeof notices.$inferSelect;

const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());

/** 还没结束的（包括还没开始的：客户端缓存下来，到时间自己显示） */
const notEnded = (endsAt: number | null, now: number) => endsAt == null || endsAt > now;

const liveWorkIds = (db: DB, ids: (string | null)[]) => {
  const list = [...new Set(ids.filter((x): x is string => x != null))];
  if (list.length === 0) return new Set<string>();
  return new Set(db.select({ id: works.id }).from(works).where(and(inArray(works.id, list), isNull(works.deletedAt))).all().map((w) => w.id));
};

const featuredDto = (f: FeaturedRow) => ({ id: f.id, workId: f.workId, blurb: f.blurb, startsAt: iso(f.startsAt), endsAt: iso(f.endsAt) });

const noticeDto = (n: NoticeRow, workLive: boolean) => ({
  id: n.id,
  title: n.title,
  body: n.body,
  workId: workLive ? n.workId : null,
  publishedAt: iso(n.startsAt ?? n.createdAt),
  startsAt: iso(n.startsAt),
  endsAt: iso(n.endsAt),
  updatedAt: iso(n.updatedAt),
});

/** 客户端 /home：没结束的推荐（作品还在的）和没撤下、没结束的公告 */
export function homeFeed(db: DB, now = Date.now()) {
  // 电子书配给了有声书：客户端看不到电子书那部了，推荐和公告改指有声书；有声书自己也在推荐里就不重复
  const pairs = pairedTargets(db);
  const all = db.select().from(featured).orderBy(asc(featured.sortOrder)).all().filter((f) => notEnded(f.endsAt, now));
  const shown = new Set(all.map((f) => f.workId));
  const fs = all.flatMap((f) => {
    const target = pairs.get(f.workId);
    if (!target) return [f];
    if (shown.has(target)) return [];
    shown.add(target);
    return [{ ...f, workId: target }];
  });
  const ns = db
    .select()
    .from(notices)
    .where(isNull(notices.withdrawnAt))
    .all()
    .map((n) => ({ ...n, workId: n.workId && (pairs.get(n.workId) ?? n.workId) }))
    .filter((n) => notEnded(n.endsAt, now))
    .sort((a, b) => (b.startsAt ?? b.createdAt) - (a.startsAt ?? a.createdAt));
  const live = liveWorkIds(db, [...fs.map((f) => f.workId), ...ns.map((n) => n.workId)]);
  return {
    featured: fs.filter((f) => live.has(f.workId)).map(featuredDto),
    notices: ns.map((n) => noticeDto(n, n.workId != null && live.has(n.workId))),
    serverTime: new Date(now).toISOString(),
  };
}

/** 后台列表里的状态 */
function status(startsAt: number | null, endsAt: number | null, now: number) {
  if (endsAt != null && endsAt <= now) return "ended";
  if (startsAt != null && startsAt > now) return "scheduled";
  return "live";
}

type TimeInput = { startsAt?: string | null; endsAt?: string | null };

/** 解析开始 / 结束时间：undefined = 不改，null / 空串 = 清空 */
function parseTimes(body: TimeInput, current: { startsAt: number | null; endsAt: number | null }) {
  const parse = (v: string | null | undefined, old: number | null): number | null | "bad" => {
    if (v === undefined) return old;
    if (v === null || v === "") return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : "bad";
  };
  const startsAt = parse(body.startsAt, current.startsAt);
  const endsAt = parse(body.endsAt, current.endsAt);
  if (startsAt === "bad" || endsAt === "bad") return { error: msg("时间格式不对") };
  if (startsAt != null && endsAt != null && endsAt <= startsAt) return { error: msg("结束时间要晚于开始时间") };
  return { startsAt, endsAt };
}

/** 后台「推荐」「公告」接口，挂在 /admin/api 下（已登录） */
export function homeAdminRoutes(ctx: AppContext) {
  const app = new Hono();
  const { db } = ctx;

  const workBrief = (id: string | null) => {
    if (!id) return null;
    const w = db.select().from(works).where(eq(works.id, id)).get();
    if (!w) return null;
    return {
      id: w.id,
      title: w.title,
      author: w.author,
      deleted: w.deletedAt != null,
      coverUrl: w.coverPath ? `/api/v1/works/${w.id}/cover?v=${w.updatedAt}` : null,
      updatedAt: iso(w.updatedAt),
    };
  };
  const liveWork = (id: unknown) =>
    typeof id === "string" && db.select({ id: works.id }).from(works).where(and(eq(works.id, id), isNull(works.deletedAt))).get() != null;

  const adminFeatured = (f: FeaturedRow, now = Date.now()) => {
    const work = workBrief(f.workId);
    return { ...featuredDto(f), sortOrder: f.sortOrder, work, status: work?.deleted ? "unavailable" : status(f.startsAt, f.endsAt, now) };
  };
  const adminNotice = (n: NoticeRow, now = Date.now()) => {
    const work = workBrief(n.workId);
    return {
      ...noticeDto(n, work != null && !work.deleted),
      withdrawnAt: iso(n.withdrawnAt),
      work,
      status: n.withdrawnAt != null ? "withdrawn" : status(n.startsAt, n.endsAt, now),
    };
  };

  const blurbOf = (v: unknown): string | null | "bad" => {
    if (v == null) return null;
    if (typeof v !== "string") return "bad";
    const s = v.trim();
    if ([...s].length > BLURB_MAX) return "bad";
    return s || null;
  };

  // ───────────── 推荐 ─────────────

  app.get("/featured", (c) => {
    const now = Date.now();
    return c.json({ items: db.select().from(featured).orderBy(asc(featured.sortOrder)).all().map((f) => adminFeatured(f, now)) });
  });

  app.post("/featured", async (c) => {
    const body = await c.req.json<{ workId?: string; blurb?: string | null } & TimeInput>().catch(() => null);
    if (!body || !liveWork(body.workId)) return apiError(c, 400, "invalid_request", "请选择一部作品");
    const blurb = blurbOf(body.blurb);
    if (blurb === "bad") return apiError(c, 400, "invalid_request", "推荐语最多 {max} 字", { max: BLURB_MAX });
    const times = parseTimes(body, { startsAt: null, endsAt: null });
    if ("error" in times) return apiError(c, 400, "invalid_request", times.error!);
    const now = Date.now();
    const last = db.select({ n: max(featured.sortOrder) }).from(featured).get()?.n ?? -1;
    const id = newId();
    db.insert(featured).values({ id, workId: body.workId!, blurb, sortOrder: last + 1, ...times, createdAt: now, updatedAt: now }).run();
    return c.json(adminFeatured(db.select().from(featured).where(eq(featured.id, id)).get()!), 201);
  });

  app.patch("/featured/:id", async (c) => {
    const f = db.select().from(featured).where(eq(featured.id, c.req.param("id"))).get();
    if (!f) return apiError(c, 404, "not_found", "推荐不存在");
    const body = await c.req.json<{ workId?: string; blurb?: string | null } & TimeInput>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request", "请求格式不对");
    if (body.workId !== undefined && !liveWork(body.workId)) return apiError(c, 400, "invalid_request", "请选择一部作品");
    const blurb = body.blurb === undefined ? f.blurb : blurbOf(body.blurb);
    if (blurb === "bad") return apiError(c, 400, "invalid_request", "推荐语最多 {max} 字", { max: BLURB_MAX });
    const times = parseTimes(body, f);
    if ("error" in times) return apiError(c, 400, "invalid_request", times.error!);
    db.update(featured).set({ workId: body.workId ?? f.workId, blurb, ...times, updatedAt: Date.now() }).where(eq(featured.id, f.id)).run();
    return c.json(adminFeatured(db.select().from(featured).where(eq(featured.id, f.id)).get()!));
  });

  app.delete("/featured/:id", (c) => {
    db.delete(featured).where(eq(featured.id, c.req.param("id"))).run();
    return c.body(null, 204);
  });

  /** 按给出的 id 顺序重排；没列出的排到最后，保持原来的先后 */
  app.post("/featured/reorder", async (c) => {
    const body = await c.req.json<{ ids?: unknown }>().catch(() => null);
    if (!Array.isArray(body?.ids) || body.ids.some((x) => typeof x !== "string")) return apiError(c, 400, "invalid_request", "ids 需为字符串数组");
    const ids = body.ids as string[];
    const rows = db.select().from(featured).orderBy(asc(featured.sortOrder)).all();
    const rank = (id: string) => (ids.includes(id) ? ids.indexOf(id) : ids.length);
    const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r.id) - rank(b.r.id) || a.i - b.i);
    const now = Date.now();
    db.transaction((tx) => {
      sorted.forEach(({ r }, i) => tx.update(featured).set({ sortOrder: i, updatedAt: now }).where(eq(featured.id, r.id)).run());
    });
    return c.json({ items: db.select().from(featured).orderBy(asc(featured.sortOrder)).all().map((f) => adminFeatured(f, now)) });
  });

  // ───────────── 公告 ─────────────

  type NoticeInput = { title?: string; body?: string; workId?: string | null; withdrawn?: boolean } & TimeInput;

  /** 校验并算出要写的字段；current 为空表示新建 */
  const noticeFields = (body: NoticeInput, current?: NoticeRow) => {
    const title = body.title === undefined ? current?.title : typeof body.title === "string" ? body.title.trim() : null;
    if (!title) return { error: msg("标题不能为空") };
    if ([...title].length > NOTICE_TITLE_MAX) return { error: msg("标题最多 {max} 字", { max: NOTICE_TITLE_MAX }) };
    const text = body.body === undefined ? (current?.body ?? "") : typeof body.body === "string" ? body.body.trim() : null;
    if (text == null) return { error: msg("正文格式不对") };
    if ([...text].length > NOTICE_BODY_MAX) return { error: msg("正文最多 {max} 字", { max: NOTICE_BODY_MAX }) };
    const workId = body.workId === undefined ? (current?.workId ?? null) : body.workId || null;
    if (workId != null && workId !== current?.workId && !liveWork(workId)) return { error: msg("链接的作品不存在") };
    const times = parseTimes(body, current ?? { startsAt: null, endsAt: null });
    if ("error" in times) return { error: times.error! };
    return { title, body: text, workId, ...times };
  };

  app.get("/notices", (c) => {
    const now = Date.now();
    return c.json({ items: db.select().from(notices).orderBy(desc(notices.createdAt)).all().map((n) => adminNotice(n, now)) });
  });

  app.post("/notices", async (c) => {
    const body = await c.req.json<NoticeInput>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request", "请求格式不对");
    const fields = noticeFields(body);
    if ("error" in fields) return apiError(c, 400, "invalid_request", fields.error!);
    const now = Date.now();
    const id = newId();
    db.insert(notices).values({ id, ...fields, createdAt: now, updatedAt: now }).run();
    return c.json(adminNotice(db.select().from(notices).where(eq(notices.id, id)).get()!), 201);
  });

  /** 修改；withdrawn: true 撤下，false 重新发布（同一条公告，看过收起的设备不会再看到） */
  app.patch("/notices/:id", async (c) => {
    const n = db.select().from(notices).where(eq(notices.id, c.req.param("id"))).get();
    if (!n) return apiError(c, 404, "not_found", "公告不存在");
    const body = await c.req.json<NoticeInput>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request", "请求格式不对");
    if (body.withdrawn !== undefined && typeof body.withdrawn !== "boolean") return apiError(c, 400, "invalid_request", "withdrawn 需为布尔值");
    const fields = noticeFields(body, n);
    if ("error" in fields) return apiError(c, 400, "invalid_request", fields.error!);
    const now = Date.now();
    const withdrawnAt = body.withdrawn === undefined ? n.withdrawnAt : body.withdrawn ? (n.withdrawnAt ?? now) : null;
    db.update(notices).set({ ...fields, withdrawnAt, updatedAt: now }).where(eq(notices.id, n.id)).run();
    return c.json(adminNotice(db.select().from(notices).where(eq(notices.id, n.id)).get()!));
  });

  app.delete("/notices/:id", (c) => {
    db.delete(notices).where(eq(notices.id, c.req.param("id"))).run();
    return c.body(null, 204);
  });

  return app;
}
