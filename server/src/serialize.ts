import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "./db";
import { assets, episodes, works, type BookChapter } from "./db/schema";
import type { linkedDocuments } from "./agents/links";
import type { Lang } from "./i18n";
import { inList } from "./library/rows";
import type { FollowManager } from "./follow";
import { isOffline, remainingSeconds, type JobRow, type TtsManager } from "./tts";
import { generatedInfo, type GeneratedInfo } from "./tts/attach";
import { locateChapter } from "./tts/contents";

type WorkRow = typeof works.$inferSelect;
type EpisodeRow = typeof episodes.$inferSelect;
type AssetRow = typeof assets.$inferSelect;

const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());

/** 集数：all 是全部，items 不含只装着整部作品的文档的容器 */
export type EpisodeCount = { all: number; items: number };
export const NO_EPISODES: EpisodeCount = { all: 0, items: 0 };

export function workSummary(w: WorkRow, n: EpisodeCount = NO_EPISODES) {
  if (w.deletedAt != null) return { id: w.id, deleted: true, updatedAt: iso(w.updatedAt) };
  return {
    id: w.id,
    title: w.title,
    subtitle: w.subtitle,
    author: w.author,
    narrator: w.narrator,
    kind: w.kind,
    tags: w.tags,
    seriesName: w.seriesName,
    seriesIndex: w.seriesIndex,
    coverUrl: w.coverPath ? `/api/v1/works/${w.id}/cover?v=${w.updatedAt}` : null,
    episodeCount: n.all,
    itemCount: n.items,
    updatedAt: iso(w.updatedAt),
    deleted: false,
  };
}

export function episodeCounts(db: DB, workIds: string[]): Map<string, EpisodeCount> {
  if (workIds.length === 0) return new Map();
  const rows = db
    .select({ workId: episodes.workId, all: count(), items: sql<number>`sum(${episodes.role} = 'item')` })
    .from(episodes)
    .where(and(inList(episodes.workId, workIds), isNull(episodes.deletedAt)))
    .groupBy(episodes.workId)
    .all();
  return new Map(rows.map((r) => [r.workId, { all: r.all, items: r.items }]));
}

/** followed：自己的录音和电子书对上了，这份结果的版本。版本写在地址里，客户端按地址缓存，重做后才会再取 */
export function assetDto(a: AssetRow, g: GeneratedInfo | undefined, voice: string | null, followed?: string) {
  const timelineUrl = g ? `/api/v1/assets/${a.id}/timeline` : followed ? `/api/v1/assets/${a.id}/timeline?v=${followed}` : null;
  return {
    id: a.id,
    role: a.role,
    mediaType: a.mediaType,
    mimeType: a.mimeType,
    title: a.title,
    fileName: a.fileName,
    fileSize: a.fileSize,
    duration: a.duration,
    chapters: a.chapters,
    timelineGroup: a.timelineGroup,
    scope: a.scope,
    isBook: a.isBook,
    streamUrl: `/api/v1/assets/${a.id}/stream`,
    downloadUrl: `/api/v1/assets/${a.id}/download`,
    ...(a.mediaType === "audio" && { timelineUrl, aiGenerated: g != null, voice }),
    ...(a.mediaType === "video" && timelineUrl && { timelineUrl }),
    updatedAt: iso(a.updatedAt),
  };
}

export type ChapterState = "ready" | "working" | "waiting" | "none";

/** 一章在自己录音里的一段（秒） */
export type Recorded = { episodeId: string; start: number; end: number };

/** 电子书每一章：有没有转好、是哪一集。job 是正在转（或停下来）的任务 */
function contentsDto(contents: BookChapter[], ready: Map<number, string>, job: JobRow | undefined, recorded: Map<number, Recorded[]>) {
  const states = new Map<number, ChapterState>();
  job?.chapters?.forEach((c, i) => {
    const at = locateChapter(contents, { chapter: i, href: c.href, title: c.title });
    if (at != null) states.set(at, job.status === "running" && job.phase === "synthesizing" && i === job.doneChapters ? "working" : "waiting");
  });
  return contents.map((c, i) => ({ ...c, episodeId: ready.get(i) ?? null, state: ready.has(i) ? ("ready" as const) : (states.get(i) ?? "none"), recorded: recorded.get(i) ?? [] }));
}

/** 给客户端和后台看的状态：连不上合成来源停下的单独算 offline，界面说「在等电脑」而不是「出错」 */
export const conversionStatus = (j: JobRow) => (isOffline(j) ? ("offline" as const) : j.status);

function conversionDto(tts: TtsManager, job: JobRow, lang: Lang) {
  return {
    status: conversionStatus(job),
    done: job.doneChapters,
    total: job.totalChapters,
    etaSeconds: remainingSeconds(job),
    ...tts.labels(job, lang),
  };
}

/**
 * 作品详情。客户端和后台共用，后台再往上加自己的字段。
 * linked：配对来的电子书，给客户端看时并进来；后台看到的仍是两部作品
 */
export async function workDetail(ctx: { db: DB; tts: TtsManager; follow: FollowManager }, w: WorkRow, lang: Lang, linked: ReturnType<typeof linkedDocuments> = null) {
  const book = ctx.db
    .select({ id: assets.id, mediaType: assets.mediaType, filePath: assets.filePath, fileSize: assets.fileSize })
    .from(assets)
    .innerJoin(episodes, eq(episodes.id, assets.episodeId))
    .where(and(eq(episodes.workId, w.id), eq(assets.isBook, true), isNull(assets.deletedAt), isNull(episodes.deletedAt)))
    .get();
  // 先等目录，下面的一口气同步读完：中间不会有章节刚好转好、前后对不上
  // 配对来的电子书给目录，但章节状态一律是 none：这部作品的音频是用户自己的，不会再转
  const shown = linked?.assets.find((a) => a.id === linked.bookId) ?? book;
  const contents = shown?.mediaType === "epub" ? await ctx.tts.contents.get(shown) : null;
  const eps = ctx.db
    .select()
    .from(episodes)
    .where(and(eq(episodes.workId, w.id), isNull(episodes.deletedAt)))
    // 转好的章排在原有的集后面：老 App 看到的前几集和以前一样
    .orderBy(desc(episodes.origin), asc(episodes.index), asc(episodes.createdAt))
    .all();
  const all = ctx.db
    .select()
    .from(assets)
    .where(and(inArray(assets.episodeId, ctx.db.select({ id: episodes.id }).from(episodes).where(eq(episodes.workId, w.id))), isNull(assets.deletedAt)))
    .orderBy(asc(assets.sortOrder), asc(assets.createdAt))
    .all();
  const followed = ctx.follow.results(w.id);
  const recorded = new Map<number, Recorded[]>();
  if (followed.documentId === shown?.id)
    for (const { episodeId, spans } of followed.spans)
      for (const { chapter, start, end } of spans) recorded.set(chapter, [...(recorded.get(chapter) ?? []), { episodeId, start, end }]);
  const assetsOf = Map.groupBy(all, (a) => a.episodeId);
  const generated = generatedInfo(ctx.db, all.filter((a) => a.origin === "generated").map((a) => a.id));
  const ready = new Map<number, string>();
  /** 这一集对应目录里的第几章；文件换过、对不上时 chapter 是 null */
  const textOf = (e: EpisodeRow) => {
    if (!e.textDocumentId || e.textHref == null) return null;
    const chapter = e.textChapter == null || !contents || e.textDocumentId !== shown?.id ? null : locateChapter(contents, { chapter: e.textChapter, href: e.textHref, title: e.title });
    if (chapter != null) ready.set(chapter, e.id);
    return { documentId: e.textDocumentId, href: e.textHref, chapter };
  };
  const list = eps.map((e) => {
    const mine = assetsOf.get(e.id) ?? [];
    return {
      id: e.id,
      index: e.index,
      title: e.title,
      description: e.description,
      duration: mine.find((a) => a.role === "primary")?.duration ?? null,
      role: e.role,
      text: textOf(e),
      assets: mine.map((a) => {
        const g = generated.get(a.id);
        // 有配对的电子书时只有它是电子书
        return { ...assetDto(a, g, g ? ctx.tts.labels(g, lang).voice : null, followed.byAsset.get(a.id)?.version), ...(linked && { isBook: false }) };
      }),
      updatedAt: iso(e.updatedAt),
    };
  });
  // 排在最后，都是只装文档的集
  const last = Math.max(0, ...eps.map((e) => e.index));
  const extra = (linked?.episodes ?? []).map((e, i) => ({
    id: e.id,
    index: last + i + 1,
    title: e.title,
    description: e.description,
    duration: null,
    role: "documents" as const,
    text: null,
    assets: linked!.assets.filter((a) => a.episodeId === e.id).map((a) => ({ ...assetDto(a, undefined, null), scope: "work" as const, isBook: a.id === linked!.bookId })),
    updatedAt: iso(e.updatedAt),
  }));
  const job = book && !linked ? ctx.tts.activeFor([book.id]).at(-1) : undefined;
  return {
    ...workSummary(w, { all: eps.length + extra.length, items: eps.filter((e) => e.role === "item").length }),
    description: w.description,
    episodes: [...list, ...extra],
    contents: contents && contentsDto(contents, ready, job, recorded),
    conversion: job ? conversionDto(ctx.tts, job, lang) : null,
  };
}
