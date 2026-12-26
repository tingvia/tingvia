/**
 * 听和读共用一个位置：进度仍各存各的，打开时比 updatedAt，新的为准，在这里换算到另一边。
 * 对不上就返回 null，各走各的。规则和 App 的 ListenReadStore.swift 一致；逐句时间由调用方给，方便测试
 */
import type { Progress } from "../player/progressRule";
import type { Asset, WorkDetail } from "../types";
import type { BookLocation } from "./location";
import { bookOf, candidates, chapterAt, chapterOfEpisode, chapterOfReading, chapterOnAir, chaptersOf, chapterStart, episodeOfChapter, hasOwnRecording, isGenerated, items, mediaAssets, NEAR_SECONDS, nextUp, spansOf, type UnreadyChapter } from "./structure";
import { indexOfLocation, locationOf, nearestAt, type Timeline } from "./timeline";

/** 看到哪：一本书一条 */
export type Reading = { documentId: string; workId: string; location: BookLocation; /** 存的时候在第几章 */ chapter?: number; /** 旁边几句，近的在前：这一句在录音里对不上时用 */ near?: BookLocation[]; updatedAt: number };

/** 上次停在离这一集结尾不到这么多秒的地方：再放这一集时从头开始，不接着放最后几秒（真正播完会自动接下一集） */
export const DONE_TAIL = 5;

export type TimelineOf = (audio: Asset) => Promise<Timeline | null>;
/** 换算到句（有逐句时间），还是只到章 */
export type Precision = "sentence" | "chapter";
export type AudioSpot = { episodeId: string; position: number };
export type BookSpot = { location: BookLocation; chapter: number; precision: Precision };
export type ListenTarget = ({ kind: "recording"; precision: Precision; chapter: number } & AudioSpot) | ({ kind: "unready" } & UnreadyChapter)
  /** 用户自己的录音里没有这一章 */
  | ({ kind: "unrecorded" } & UnreadyChapter);

const timed = (w: WorkDetail, episodeId: string) => {
  const e = items(w).find((x) => x.id === episodeId);
  return e && mediaAssets(e).find((a) => a.timelineUrl);
};
const timelineOf = async (w: WorkDetail, episodeId: string, get: TimelineOf) => {
  const audio = timed(w, episodeId);
  return audio ? get(audio) : null;
};

/** 听到第几秒 → 书里哪句。落在空档里：取最近的一句，这一章里隔得太远就只到章；在哪一章里都不是（片头）又离得远，对不上 */
export async function bookSpot(w: WorkDetail, at: AudioSpot, get: TimelineOf): Promise<BookSpot | null> {
  if (bookOf(w)?.mediaType !== "epub") return null;
  const inside = chapterOnAir(w, at.episodeId, at.position);
  const t = await timelineOf(w, at.episodeId, get);
  // 离得最近的可能是隔壁章的句子：正在某一章里时只看这一章的
  const own = t && inside != null ? t.filter((x) => chapterOnAir(w, at.episodeId, x.start) === inside) : t;
  const n = own?.length ? nearestAt(own, at.position, NEAR_SECONDS) : null;
  const chapter = inside ?? (n == null ? null : chapterOnAir(w, at.episodeId, own![n]!.start));
  if (chapter == null) return null;
  const c = chaptersOf(w)[chapter]!;
  if (n != null) return { location: { ...locationOf(own![n]!), title: c.title }, chapter, precision: "sentence" };
  return { location: chapterStart(c), chapter, precision: "chapter" };
}

/** 能念这一章的几段音频：自己的录音可能分在几集里、只占一集的一段；合成的是一整集。prefer 是正在听的那一集，和它同一类的排前面 */
function audiosOf(w: WorkDetail, chapter: number, prefer?: string): { episodeId: string; start: number; end: number }[] {
  const own = spansOf(w, chapter);
  const e = episodeOfChapter(w, chapter);
  const made = e ? [{ episodeId: e.id, start: 0, end: Infinity }] : [];
  return prefer != null && chapterOfEpisode(w, prefer) != null ? [...made, ...own] : [...own, ...made];
}

/** 这个位置在这一段音频的第几秒；对不上返回 null */
async function secondOf(w: WorkDetail, audio: { episodeId: string; start: number; end: number }, location: BookLocation, get: TimelineOf): Promise<number | null> {
  const t = (await timelineOf(w, audio.episodeId, get))?.filter((s) => s.start >= audio.start - 0.5 && s.start <= audio.end + 0.5);
  const n = t?.length ? indexOfLocation(t, location) : null;
  return n == null ? null : t![n]!.start;
}

/** 从这一章的开头听 */
export function chapterTarget(w: WorkDetail, chapter: number, prefer?: string): ListenTarget {
  const [audio] = audiosOf(w, chapter, prefer);
  if (audio) return { kind: "recording", episodeId: audio.episodeId, position: audio.start, precision: "chapter", chapter };
  return { kind: isGenerated(w) ? "unready" : "unrecorded", chapter, title: chaptersOf(w)[chapter]!.title };
}

type ListenOptions = {
  order?: readonly string[];
  /** 阅读器自己知道是第几章 */
  known?: number | null;
  /** 上次听到哪：只能对到章时接着它 */
  saved?: Progress;
  /** 旁边几句（同一章，近的在前） */
  near?: readonly BookLocation[];
  /** 正在听的那一集 */
  prefer?: string;
};

/** 书里的位置 → 从哪听。这一句在录音里对不上时取旁边最近的一句，再不行只到章 */
export async function listenTarget(w: WorkDetail, location: BookLocation, get: TimelineOf, { order = [], known = null, saved, near = [], prefer }: ListenOptions = {}): Promise<ListenTarget | null> {
  const chapter = known ?? (await findChapter(w, location, order, get));
  if (chapter == null) return null;
  const audios = audiosOf(w, chapter, prefer);
  for (const place of location.text ? [location, ...near] : []) {
    for (const audio of audios) {
      const position = await secondOf(w, audio, place, get);
      if (position != null) return { kind: "recording", episodeId: audio.episodeId, position, precision: "sentence", chapter };
    }
  }
  const start = chapterTarget(w, chapter, prefer);
  if (start.kind !== "recording") return start;
  // 正好是章的开头（点目录跳过来的），有逐句时间也不用找
  const timed = await timelineOf(w, start.episodeId, get);
  const listened = saved && !saved.finished && !saved.awaiting && audios.find((a) => a.episodeId === saved.episodeId && a.start <= saved.position && saved.position <= a.end);
  return listened && !(timed && !location.text) ? { ...start, episodeId: listened.episodeId, position: saved.position } : start;
}

/** 可能是几章里的一章（同一个文件里有几章，或者前半截是上一章的）：先看逐句时间里哪一章有这句 */
async function findChapter(w: WorkDetail, location: BookLocation, order: readonly string[], get: TimelineOf): Promise<number | null> {
  const same = candidates(w, location.href, order);
  const hits: number[] = [];
  for (const i of same.length > 1 ? same : []) {
    for (const audio of audiosOf(w, i)) {
      if ((await secondOf(w, audio, location, get)) == null) continue;
      hits.push(i);
      break;
    }
  }
  // 两章里都有这句（「他点点头。」）：靠文字分不出来
  return chapterAt(w, location, order, (i) => hits.length === 1 && hits[0] === i);
}

/** 打开阅读器：听得更新时，从听到的那句开始看。读得更新、对不上、没听过返回 null（照原来的阅读位置打开） */
export async function openingBookSpot(w: WorkDetail, listened: Progress | undefined, reading: Reading | undefined, get: TimelineOf): Promise<BookSpot | null> {
  if (!listened || listened.updatedAt <= (reading?.updatedAt ?? 0)) return null;
  // 停在没转好的一章前面：从那一章看起
  if (listened.awaiting) {
    const next = nextUp(w, listened.episodeId);
    const chapter = next.kind === "unready" ? next.chapter : next.kind === "episode" ? chapterOfEpisode(w, next.episode.id) : null;
    if (chapter != null) return { location: chapterStart(chaptersOf(w)[chapter]!), chapter, precision: "chapter" };
  }
  const spot = await bookSpot(w, listened, get);
  // 只能对到章、原来就读到这一章里：留在原来的地方，别退回章首
  if (spot?.precision === "chapter" && reading && reading.documentId === bookOf(w)?.id && chapterOfReading(w, reading) === spot.chapter) return null;
  return spot;
}

/**
 * 自动换过去听行不行（点「继续听」、暂停着看书）。有自己录音的作品永远接着自己的录音：对得到它的某一句才换，
 * 只到章、没录到的都留在上次听到的地方。上次听的就是合成的声音时照合成的来
 */
export function mayMoveTo(w: WorkDetail, target: ListenTarget, listenedEpisodeId?: string): boolean {
  if (target.kind === "unrecorded") return false;
  if (!hasOwnRecording(w) || (listenedEpisodeId != null && chapterOfEpisode(w, listenedEpisodeId) != null)) return true;
  return target.kind === "recording" && target.precision === "sentence" && chapterOfEpisode(w, target.episodeId) == null;
}

/** 点播放：读得更新时，从读到的地方开始听。听得更新、对不上、没读过返回 null（照原来的续播） */
export async function openingListenTarget(w: WorkDetail, listened: Progress | undefined, reading: Reading | undefined, get: TimelineOf): Promise<ListenTarget | null> {
  if (!reading || reading.documentId !== bookOf(w)?.id || reading.updatedAt <= (listened?.updatedAt ?? 0)) return null;
  const target = await listenTarget(w, reading.location, get, { known: chapterOfReading(w, reading), saved: listened, near: reading.near, prefer: listened?.episodeId });
  if (target && !mayMoveTo(w, target, listened?.episodeId)) return null;
  // 只能对到章、原来就听到这一章里（多半听完了）：照原来的续播
  if (target?.kind === "recording" && target.precision === "chapter" && target.episodeId === listened?.episodeId) return null;
  return target;
}

/**
 * 同一集换了音频（重新生成、换了声音）：集 id 不变，秒数对不上了。按上次听到的那句找新的秒数；
 * 没记下是哪句、找不到时用原来的秒数，不超过新的时长
 */
export async function relocate(position: number, sentence: BookLocation | undefined, audio: Asset, get: TimelineOf): Promise<number> {
  const t = sentence && audio.timelineUrl ? await get(audio) : null;
  const n = t && indexOfLocation(t, sentence!);
  if (n != null) return t![n]!.start;
  return audio.duration ? Math.min(position, Math.max(0, audio.duration - 1)) : position;
}

export type ResumeTarget = { kind: "episode"; episodeId: string; at: number; assetId?: string } | ({ kind: "unready"; after: string | null } & UnreadyChapter);

/** 点播放该从哪开始：读得更新就从读到的地方，否则接着上次听的。没听过、听完了返回 null（从头） */
export async function resumeTarget(w: WorkDetail, listened: Progress | undefined, reading: Reading | undefined, get: TimelineOf): Promise<ResumeTarget | null> {
  const target = await openingListenTarget(w, listened, reading, get);
  if (target?.kind === "recording") return { kind: "episode", episodeId: target.episodeId, at: target.position };
  if (target?.kind === "unready") return { ...target, kind: "unready", after: items(w).some((e) => e.id === listened?.episodeId) ? listened!.episodeId : null };
  const episode = listened && !listened.finished ? items(w).find((e) => e.id === listened.episodeId) : undefined;
  if (!episode) return null;
  if (listened!.awaiting) {
    const next = nextUp(w, episode.id);
    if (next.kind === "unready") return { ...next, after: episode.id };
    if (next.kind === "episode") return { kind: "episode", episodeId: next.episode.id, at: 0 };
  }
  if (listened!.duration > 0 && listened!.position > listened!.duration - DONE_TAIL) return { kind: "episode", episodeId: episode.id, at: 0 };
  const audio = mediaAssets(episode).find((a) => a.id === listened!.assetId);
  if (audio) return { kind: "episode", episodeId: episode.id, assetId: audio.id, at: listened!.position };
  const replaced = mediaAssets(episode)[0];
  return { kind: "episode", episodeId: episode.id, at: replaced ? await relocate(listened!.position, listened!.sentence, replaced, get) : 0 };
}
