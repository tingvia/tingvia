import { and, asc, count, eq, gt, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { AppContext } from "../context";
import type { DB } from "../db";
import { assets, episodes, libraries, ttsJobs, works } from "../db/schema";
import type { WorkRow } from "../agents/changes";
import { isDocument } from "../library/rules";
import { ToolError } from "../agents/errors";
import { linkedDocuments, linkOfTarget, pairedTargets } from "../agents/links";

// 给 Agent 看的书库：字段名用 snake_case，空的字段不给（省字数）。
// 只有相对媒体库的文件夹路径，没有绝对路径；不涉及设备、邀请码、谁在听什么。

/** 一次回复里列表的总字数上限：Claude Code 超过 25,000 token 会截断 */
const MAX_LIST_CHARS = 40_000;
const MAX_TEXT = 4000;

const iso = (ms: number) => new Date(ms).toISOString();
const live = isNull(works.deletedAt);

export const MISSING = ["author", "narrator", "cover", "description", "series", "tags"] as const;
const MISSING_SQL: Record<(typeof MISSING)[number], SQL> = {
  author: sql`coalesce(${works.author}, '') = ''`,
  narrator: sql`coalesce(${works.narrator}, '') = ''`,
  cover: sql`${works.coverPath} IS NULL`,
  description: sql`coalesce(${works.description}, '') = ''`,
  series: sql`${works.seriesName} IS NULL`,
  tags: sql`${works.tags} = '[]'`,
};

const hasMedia = (types: string[]) =>
  sql`EXISTS (SELECT 1 FROM assets a JOIN episodes e ON e.id = a.episode_id WHERE e.work_id = ${works.id} AND e.deleted_at IS NULL AND a.deleted_at IS NULL AND a.origin <> 'generated' AND a.media_type IN ${types})`;
const AUDIO_VIDEO = hasMedia(["audio", "video"]);
const DOCUMENTS = hasMedia(["epub", "pdf", "docx", "markdown", "text"]);
export const CONTENT = ["audiobook_only", "ebook_only", "both"] as const;
const CONTENT_SQL: Record<(typeof CONTENT)[number], SQL> = {
  audiobook_only: sql`${AUDIO_VIDEO} AND NOT ${DOCUMENTS} AND ${works.id} NOT IN (SELECT target_work_id FROM document_links WHERE active = 1)`,
  ebook_only: sql`${DOCUMENTS} AND NOT ${AUDIO_VIDEO} AND ${works.id} NOT IN (SELECT source_work_id FROM document_links WHERE active = 1)`,
  both: sql`${AUDIO_VIDEO} AND (${DOCUMENTS} OR ${works.id} IN (SELECT target_work_id FROM document_links WHERE active = 1))`,
};

export function overview(ctx: AppContext) {
  const { db } = ctx;
  const n = (where: SQL | undefined) => db.select({ n: count() }).from(works).where(and(live, where)).get()!.n;
  const kinds = db.select({ kind: works.kind, n: count() }).from(works).where(live).groupBy(works.kind).all();
  return {
    works: n(undefined),
    by_kind: Object.fromEntries(kinds.map((k) => [k.kind, k.n])),
    by_content: Object.fromEntries(CONTENT.map((c) => [c, n(CONTENT_SQL[c])])),
    missing: Object.fromEntries(MISSING.map((m) => [m, n(MISSING_SQL[m])])),
    paired_ebooks: pairedTargets(db).size,
    libraries: db.select({ id: libraries.id, name: libraries.name }).from(libraries).all().map((l) => ({ name: l.name, works: n(eq(works.libraryId, l.id)) })),
    conversions_active: db.select({ n: count() }).from(ttsJobs).where(inArray(ttsJobs.status, ["queued", "running", "paused"])).get()!.n,
  };
}

/** 去掉空字段 */
const compact = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== "" && !(Array.isArray(v) && v.length === 0))) as Partial<T>;
const clip = (s: string | null, max: number) => (s != null && s.length > max ? `${s.slice(0, max)}…` : s);

export type SearchInput = { query?: string; kind?: WorkRow["kind"]; missing?: (typeof MISSING)[number][]; content?: (typeof CONTENT)[number]; limit: number; cursor?: string };

/** 按 id 排序翻页：一边翻一边改书名，也不会漏掉或重复 */
export function searchWorks(ctx: AppContext, input: SearchInput) {
  const { db } = ctx;
  const where: (SQL | undefined)[] = [live];
  if (input.query) {
    const pattern = `%${input.query.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const like = (col: SQLiteColumn) => sql`${col} LIKE ${pattern} ESCAPE '\\'`;
    where.push(or(...[works.title, works.subtitle, works.author, works.narrator, works.seriesName, works.libraryPath].map(like)));
  }
  if (input.kind) where.push(eq(works.kind, input.kind));
  for (const m of input.missing ?? []) where.push(MISSING_SQL[m]);
  if (input.content) where.push(CONTENT_SQL[input.content]);
  const total = db.select({ n: count() }).from(works).where(and(...where)).get()!.n;
  const rows = db
    .select()
    .from(works)
    .where(and(...where, input.cursor ? gt(works.id, input.cursor) : undefined))
    .orderBy(asc(works.id))
    .limit(input.limit + 1)
    .all();
  const facts = contents(db, rows.map((w) => w.id));
  const pairs = pairedTargets(db);
  const items: unknown[] = [];
  let size = 0;
  let last: string | null = null;
  for (const w of rows.slice(0, input.limit)) {
    const item = compact({
      id: w.id,
      title: clip(w.title, 300),
      subtitle: clip(w.subtitle, 200),
      author: clip(w.author, 200),
      narrator: clip(w.narrator, 200),
      kind: w.kind,
      series: w.seriesName && { name: clip(w.seriesName, 200), index: w.seriesIndex },
      tags: w.tags.slice(0, 20).map((t) => clip(t, 60)),
      has_cover: w.coverPath != null,
      has_description: !!w.description,
      ...facts.get(w.id),
      paired_with: pairs.get(w.id),
      folder: clip(w.libraryPath, 300),
    });
    size += JSON.stringify(item).length;
    if (items.length > 0 && size > MAX_LIST_CHARS) break;
    items.push(item);
    last = w.id;
  }
  return { total, works: items, next_cursor: rows.length > items.length ? last : null };
}

type Facts = { files: Record<string, number>; hours?: number; generated_audio_chapters?: number };

/** 每部作品里有什么：用户的文件类型、时长；转出来的有声书单独算章数，免得 Agent 当成没转过 */
function contents(db: DB, ids: string[]) {
  if (ids.length === 0) return new Map<string, Facts>();
  const rows = db
    .select({ workId: episodes.workId, type: assets.mediaType, generated: sql<number>`${assets.origin} = 'generated'`, n: count(), seconds: sql<number>`coalesce(sum(CASE WHEN ${assets.role} = 'primary' THEN ${assets.duration} END), 0)` })
    .from(assets)
    .innerJoin(episodes, eq(episodes.id, assets.episodeId))
    .where(and(inArray(episodes.workId, ids), isNull(assets.deletedAt), isNull(episodes.deletedAt)))
    .groupBy(episodes.workId, assets.mediaType, sql`${assets.origin} = 'generated'`)
    .all();
  const out = new Map<string, Facts>();
  for (const r of rows) {
    const f = out.get(r.workId) ?? { files: {} };
    if (r.generated) f.generated_audio_chapters = (f.generated_audio_chapters ?? 0) + r.n;
    else f.files[r.type] = r.n;
    if (!r.generated && r.seconds > 0) f.hours = Math.round(((f.hours ?? 0) + r.seconds / 3600) * 10) / 10;
    out.set(r.workId, f);
  }
  return out;
}

export function getWork(ctx: AppContext, id: string, limit: number, offset: number) {
  const { db } = ctx;
  const w = db.select().from(works).where(and(eq(works.id, id), live)).get();
  if (!w) throw new ToolError(`Work ${id} not found. It may have been removed; use search_works to find the current id.`);
  // 转出来的章不列：它们跟着有声书走，Agent 动不了
  const own = and(eq(episodes.workId, id), eq(episodes.origin, "library"), isNull(episodes.deletedAt));
  const eps = db.select().from(episodes).where(own).orderBy(asc(episodes.index), asc(episodes.id)).limit(limit + 1).offset(offset).all();
  const page = eps.slice(0, limit);
  const files = page.length === 0 ? [] : db.select().from(assets).where(and(inArray(assets.episodeId, page.map((e) => e.id)), isNull(assets.deletedAt), ne(assets.origin, "generated"))).orderBy(asc(assets.sortOrder)).all();
  const fileDto = (a: typeof assets.$inferSelect) =>
    compact({ id: a.id, name: clip(a.fileName, 200), type: a.mediaType, minutes: a.duration && Math.round(a.duration / 6) / 10, bytes: a.fileSize, ...(isDocument(a.mediaType) && { scope: a.scope, is_book: a.isBook || null }) });
  const link = linkOfTarget(db, id);
  const linked = link?.active ? linkedDocuments(db, id) : null;
  const generated = db.select({ n: count() }).from(assets).innerJoin(episodes, eq(episodes.id, assets.episodeId)).where(and(eq(episodes.workId, id), isNull(assets.deletedAt), eq(assets.origin, "generated"))).get()!.n;
  // 每集的字数不定：超过上限就在这里断开，下次从断开的地方接着给
  const items: unknown[] = [];
  let size = 0;
  for (const e of page) {
    const item = { id: e.id, index: e.index, title: clip(e.title, 300), files: files.filter((f) => f.episodeId === e.id).map(fileDto) };
    size += JSON.stringify(item).length;
    if (items.length > 0 && size > MAX_LIST_CHARS) break;
    items.push(item);
  }
  return {
    ...compact({
      id: w.id,
      title: w.title,
      subtitle: w.subtitle,
      author: w.author,
      narrator: w.narrator,
      kind: w.kind,
      series: w.seriesName && { name: w.seriesName, index: w.seriesIndex },
      tags: w.tags,
      description: clip(w.description, MAX_TEXT),
      description_length: w.description && w.description.length > MAX_TEXT ? w.description.length : null,
      has_cover: w.coverPath != null,
      folder: w.libraryPath,
      updated_at: iso(w.updatedAt),
      paired_with: pairedTargets(db).get(w.id),
      generated_audio_chapters: generated || null,
    }),
    ...(linked && { paired_ebook: { work_id: link!.sourceWorkId, document_id: linked.bookId, files: linked.assets.slice(0, 20).map(fileDto) } }),
    episode_count: db.select({ n: count() }).from(episodes).where(own).get()!.n,
    episodes: items,
    next_cursor: eps.length > items.length ? String(offset + items.length) : null,
  };
}

export const liveWorks = (db: DB, ids: string[]) => new Map(ids.length === 0 ? [] : db.select().from(works).where(and(inArray(works.id, ids), live)).all().map((w) => [w.id, w] as const));
