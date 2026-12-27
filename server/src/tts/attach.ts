import { and, asc, desc, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { DB } from "../db";
import { assets, episodes, generatedAudio, ttsJobs, works } from "../db/schema";
import { newId, sha256 } from "../lib/crypto";
import { inList } from "../library/rows";
import { TIMELINE_GROUP } from "../library/rules";

// 转好的每一章是真正的一集（episodes.origin = generated），音频是它的主资源（assets.origin = generated）。
// 它们的去留跟着文档走：文档在扫描时消失 → 一起软删除（客户端收到墓碑）；文档回来（30 天内放回、改名）→ 一起恢复；
// 文档删除超过保留期 → 产物目录和记录一起删掉。

export const GENERATED_RETENTION_MS = 30 * 24 * 3600_000;

export type FinishedChapter = { chapter: number; title: string; href: string; filePath: string; fileName: string; fileSize: number; duration: number };
type Job = Pick<typeof ttsJobs.$inferSelect, "id" | "documentAssetId" | "sourceName" | "model" | "voice" | "chapters">;

/** 新的一章的集 id。again：算出来的已经被别的章占着时换一个 */
export function chapterEpisodeId(documentAssetId: string, chapter: number, href: string, again = 0): string {
  const h = sha256(`${documentAssetId}:${chapter}:${href}${again > 0 ? `:${again}` : ""}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

type Known = { id: string; chapter: number | null; href: string | null; title: string };

/**
 * 每一章用哪个集 id。听到哪、书签都记在集上，所以重新生成时要沿用这本书以前那一章的集：
 * 先按文件和标题认（分章规则升级、书换了新版本后，第几章会错开），再按第几章和文件认（只是改了标题），都没有才给新的。
 * known：这份文档转过的集，要沿用的排在前面；taken：这次任务已经挂好的章
 */
export function chapterIds(documentAssetId: string, chapters: { href: string; title: string }[], known: Known[], taken = new Map<number, string>()): string[] {
  const ids = chapters.map((_, i) => taken.get(i));
  const used = new Set(taken.values());
  const reuse = (same: (k: Known, c: { href: string; title: string }, i: number) => boolean) => {
    for (const [i, c] of chapters.entries()) {
      if (ids[i]) continue;
      const k = known.find((x) => !used.has(x.id) && same(x, c, i));
      if (!k) continue;
      ids[i] = k.id;
      used.add(k.id);
    }
  };
  reuse((k, c, i) => k.href === c.href && k.title === c.title && k.chapter === i);
  reuse((k, c) => k.href === c.href && k.title === c.title);
  reuse((k, c, i) => k.href === c.href && k.chapter === i);
  for (const k of known) used.add(k.id);
  return chapters.map((c, i) => {
    let id = ids[i];
    for (let again = 0; !id; again++) {
      const fresh = chapterEpisodeId(documentAssetId, i, c.href, again);
      if (!used.has(fresh)) id = fresh;
    }
    used.add(id);
    return id;
  });
}

/** 这份文档有没有别的任务转好的章（重新生成时要等新的全部完成才换） */
export const hasOtherVersion = (db: DB, job: Job): boolean =>
  db
    .select({ id: generatedAudio.assetId })
    .from(generatedAudio)
    .where(and(eq(generatedAudio.documentAssetId, job.documentAssetId), ne(generatedAudio.jobId, job.id)))
    .limit(1)
    .get() != null;

/** 文档现在在哪部作品；文档、集不在了返回 null */
function workOfDocument(db: DB, documentAssetId: string): string | null {
  const d = db
    .select({ workId: episodes.workId })
    .from(assets)
    .innerJoin(episodes, eq(episodes.id, assets.episodeId))
    .where(and(eq(assets.id, documentAssetId), isNull(assets.deletedAt), isNull(episodes.deletedAt)))
    .get();
  return d?.workId ?? null;
}

/** 转换进度变了：刷新文档所在的作品，客户端下次同步会重新拉详情 */
export function touchDocumentWork(db: DB, documentAssetId: string, now = Date.now()) {
  const id = workOfDocument(db, documentAssetId);
  if (id) db.update(works).set({ updatedAt: now }).where(eq(works.id, id)).run();
}

/** 挂上转好的几章；已经挂过的（重启后接着做）不重复挂。文档不在了返回 false */
export function attachChapters(db: DB, job: Job, dir: string, chapters: FinishedChapter[], now = Date.now()): boolean {
  return db.transaction((tx) => {
    const workId = workOfDocument(tx as unknown as DB, job.documentAssetId);
    if (!workId) return false;
    const attached = new Map(
      tx.select({ n: generatedAudio.chapter, id: assets.episodeId }).from(generatedAudio).innerJoin(assets, eq(assets.id, generatedAudio.assetId)).where(eq(generatedAudio.jobId, job.id)).all().map((r) => [r.n, r.id]),
    );
    const fresh = chapters.filter((c) => !attached.has(c.chapter));
    if (fresh.length === 0) return true;
    // 现在还在的先沿用，再是最近删掉的（取消过、删过有声书）
    const known = tx
      .select({ id: episodes.id, chapter: episodes.textChapter, href: episodes.textHref, title: episodes.title })
      .from(episodes)
      .where(and(eq(episodes.textDocumentId, job.documentAssetId), eq(episodes.origin, "generated")))
      .orderBy(sql`${episodes.deletedAt} is not null`, desc(episodes.deletedAt), asc(episodes.index))
      .all();
    // 按整本的目录来排，不只看转好的几章：后面的章认领的集，前面的不能先占
    const ids = chapterIds(job.documentAssetId, job.chapters ?? chapters, known, attached);
    for (const c of fresh) {
      const id = ids[c.chapter]!;
      const values = {
        workId,
        index: c.chapter + 1,
        title: c.title,
        role: "item" as const,
        origin: "generated" as const,
        textDocumentId: job.documentAssetId,
        textHref: c.href,
        textChapter: c.chapter,
        updatedAt: now,
      };
      tx.insert(episodes).values({ id, ...values, createdAt: now }).onConflictDoUpdate({ target: episodes.id, set: { ...values, deletedAt: null } }).run();
      const assetId = newId();
      tx.insert(assets)
        .values({
          id: assetId,
          episodeId: id,
          role: "primary",
          mediaType: "audio",
          mimeType: "audio/mp4",
          title: null,
          fileName: c.fileName,
          filePath: c.filePath,
          fileSize: c.fileSize,
          duration: c.duration,
          timelineGroup: TIMELINE_GROUP,
          origin: "generated",
          createdAt: now,
          updatedAt: now,
        })
        .run();
      tx.insert(generatedAudio)
        .values({ assetId, documentAssetId: job.documentAssetId, jobId: job.id, chapter: c.chapter, sourceName: job.sourceName, model: job.model, voice: job.voice, dir, createdAt: now })
        .run();
    }
    tx.update(works).set({ updatedAt: now }).where(eq(works.id, workId)).run();
    return true;
  });
}

/**
 * 全部完成：在一个事务里换掉以前的（集 id 相同的留着，只换音频）、任务标成完成。
 * 返回旧的产物目录，由调用方删；文档不在了返回 null
 */
export function finishJob(db: DB, job: Job, dir: string, chapters: FinishedChapter[], now = Date.now()): string[] | null {
  return db.transaction((tx) => {
    const t = tx as unknown as DB;
    // 先挂新的再拿掉旧的：拿掉时看得出哪些集还有音频
    if (!attachChapters(t, job, dir, chapters, now)) return null;
    const old = detach(t, and(eq(generatedAudio.documentAssetId, job.documentAssetId), ne(generatedAudio.jobId, job.id))!, now);
    tx.update(ttsJobs).set({ status: "done", phase: null, finishedAt: now, updatedAt: now }).where(eq(ttsJobs.id, job.id)).run();
    touchDocumentWork(t, job.documentAssetId, now);
    return old;
  });
}

/** 拿掉一次任务转好的全部章节（取消、后台删除）：软删除、记录删掉，返回产物目录，由调用方删 */
export const detachJob = (db: DB, jobId: string, now = Date.now()) => db.transaction((tx) => detach(tx as unknown as DB, eq(generatedAudio.jobId, jobId), now));

function detach(db: DB, where: SQL, now: number): string[] {
  const rows = db.select().from(generatedAudio).where(where).all();
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.assetId);
  const epIds = db.select({ id: assets.episodeId }).from(assets).where(inList(assets.id, ids)).all().map((r) => r.id);
  db.update(assets).set({ deletedAt: now, updatedAt: now }).where(and(inList(assets.id, ids), isNull(assets.deletedAt))).run();
  db.delete(generatedAudio).where(inList(generatedAudio.assetId, ids)).run();
  const alive = new Set(db.select({ id: assets.episodeId }).from(assets).where(and(inList(assets.episodeId, epIds), isNull(assets.deletedAt))).all().map((r) => r.id));
  const empty = epIds.filter((id) => !alive.has(id));
  db.update(episodes).set({ updatedAt: now }).where(inList(episodes.id, [...alive])).run();
  db.update(episodes).set({ deletedAt: now, updatedAt: now }).where(and(inList(episodes.id, empty), isNull(episodes.deletedAt))).run();
  touchWorks(db, epIds, now);
  return [...new Set(rows.map((r) => r.dir))];
}

function touchWorks(db: DB, episodeIds: string[], now: number) {
  const ids = db.selectDistinct({ id: episodes.workId }).from(episodes).where(inList(episodes.id, episodeIds)).all().map((r) => r.id);
  db.update(works).set({ updatedAt: now }).where(inList(works.id, ids)).run();
}

/**
 * 转好的章跟着文档：扫描写库、后台删除文件之后调用（同一个事务里）。
 * 文档删了 → 集和音频软删除；文档还在（或回来了）→ 恢复，换了作品就跟过去。
 */
export function syncGenerated(db: DB, now = Date.now()) {
  const doc = alias(assets, "doc");
  const docEpisode = alias(episodes, "doc_episode");
  const rows = db
    .select({
      assetId: assets.id,
      assetDeleted: assets.deletedAt,
      episodeId: episodes.id,
      episodeDeleted: episodes.deletedAt,
      workId: episodes.workId,
      docDeleted: doc.deletedAt,
      docEpisodeDeleted: docEpisode.deletedAt,
      docWork: docEpisode.workId,
    })
    .from(generatedAudio)
    .innerJoin(assets, eq(assets.id, generatedAudio.assetId))
    .innerJoin(episodes, eq(episodes.id, assets.episodeId))
    .innerJoin(doc, eq(doc.id, generatedAudio.documentAssetId))
    .innerJoin(docEpisode, eq(docEpisode.id, doc.episodeId))
    .all();
  const gone: typeof rows = [];
  const back = new Map<string, typeof rows>();
  for (const r of rows) {
    if (r.docDeleted != null || r.docEpisodeDeleted != null) {
      if (r.assetDeleted == null || r.episodeDeleted == null) gone.push(r);
    } else if (r.assetDeleted != null || r.episodeDeleted != null || r.workId !== r.docWork) back.set(r.docWork, [...(back.get(r.docWork) ?? []), r]);
  }
  if (gone.length > 0) {
    db.update(assets).set({ deletedAt: now, updatedAt: now }).where(and(inList(assets.id, gone.map((r) => r.assetId)), isNull(assets.deletedAt))).run();
    db.update(episodes).set({ deletedAt: now, updatedAt: now }).where(and(inList(episodes.id, gone.map((r) => r.episodeId)), isNull(episodes.deletedAt))).run();
    touchWorks(db, gone.map((r) => r.episodeId), now);
  }
  for (const [workId, list] of back) {
    // 换了作品：原来那部也要刷新
    touchWorks(db, list.map((r) => r.episodeId), now);
    db.update(assets).set({ deletedAt: null, updatedAt: now }).where(inList(assets.id, list.map((r) => r.assetId))).run();
    db.update(episodes).set({ deletedAt: null, workId, updatedAt: now }).where(inList(episodes.id, list.map((r) => r.episodeId))).run();
    touchWorks(db, list.map((r) => r.episodeId), now);
  }
}

/** 数据目录搬了地方（换成 Docker、换了盘）：库里记的是旧的绝对路径，成品跟着数据目录过来了就改成新的，免得重新生成 */
export function relocateGenerated(db: DB, root: string) {
  const rows = db.select({ g: generatedAudio, filePath: assets.filePath }).from(generatedAudio).innerJoin(assets, eq(assets.id, generatedAudio.assetId)).all();
  for (const { g, filePath } of rows) {
    const dir = join(root, g.documentAssetId, g.jobId);
    if (g.dir === dir) continue;
    const file = join(dir, basename(filePath.replaceAll("\\", "/")));
    if (!existsSync(file)) continue;
    db.transaction((tx) => {
      tx.update(generatedAudio).set({ dir }).where(eq(generatedAudio.assetId, g.assetId)).run();
      tx.update(assets).set({ filePath: file }).where(eq(assets.id, g.assetId)).run();
    });
  }
}

/** 文档删除超过保留期的：删掉产物目录和记录（集和资源行留着当墓碑）；换掉旧版本后没来得及删的目录也清掉。返回清了几本 */
export async function purgeGenerated(db: DB, root: string, now = Date.now()): Promise<number> {
  const doc = alias(assets, "doc");
  const stale = db
    .selectDistinct({ jobId: generatedAudio.jobId, dir: generatedAudio.dir })
    .from(generatedAudio)
    .innerJoin(doc, eq(doc.id, generatedAudio.documentAssetId))
    .where(lt(doc.deletedAt, now - GENERATED_RETENTION_MS))
    .all();
  for (const s of stale) {
    await rm(s.dir, { recursive: true, force: true });
    db.delete(generatedAudio).where(eq(generatedAudio.jobId, s.jobId)).run();
  }
  const used = new Set(db.selectDistinct({ id: generatedAudio.jobId }).from(generatedAudio).all().map((r) => r.id));
  const ended = db.select({ id: ttsJobs.id, doc: ttsJobs.documentAssetId }).from(ttsJobs).where(inArray(ttsJobs.status, ["done", "cancelled"])).all();
  for (const j of ended) {
    const dir = join(root, j.doc, j.id);
    if (!used.has(j.id) && existsSync(dir)) await rm(dir, { recursive: true, force: true });
  }
  return stale.length;
}

/** 一批音频里哪些是转出来的：资源 id → 它的文档、第几章、来源和声音 */
export function generatedInfo(db: DB, assetIds: string[]) {
  if (assetIds.length === 0) return new Map<string, GeneratedInfo>();
  const rows = db
    .select({ g: generatedAudio, sourceId: ttsJobs.sourceId, voiceName: ttsJobs.voiceName })
    .from(generatedAudio)
    .innerJoin(ttsJobs, eq(ttsJobs.id, generatedAudio.jobId))
    .where(inList(generatedAudio.assetId, assetIds))
    .all();
  return new Map<string, GeneratedInfo>(rows.map((r) => [r.g.assetId, { ...r.g, sourceId: r.sourceId, voiceName: r.voiceName }]));
}
export type GeneratedInfo = typeof generatedAudio.$inferSelect & { sourceId: string; voiceName: string | null };

/** 一章的产物：第 chapter 章（0 起）的 001.m4a / 001.json（时间轴） */
export const chapterFile = (dir: string, chapter: number, ext: "m4a" | "json") => join(dir, `${String(chapter + 1).padStart(3, "0")}.${ext}`);
