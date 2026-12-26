import { and, asc, eq, inArray, isNull, notExists, notInArray } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { DB } from "../db";
import { assets, documentLinks, episodes, generatedAudio, ttsJobs, works } from "../db/schema";
import { msg, Msg } from "../i18n";
import type { MediaType } from "../media/probe";
import { inList } from "./rows";
import { classifyDocuments, episodeRole, isDocument, isPlayable, type DocumentScope } from "./rules";

// 文档属于整部作品还是其中一集、哪一份是电子书。
// 规则在 rules.ts；这里管写库：上传的作品按规则维护（settleDocuments），媒体库作品由扫描写（write.ts），
// 后台和 Agent 手动改（assignDocuments / applyDocuments）。手动改过的作品 overrides 里有 "documents"，规则不再覆盖。

/** 一份文档的归属。episodeId：挂在哪一集上 */
export type Placement = { assetId: string; episodeId: string; scope: DocumentScope; isBook: boolean };

/** 手动改归属：设成电子书 / 归到整部作品 / 归到某一集（不给 episodeId 就是它现在所在的集） */
export type DocumentChange = { assetId: string; place: "book" | "work" | "episode"; episodeId?: string };

export const DOCUMENTS_OVERRIDE = "documents";

type AssetRow = typeof assets.$inferSelect;
type Role = AssetRow["role"];

/** 已经转成（或正在转）有声书的文档：它一直是电子书，不然转好的章对不上文字 */
export function convertedDocuments(db: DB, assetIds: string[]): Set<string> {
  if (assetIds.length === 0) return new Set();
  const done = db.selectDistinct({ id: generatedAudio.documentAssetId }).from(generatedAudio).where(inList(generatedAudio.documentAssetId, assetIds)).all();
  const active = db
    .selectDistinct({ id: ttsJobs.documentAssetId })
    .from(ttsJobs)
    .where(and(inList(ttsJobs.documentAssetId, assetIds), inArray(ttsJobs.status, ["queued", "running", "paused", "error"])))
    .all();
  return new Set([...done, ...active].map((r) => r.id));
}

/** 电子书转成过有声书的，不管规则怎么算都还是它 */
export function keepConvertedBook<T extends { scope: DocumentScope; isBook: boolean }>(places: Map<string, T>, converted: Set<string>) {
  const id = [...places.keys()].find((x) => converted.has(x));
  if (!id) return;
  for (const p of places.values()) p.isBook = false;
  Object.assign(places.get(id)!, { scope: "work", isBook: true });
}

/** 文档挪进挪出之后，每一集还是恰好一个主资源：有音视频时文档都是附件，只有文档时第一份是主资源 */
export function settleRoles(list: { role: Role; mediaType: MediaType }[]) {
  const docs = list.filter((a) => isDocument(a.mediaType));
  const media = list.filter((a) => isPlayable(a.mediaType));
  let hasPrimary = media.some((a) => a.role === "primary");
  for (const d of docs) {
    if (d.role !== "primary") continue;
    if (hasPrimary) d.role = "attachment";
    hasPrimary = true;
  }
  if (!hasPrimary && media.length === 0 && docs[0]) docs[0].role = "primary";
}

/** 作品里管理员给的（不含生成的）集和资源，都没删除 */
function load(db: DB, workId: string) {
  const eps = db
    .select()
    .from(episodes)
    .where(and(eq(episodes.workId, workId), eq(episodes.origin, "library"), isNull(episodes.deletedAt)))
    .orderBy(asc(episodes.index), asc(episodes.createdAt))
    .all();
  const rows = db
    .select()
    .from(assets)
    .where(and(inList(assets.episodeId, eps.map((e) => e.id)), eq(assets.origin, "library"), isNull(assets.deletedAt)))
    .orderBy(asc(assets.sortOrder), asc(assets.createdAt))
    .all();
  return eps.map((e) => ({ ...e, assets: rows.filter((a) => a.episodeId === e.id) }));
}

const placementOf = (a: AssetRow): Placement => ({ assetId: a.id, episodeId: a.episodeId, scope: a.scope, isBook: a.isBook });

/** 作品里每份文档现在的归属（改之前先读出来，撤销时原样交给 applyDocuments） */
export function documentPlacements(db: DB, workId: string): Placement[] {
  return load(db, workId).flatMap((e) => e.assets.filter((a) => isDocument(a.mediaType)).map(placementOf));
}

/**
 * 照给定的归属写库，再把受影响的集理顺：挪走文档后空了的集软删除（id 留着，挪回来就恢复）、主资源、role。
 * 不在这部作品里的、已经删除的文档跳过。没变化时什么都不写。
 * @param overridden 写进 / 去掉作品的 "documents" 标记；不给就不动
 * @returns 有没有变化
 */
export function applyDocuments(db: DB, workId: string, places: Placement[], { overridden, now = Date.now() }: { overridden?: boolean; now?: number } = {}): boolean {
  return db.transaction((tx) => {
    const work = tx.select().from(works).where(eq(works.id, workId)).get();
    if (!work) return false;
    const eps = tx.select().from(episodes).where(and(eq(episodes.workId, workId), eq(episodes.origin, "library"))).all();
    const epIds = new Set(eps.map((e) => e.id));
    const all = tx
      .select()
      .from(assets)
      .where(and(inList(assets.episodeId, [...epIds]), eq(assets.origin, "library"), isNull(assets.deletedAt)))
      .orderBy(asc(assets.sortOrder), asc(assets.createdAt))
      .all();
    const before = new Map(all.map((a) => [a.id, { ...a }]));
    const moved = new Set<string>();
    for (const p of places) {
      const a = all.find((x) => x.id === p.assetId);
      if (!a || !isDocument(a.mediaType) || !epIds.has(p.episodeId)) continue;
      if (a.episodeId !== p.episodeId) {
        moved.add(a.episodeId).add(p.episodeId);
        a.sortOrder = Math.max(-1, ...all.filter((x) => x.episodeId === p.episodeId).map((x) => x.sortOrder)) + 1;
        a.episodeId = p.episodeId;
      }
      if (p.isBook) for (const x of all) x.isBook = false;
      Object.assign(a, { scope: p.isBook ? "work" : p.scope, isBook: p.isBook });
    }
    let changed = false;
    const ordered = [...all].sort((a, b) => a.sortOrder - b.sortOrder);
    for (const e of eps) {
      if (e.deletedAt != null && !moved.has(e.id)) continue;
      const mine = ordered.filter((a) => a.episodeId === e.id);
      if (moved.has(e.id)) settleRoles(mine);
      const next = { role: episodeRole(mine), deletedAt: !moved.has(e.id) ? e.deletedAt : mine.length > 0 ? null : (e.deletedAt ?? now) };
      if (next.role === e.role && next.deletedAt === e.deletedAt && !moved.has(e.id)) continue;
      tx.update(episodes).set({ ...next, updatedAt: now }).where(eq(episodes.id, e.id)).run();
      changed = true;
    }
    for (const a of all) {
      const old = before.get(a.id)!;
      if ((["episodeId", "scope", "isBook", "role", "sortOrder"] as const).every((k) => a[k] === old[k])) continue;
      tx.update(assets).set({ episodeId: a.episodeId, scope: a.scope, isBook: a.isBook, role: a.role, sortOrder: a.sortOrder, updatedAt: now }).where(eq(assets.id, a.id)).run();
      changed = true;
    }
    const overrides = overridden == null ? work.overrides : [...work.overrides.filter((x) => x !== DOCUMENTS_OVERRIDE), ...(overridden ? [DOCUMENTS_OVERRIDE] : [])];
    const marked = overrides.includes(DOCUMENTS_OVERRIDE) !== work.overrides.includes(DOCUMENTS_OVERRIDE);
    if (changed || marked) tx.update(works).set({ overrides, ...(changed && { updatedAt: now }) }).where(eq(works.id, workId)).run();
    return changed;
  });
}

/**
 * 手动改归属（后台、Agent 共用）。查过没问题才写，写完这部作品的归属不再由规则决定。
 * 出错返回 Msg，什么都不改；成功返回改之前的归属和标记，撤销时：applyDocuments(db, workId, before, { overridden })
 */
export function assignDocuments(db: DB, workId: string, changes: DocumentChange[]): Msg | { before: Placement[]; overridden: boolean } {
  const work = db.select().from(works).where(and(eq(works.id, workId), isNull(works.deletedAt))).get();
  if (!work) return msg("作品不存在");
  const eps = load(db, workId);
  const before = eps.flatMap((e) => e.assets.filter((a) => isDocument(a.mediaType)).map(placementOf));
  const next = new Map(before.map((p) => [p.assetId, { ...p }]));
  for (const c of changes) {
    const p = next.get(c.assetId);
    if (!p) return msg("这部作品里没有这份文档");
    if (c.place === "episode") {
      const target = eps.find((e) => e.id === (c.episodeId ?? p.episodeId));
      if (!target) return msg("这部作品里没有这一集");
      // 只能归到真正的一集：别的文档的容器不是一集
      if (target.id !== p.episodeId && !target.assets.some((a) => isPlayable(a.mediaType))) return msg("只能归到有音频或视频的一集");
      Object.assign(p, { episodeId: target.id, scope: "episode", isBook: false });
    } else {
      if (c.place === "book") for (const x of next.values()) x.isBook = false;
      Object.assign(p, { scope: "work", isBook: c.place === "book" });
    }
  }
  const converted = convertedDocuments(db, before.map((p) => p.assetId));
  if (before.some((p) => p.isBook && converted.has(p.assetId) && !next.get(p.assetId)!.isBook)) return msg("这本电子书已经转成有声书，要改请先删除有声书");
  applyDocuments(db, workId, [...next.values()], { overridden: true });
  return { before, overridden: work.overrides.includes(DOCUMENTS_OVERRIDE) };
}

/**
 * 上传的作品：按规则重算归属（上传、删除、改用途、改书名之后调用）。手动改过的作品只理顺 role，
 * 新上传的那份（added）按规则定属于谁，但不抢电子书。媒体库作品由扫描负责，这里不动。
 */
export function settleDocuments(db: DB, workId: string, { added, now = Date.now() }: { added?: string; now?: number } = {}): boolean {
  const work = db.select().from(works).where(eq(works.id, workId)).get();
  if (!work || work.origin !== "upload") return false;
  const eps = load(db, workId);
  const placed = classifyDocuments(work.title, eps.map((e) => e.assets.map((a) => ({ name: a.fileName, mediaType: a.mediaType }))));
  const places = new Map(eps.flatMap((e, i) => e.assets.flatMap((a, j) => (isDocument(a.mediaType) ? [[a.id, { ...placementOf(a), ...placed[i]![j]! }] as const] : []))));
  if (work.overrides.includes(DOCUMENTS_OVERRIDE)) {
    const p = added ? places.get(added) : undefined;
    return applyDocuments(db, workId, p ? [{ ...p, isBook: false }] : [], { now });
  }
  keepConvertedBook(places, convertedDocuments(db, [...places.keys()]));
  return applyDocuments(db, workId, [...places.values()], { now });
}

/** 去掉手动改过的标记，上传的作品马上按规则重算；媒体库作品由调用方接着扫描 */
export function resetDocuments(db: DB, workId: string) {
  applyDocuments(db, workId, [], { overridden: false });
  settleDocuments(db, workId);
}

/** 1.2 以前上传的作品没有这些标记：升级后第一次启动时补上。返回改了几部 */
export function backfillDocuments(db: DB, now = Date.now()): number {
  const ids = db.select({ id: works.id }).from(works).where(and(eq(works.origin, "upload"), isNull(works.deletedAt))).all();
  return db.transaction((tx) => ids.filter((w) => settleDocuments(tx as unknown as DB, w.id, { now })).length);
}

/** 作品里管理员自己给的音视频（子查询，workId 是值或外层的列） */
export const ownMedia = (db: DB, workId: string | typeof works.id) =>
  db
    .select({ id: assets.id })
    .from(assets)
    .innerJoin(episodes, eq(episodes.id, assets.episodeId))
    .where(and(eq(episodes.workId, workId), eq(assets.origin, "library"), inArray(assets.mediaType, ["audio", "video"]), isNull(assets.deletedAt), isNull(episodes.deletedAt)));

/** 作品里有没有管理员自己给的音视频 */
export const hasOwnMedia = (db: DB, workId: string) => ownMedia(db, workId).limit(1).get() != null;

/** 能转成有声书的作品：电子书是 EPUB，没有自己的音视频，也没配给有声书。只看库里的标记，一条查询查完；不给 workId 就是全部 */
export function convertibleWorks(db: DB, workId?: string): Set<string> {
  const book = alias(assets, "book");
  const holder = alias(episodes, "holder");
  const rows = db
    .select({ id: works.id })
    .from(book)
    .innerJoin(holder, eq(holder.id, book.episodeId))
    .innerJoin(works, eq(works.id, holder.workId))
    .where(
      and(
        workId == null ? undefined : eq(works.id, workId),
        eq(book.isBook, true),
        eq(book.mediaType, "epub"),
        isNull(book.deletedAt),
        isNull(holder.deletedAt),
        isNull(works.deletedAt),
        notExists(ownMedia(db, works.id)),
        notInArray(works.id, db.select({ id: documentLinks.sourceWorkId }).from(documentLinks).where(eq(documentLinks.active, true))),
      ),
    )
    .all();
  return new Set(rows.map((r) => r.id));
}
