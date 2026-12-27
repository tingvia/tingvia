import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, ne, notExists, or, sql } from "drizzle-orm";
import type { Config } from "../config";
import type { AppContext } from "../context";
import type { DB } from "../db";
import { changeBatches, changeEntries, works } from "../db/schema";
import { newId } from "../lib/crypto";
import { isAnyAbsolute, storedToAbsolute } from "../lib/managed-path";
import { applyDocuments, assignDocuments, convertedDocuments, documentPlacements, settleDocuments, type DocumentChange, type Placement } from "../library/documents";
import { Msg } from "../i18n";
import { ToolError } from "./errors";
import { linkOfTarget, pair, unpair } from "./links";
import type { AgentRow } from "./tokens";

// 改动记录：Agent 每次写都属于一批，每部作品的每个字段记下前后值，可以整批撤销。
// 撤销时，之后被管理员、另一批、扫描改过的字段跳过，如实报告。

export type WorkRow = typeof works.$inferSelect;
export type BatchRow = typeof changeBatches.$inferSelect;
export type ChangeRow = typeof changeEntries.$inferSelect;

/** 改动记录、旧封面保留多久 */
export const CHANGE_RETENTION_MS = 90 * 24 * 3600_000;

export type SeriesValue = { name: string | null; index: number | null };
/** path 是库里存的写法；kept 是另存下来的旧图在 dataDir/agent-covers 里的文件名（媒体库、缓存里的旧图还在原处，不用另存） */
export type CoverValue = { path: string; mime: string | null; kept?: string };
export type EbookValue = { documentId: string; workId: string; title: string };

const SIMPLE = ["title", "subtitle", "author", "narrator", "description", "kind", "tags"] as const;
export type SimpleField = (typeof SIMPLE)[number];
export type Field = SimpleField | "series" | "cover" | "ebook" | "documents";

/** 扫描会写的字段：改过之后记进 works.overrides，扫描不再覆盖 */
const OVERRIDE_FIELDS: readonly string[] = ["title", "author", "kind", "series", "cover", "documents"];

export const coversDir = (config: Pick<Config, "dataDir">) => join(config.dataDir, "agent-covers");

function read(db: DB, w: WorkRow, field: Field): unknown {
  if (field === "series") return w.seriesName == null && w.seriesIndex == null ? null : ({ name: w.seriesName, index: w.seriesIndex } satisfies SeriesValue);
  if (field === "cover") return w.coverPath ? ({ path: w.coverPath, mime: w.coverMime } satisfies CoverValue) : null;
  if (field === "documents") return documentPlacements(db, w.id);
  if (field === "ebook") {
    const link = linkOfTarget(db, w.id);
    const title = link && db.select({ title: works.title }).from(works).where(eq(works.id, link.sourceWorkId)).get()?.title;
    return link ? ({ documentId: link.documentAssetId, workId: link.sourceWorkId, title: title ?? "" } satisfies EbookValue) : null;
  }
  return w[field];
}

/** 比较用的写法：封面只看路径，配对只看是哪一份文档。归属（documents）按每份文档比，见 documentDiff、documentsKept */
function comparable(field: string, v: unknown): string {
  if (field === "cover") return JSON.stringify((v as CoverValue | null)?.path ?? null);
  if (field === "ebook") return JSON.stringify((v as EbookValue | null)?.documentId ?? null);
  return JSON.stringify(v ?? null);
}
const same = (field: string, a: unknown, b: unknown) => comparable(field, a) === comparable(field, b);

// ───────────── 批次 ─────────────

export function createBatch(db: DB, agent: AgentRow, title: string, note: string | null, now = Date.now()): BatchRow {
  const row = { id: newId(), tokenId: agent.id, title, note, createdAt: now, updatedAt: now };
  db.insert(changeBatches).values(row).run();
  return row;
}

export const getBatch = (db: DB, id: string): BatchRow | undefined => db.select().from(changeBatches).where(eq(changeBatches.id, id)).get();

/** 这个 Agent 还能往里写的批次 */
export function openBatch(db: DB, agent: AgentRow, id: string): BatchRow {
  const batch = getBatch(db, id);
  if (!batch || batch.tokenId !== agent.id) throw new ToolError(`Batch ${id} not found. Call start_batch first and pass the batch_id it returns.`);
  if (db.select({ seq: changeEntries.seq }).from(changeEntries).where(and(eq(changeEntries.batchId, id), isNotNull(changeEntries.undoneAt))).limit(1).get()) {
    throw new ToolError(`Batch "${batch.title}" has been undone. Call start_batch to begin a new one.`);
  }
  return batch;
}

// ───────────── 记录 ─────────────

type Entry = { work: WorkRow; field: Field; before: unknown; after: unknown };

function insertEntries(db: DB, batch: BatchRow, entries: Entry[], now: number) {
  for (const e of entries) {
    db.insert(changeEntries)
      .values({ batchId: batch.id, workId: e.work.id, workTitle: e.work.title, field: e.field, before: e.before ?? null, after: e.after ?? null, hadOverride: e.work.overrides.includes(e.field), createdAt: now })
      .run();
  }
  if (entries.length > 0) db.update(changeBatches).set({ updatedAt: now }).where(eq(changeBatches.id, batch.id)).run();
}

/** 媒体库作品：改过的字段以后不让扫描覆盖 */
const withOverrides = (w: WorkRow, fields: string[]) => (w.origin === "library" ? [...new Set([...w.overrides, ...fields.filter((f) => OVERRIDE_FIELDS.includes(f))])] : w.overrides);

const columnsOf = (field: SimpleField | "series", value: unknown): Partial<WorkRow> => {
  if (field !== "series") return { [field]: value };
  const s = value as SeriesValue | null;
  return { seriesName: s?.name ?? null, seriesIndex: s?.index ?? null };
};

/** 改作品的文字信息；值没变的字段不算改动。返回真的改了的字段。放在事务里调用 */
export function updateWork(db: DB, batch: BatchRow, w: WorkRow, values: Partial<Record<SimpleField | "series", unknown>>, now: number): Field[] {
  const entries: Entry[] = [];
  const patch: Partial<WorkRow> = {};
  for (const [field, after] of Object.entries(values) as [SimpleField | "series", unknown][]) {
    const before = read(db, w, field);
    if (same(field, before, after)) continue;
    entries.push({ work: w, field, before, after });
    Object.assign(patch, columnsOf(field, after));
  }
  if (entries.length === 0) return [];
  const fields = entries.map((e) => e.field);
  db.update(works).set({ ...patch, overrides: withOverrides(w, fields), updatedAt: now }).where(eq(works.id, w.id)).run();
  // 上传的作品：电子书先取和作品同名的，和后台改书名一样
  if (fields.includes("title")) settleDocuments(db, w.id, { now });
  insertEntries(db, batch, entries, now);
  return fields;
}

export function recordCover(db: DB, batch: BatchRow, w: WorkRow, before: CoverValue | null, after: CoverValue, now: number) {
  db.update(works).set({ coverPath: after.path, coverMime: after.mime, overrides: withOverrides(w, ["cover"]), updatedAt: now }).where(eq(works.id, w.id)).run();
  insertEntries(db, batch, [{ work: w, field: "cover", before, after }], now);
}

const byId = (list: Placement[]) => new Map(list.map((p) => [p.assetId, p]));
const samePlace = (a: Placement | undefined, b: Placement | undefined) => a != null && b != null && a.episodeId === b.episodeId && a.scope === b.scope && a.isBook === b.isBook;

/** 只留归属变了的文档：之后作品里多了、少了别的文件，不影响撤销这几份 */
function documentDiff(before: Placement[], after: Placement[]) {
  const now = byId(after);
  const changed = before.filter((p) => now.has(p.assetId) && !samePlace(p, now.get(p.assetId)));
  return { before: changed, after: changed.map((p) => now.get(p.assetId)!) };
}

/** 改文档归属。校验和写库在 library/documents.ts，后台用的是同一个 */
export function updateDocuments(db: DB, batch: BatchRow, w: WorkRow, changes: DocumentChange[], now: number): number {
  const result = assignDocuments(db, w.id, changes);
  if (result instanceof Msg) throw new ToolError(`${result.render("en")}. Nothing was saved. Check the ids with get_work.`);
  const diff = documentDiff(result.before, documentPlacements(db, w.id));
  if (diff.before.length === 0) {
    // 没有真的改：不留下「手动改过」的标记，不然没有记录可以撤销它
    applyDocuments(db, w.id, [], { overridden: result.overridden, now });
    return 0;
  }
  insertEntries(db, batch, [{ work: w, field: "documents", ...diff }], now);
  return diff.before.length;
}

/** 配对 / 取消配对，记在有声书那部作品名下。sourceWorkId 为 null 表示取消 */
export function updatePair(db: DB, batch: BatchRow, w: WorkRow, sourceWorkId: string | null, documentId: string | undefined, now: number): EbookValue {
  const before = read(db, w, "ebook") as EbookValue | null;
  if (sourceWorkId) {
    pair(db, sourceWorkId, w.id, documentId, now);
    const after = read(db, w, "ebook") as EbookValue;
    insertEntries(db, batch, [{ work: w, field: "ebook", before, after }], now);
    return after;
  }
  const link = linkOfTarget(db, w.id);
  if (!link || !before) throw new ToolError(`"${w.title}" (${w.id}) has no paired ebook.`);
  unpair(db, link, now);
  insertEntries(db, batch, [{ work: w, field: "ebook", before, after: null }], now);
  return before;
}

/**
 * 管理员在后台改了作品：Agent 改过、还没撤销的字段记一笔，撤销时就知道后来被人改过
 * （光比现在的值认不出「改走又改回来」）。before / after 是修改前后的作品行
 */
export function noteManualEdits(db: DB, before: WorkRow, after: WorkRow | undefined, now = Date.now()) {
  if (!after) return;
  const touched = new Set(
    db
      .selectDistinct({ field: changeEntries.field })
      .from(changeEntries)
      .where(and(eq(changeEntries.workId, before.id), isNull(changeEntries.undoneAt), isNotNull(changeEntries.batchId)))
      .all()
      .map((r) => r.field),
  );
  for (const field of [...SIMPLE, "series", "cover"] as const) {
    if (!touched.has(field)) continue;
    const [a, b] = [read(db, before, field), read(db, after, field)];
    if (same(field, a, b)) continue;
    db.insert(changeEntries).values({ batchId: null, workId: before.id, workTitle: before.title, field, before: a, after: b, createdAt: now }).run();
  }
}

/**
 * 管理员在后台配对 / 取消配对（sourceWorkId 为 null）。Agent 动过这部作品的配对才记一笔，撤销时认得出后来被人改过
 * （拆了又配回同一本也算）。w 可以是已经隐藏的作品。放在事务里调用；不能配时抛 ToolError
 */
export function editPair(db: DB, w: WorkRow, sourceWorkId: string | null, documentId?: string, now = Date.now()) {
  const before = read(db, w, "ebook");
  if (sourceWorkId) pair(db, sourceWorkId, w.id, documentId, now);
  else {
    const link = linkOfTarget(db, w.id);
    if (!link) return;
    unpair(db, link, now);
  }
  const touched = db
    .select({ seq: changeEntries.seq })
    .from(changeEntries)
    .where(and(eq(changeEntries.workId, w.id), eq(changeEntries.field, "ebook"), isNull(changeEntries.undoneAt), isNotNull(changeEntries.batchId)))
    .limit(1)
    .get();
  if (touched) db.insert(changeEntries).values({ batchId: null, workId: w.id, workTitle: w.title, field: "ebook", before: before ?? null, after: read(db, w, "ebook") ?? null, createdAt: now }).run();
}

/** 管理员在后台改了文档归属：Agent 动过这部作品的归属才记。before 是修改前全部文档的归属 */
export function noteDocumentEdits(db: DB, w: WorkRow, before: Placement[], now = Date.now()) {
  if (documentEntries(db, w.id).every((e) => e.batchId == null)) return;
  const diff = documentDiff(before, documentPlacements(db, w.id));
  if (diff.before.length === 0) return;
  db.insert(changeEntries).values({ batchId: null, workId: w.id, workTitle: w.title, field: "documents", ...diff, createdAt: now }).run();
}

/** 一部作品还没撤销的归属改动，旧的在前 */
const documentEntries = (db: DB, workId: string) =>
  db.select().from(changeEntries).where(and(eq(changeEntries.workId, workId), eq(changeEntries.field, "documents"), isNull(changeEntries.undoneAt))).orderBy(asc(changeEntries.seq)).all();

// ───────────── 撤销 ─────────────

export type SkipReason = "edited_by_admin" | "changed_by_batch" | "changed" | "converted" | "work_gone" | "cannot_restore";
/** undone：已经撤销；undoable：可以撤销；kept：撤销时会跳过 */
export type EntryState = { state: "undone" | "undoable" | "kept"; reason?: SkipReason; current?: unknown };

/** 这批里每条改动现在能不能撤销（按撤销的顺序，从后往前推演） */
export function inspect(db: DB, batchId: string): { entry: ChangeRow; status: EntryState }[] {
  const entries = db.select().from(changeEntries).where(eq(changeEntries.batchId, batchId)).orderBy(desc(changeEntries.seq)).all();
  if (entries.length === 0) return [];
  const workIds = db.selectDistinct({ id: changeEntries.workId }).from(changeEntries).where(eq(changeEntries.batchId, batchId));
  const live = new Map(db.select().from(works).where(and(inArray(works.id, workIds), isNull(works.deletedAt))).all().map((w) => [w.id, w]));
  const later = new Map<string, ChangeRow>();
  const laterDocuments: ChangeRow[] = [];
  const others = db
    .select()
    .from(changeEntries)
    .where(and(inArray(changeEntries.workId, workIds), isNull(changeEntries.undoneAt), or(isNull(changeEntries.batchId), ne(changeEntries.batchId, batchId))))
    .orderBy(asc(changeEntries.seq))
    .all();
  for (const o of others) {
    if (o.field === "documents") laterDocuments.push(o);
    else later.set(`${o.workId}\n${o.field}`, o);
  }
  const values = new Map<string, unknown>();
  return entries.map((entry) => {
    if (entry.undoneAt != null) return { entry, status: { state: "undone" } };
    const w = live.get(entry.workId);
    if (!w) return { entry, status: { state: "kept", reason: "work_gone" } };
    const key = `${entry.workId}\n${entry.field}`;
    if (!values.has(key)) values.set(key, read(db, w, entry.field as Field));
    const current = values.get(key);
    if (entry.field === "documents") {
      const list = current as Placement[];
      const status = documentsKept(db, entry, list, laterDocuments.filter((o) => o.workId === entry.workId && o.seq > entry.seq));
      if (status) return { entry, status };
      const before = byId(entry.before as Placement[]);
      values.set(key, list.map((p) => before.get(p.assetId) ?? p));
      return { entry, status: { state: "undoable" } };
    }
    const other = later.get(key);
    if (other && other.seq > entry.seq) return { entry, status: { state: "kept", reason: other.batchId ? "changed_by_batch" : "edited_by_admin", current } };
    if (!same(entry.field, current, entry.after)) return { entry, status: { state: "kept", reason: "changed", current } };
    values.set(key, entry.before);
    return { entry, status: { state: "undoable" } };
  });
}

/** 这条归属改动为什么不能撤；能撤返回 null。只看它动过的那几份文档 */
function documentsKept(db: DB, entry: ChangeRow, current: Placement[], later: ChangeRow[]): EntryState | null {
  const [before, after] = [entry.before as Placement[], entry.after as Placement[]];
  const ids = new Set(after.map((p) => p.assetId));
  const now = byId(current);
  const kept = (reason: SkipReason): EntryState => ({ state: "kept", reason, current: current.filter((p) => ids.has(p.assetId)) });
  const other = later.findLast((o) => (o.after as Placement[]).some((p) => ids.has(p.assetId)));
  if (other) return kept(other.batchId ? "changed_by_batch" : "edited_by_admin");
  if (after.some((p) => !samePlace(p, now.get(p.assetId)))) return kept("changed");
  // 一部作品只有一份电子书：放回去会顶掉现在的电子书时，现在这份已经转成有声书、或者是后来才设的，都不动
  const book = current.find((p) => p.isBook);
  if (book && !(before.find((p) => p.assetId === book.assetId) ?? book).isBook && convertedDocuments(db, [book.assetId]).size > 0) return kept("converted");
  if (book && !ids.has(book.assetId) && before.some((p) => p.isBook)) return kept(convertedDocuments(db, [book.assetId]).size > 0 ? "converted" : "changed");
  return null;
}

/** handedBack：有字段交还给扫描的媒体库。撤销恢复的是改之前的值，期间文件夹可能改过名、封面图可能换了地方，要再扫一次才对得上 */
export type UndoResult = { undone: { works: number; changes: number }; kept: { entry: ChangeRow; status: EntryState }[]; handedBack: string[] };

/** 整批撤销，再在后台扫描有字段交还给它的媒体库（没有文件变化时，监听不会触发，要等到下一次定时扫描） */
export function undoAndRescan(ctx: Pick<AppContext, "db" | "config" | "libraries">, batchId: string): UndoResult {
  const result = undoBatch(ctx.db, ctx.config, batchId);
  for (const id of result.handedBack) if (ctx.libraries.get(id)?.enabled) void ctx.libraries.scan(id).catch(() => {});
  return result;
}

/** 整批撤销：能撤的撤，不能撤的留着并说明原因。重复调用没有副作用，之前跳过的以后还能再撤 */
export function undoBatch(db: DB, config: Pick<Config, "dataDir" | "mediaDir">, batchId: string, now = Date.now()): UndoResult {
  const discard: string[] = [];
  const result = db.transaction((t) => {
    const tx = t as unknown as DB;
    const kept: UndoResult["kept"] = [];
    const done = new Set<string>();
    const handedBack = new Set<string>();
    let changes = 0;
    for (const item of inspect(tx, batchId)) {
      if (item.status.state === "undone") continue;
      if (item.status.state === "kept") {
        kept.push(item);
        continue;
      }
      const { entry } = item;
      const w = tx.select().from(works).where(eq(works.id, entry.workId)).get()!;
      try {
        // 单独一个保存点：恢复到一半发现不行，这一条写过的都退回去
        tx.transaction((s) => restore(s as unknown as DB, config, w, entry, now, discard));
      } catch (e) {
        if (!(e instanceof ToolError)) throw e;
        kept.push({ entry, status: { state: "kept", reason: "cannot_restore" } });
        continue;
      }
      tx.update(changeEntries).set({ undoneAt: now }).where(eq(changeEntries.seq, entry.seq)).run();
      done.add(entry.workId);
      const { overrides } = tx.select({ overrides: works.overrides }).from(works).where(eq(works.id, w.id)).get()!;
      if (w.libraryId && overrides.length < w.overrides.length) handedBack.add(w.libraryId);
      changes++;
    }
    return { undone: { works: done.size, changes }, kept, handedBack: [...handedBack] };
  });
  // 库写好了再删 Agent 上传的封面
  for (const path of discard) rmSync(path, { force: true });
  return result;
}

function restore(db: DB, config: Pick<Config, "dataDir" | "mediaDir">, w: WorkRow, entry: ChangeRow, now: number, discard: string[]) {
  const field = entry.field as Field;
  // 以前归扫描管的字段交还给扫描：之后文件夹改了名会跟着变
  const overrides = entry.hadOverride ? w.overrides : w.overrides.filter((o) => o !== field);
  if (field === "ebook") {
    const link = linkOfTarget(db, w.id);
    const before = entry.before as EbookValue | null;
    if (link) unpair(db, link, now);
    if (before) pair(db, before.workId, w.id, before.documentId, now);
    return;
  }
  if (field === "documents") {
    const before = entry.before as Placement[];
    // 还有别的归属改动没撤（别的批次、管理员）：继续不让扫描覆盖；最后一条撤掉时才交还
    const active = documentEntries(db, w.id);
    const last = active.every((e) => e.seq === entry.seq);
    applyDocuments(db, w.id, before, { overridden: last && !entry.hadOverride ? false : undefined, now });
    const placed = byId(documentPlacements(db, w.id));
    if (before.some((p) => !samePlace(p, placed.get(p.assetId)))) throw new ToolError("The documents can't be moved back.");
    return;
  }
  if (field === "cover") {
    const before = restoreCover(config, entry.before as CoverValue | null);
    db.update(works).set({ coverPath: before?.path ?? null, coverMime: before?.mime ?? null, overrides, updatedAt: now }).where(eq(works.id, w.id)).run();
    const after = entry.after as CoverValue;
    if (!isAnyAbsolute(after.path)) discard.push(storedToAbsolute(config.mediaDir, after.path));
    return;
  }
  db.update(works).set({ ...columnsOf(field, entry.before), overrides, updatedAt: now }).where(eq(works.id, w.id)).run();
  if (field === "title") settleDocuments(db, w.id, { now });
}

/** 把旧封面放回原处；旧图找不到了就当没有封面（媒体库作品下次扫描会再找） */
function restoreCover(config: Pick<Config, "dataDir" | "mediaDir">, before: CoverValue | null): CoverValue | null {
  if (!before) return null;
  const path = storedToAbsolute(config.mediaDir, before.path);
  if (before.kept) {
    const kept = join(coversDir(config), before.kept);
    if (!existsSync(kept)) return null;
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(kept, path);
  }
  return existsSync(path) ? before : null;
}

// ───────────── 列表、清理 ─────────────

export type BatchSummary = { batch: BatchRow; works: number; changes: number; undone: number; fields: Record<string, number> };

/** 有改动的批次，新的在前。tokenId：只看这个 Agent 的 */
export function listBatches(db: DB, opts: { tokenId?: string; limit: number; offset: number }): { items: BatchSummary[]; more: boolean } {
  const rows = db
    .select({
      batch: changeBatches,
      works: sql<number>`count(distinct ${changeEntries.workId})`,
      changes: count(),
      undone: count(changeEntries.undoneAt),
    })
    .from(changeBatches)
    .innerJoin(changeEntries, eq(changeEntries.batchId, changeBatches.id))
    .where(opts.tokenId ? eq(changeBatches.tokenId, opts.tokenId) : undefined)
    .groupBy(changeBatches.id)
    .orderBy(desc(changeBatches.updatedAt), desc(changeBatches.id))
    .limit(opts.limit + 1)
    .offset(opts.offset)
    .all();
  const page = rows.slice(0, opts.limit);
  const fields = page.length === 0 ? [] : db.select({ batchId: changeEntries.batchId, field: changeEntries.field, n: count() }).from(changeEntries).where(inArray(changeEntries.batchId, page.map((r) => r.batch.id))).groupBy(changeEntries.batchId, changeEntries.field).all();
  return {
    items: page.map((r) => ({ ...r, fields: Object.fromEntries(fields.filter((f) => f.batchId === r.batch.id).map((f) => [f.field, f.n])) })),
    more: rows.length > opts.limit,
  };
}

export const batchStatus = (s: Pick<BatchSummary, "changes" | "undone">) => (s.undone === 0 ? "applied" : s.undone < s.changes ? "partly_undone" : "undone");

/** 删掉 90 天前的明细、留着的旧封面和空批次 */
export function purgeChanges(db: DB, config: Pick<Config, "dataDir">, now = Date.now()): number {
  const old = lt(changeEntries.createdAt, now - CHANGE_RETENTION_MS);
  const covers = db.select({ before: changeEntries.before }).from(changeEntries).where(and(old, eq(changeEntries.field, "cover"))).all();
  const removed = db.delete(changeEntries).where(old).returning({ seq: changeEntries.seq }).all().length;
  for (const c of covers) {
    const kept = (c.before as CoverValue | null)?.kept;
    if (kept) rmSync(join(coversDir(config), kept), { force: true });
  }
  // 开了没用的批次放一天就够；一直在用的批次按最后一次改动算
  db.delete(changeBatches)
    .where(and(lt(changeBatches.updatedAt, now - 24 * 3600_000), notExists(db.select({ seq: changeEntries.seq }).from(changeEntries).where(eq(changeEntries.batchId, changeBatches.id)))))
    .run();
  return removed;
}
