/**
 * 一部作品 = 目录（集）+ 电子书 + 附件。作品页、播放、听读换算都从这里取。
 * 规则和 App 的 WorkStructure.swift 一致，纯函数，不碰浏览器
 */
import type { Asset, BookChapter, Episode, WorkDetail } from "../types";
import { hrefKey, matchSentence, squash, type BookLocation } from "./location";

const MEDIA = new Set(["audio", "video"]);

/** 真正的集，按顺序。显示、计数、上一集 / 下一集、连播、继续收听都只看它（容器的 index 可能和第 1 章一样） */
export const items = (w: Pick<WorkDetail, "episodes">): Episode[] => w.episodes.filter((e) => e.role !== "documents");

/** 一集里能放的音视频（不含附件） */
export const mediaAssets = (e: Episode) => e.assets.filter((a) => a.role !== "attachment" && MEDIA.has(a.mediaType));
export const hasMedia = (e: Episode) => mediaAssets(e).length > 0;

const workDocuments = (w: WorkDetail) => w.episodes.flatMap((e) => e.assets).filter((a) => a.scope === "work");
export const bookOf = (w: WorkDetail): Asset | null => workDocuments(w).find((a) => a.isBook) ?? null;
/** 属于整部作品的附件（不含电子书） */
export const workAttachments = (w: WorkDetail) => workDocuments(w).filter((a) => !a.isBook);
/** 只属于这一集的文档。字幕是播放时用的，不列出来 */
export const episodeDocuments = (e: Episode) =>
  e.assets.filter((a) => a.scope !== "work" && a.mediaType !== "subtitle" && (a.role === "attachment" || !MEDIA.has(a.mediaType)));

export const chaptersOf = (w: WorkDetail): BookChapter[] => w.contents ?? [];

/** 有声书是合成的（正在转，或者有转好的章）：没录音的章是「还没转好」。用户自己的录音没有对应的章（前言、附录没人读）不算 */
export const isGenerated = (w: WorkDetail) => w.conversion != null || w.episodes.some((e) => e.assets.some((a) => a.aiGenerated));

// ───────────── 集 ↔ 章 ─────────────

/** 音频落在空档里时，隔多久以内的句子还算数（秒） */
export const NEAR_SECONDS = 30;

const isSynthetic = (e: Episode) => e.assets.some((a) => a.aiGenerated);
/** 用户自己的录音（视频也算） */
export const isOwn = (e: Episode) => hasMedia(e) && !isSynthetic(e);
export const hasOwnRecording = (w: WorkDetail) => items(w).some(isOwn);

/** 这一集是合成的第几章；自己的录音（一集可能有好几章，见 chapterOnAir）、对不上的返回 null */
export function chapterOfEpisode(w: WorkDetail, episodeId: string): number | null {
  const chapters = chaptersOf(w);
  const e = items(w).find((x) => x.id === episodeId);
  if (!e || !isSynthetic(e)) return null;
  const c = e.text?.chapter;
  if (c != null && chapters[c] && e.text!.documentId === bookOf(w)?.id) return c;
  const i = chapters.findIndex((x) => x.episodeId === e.id);
  return i < 0 ? null : i;
}

/** 合成的那一集；没转好返回 null。自己的录音看 spansOf */
export function episodeOfChapter(w: WorkDetail, chapter: number): Episode | null {
  const c = chaptersOf(w)[chapter];
  if (!c) return null;
  const all = items(w);
  const e = (c.episodeId != null && all.find((x) => x.id === c.episodeId)) || all.find((x) => x.text?.chapter === chapter && chapterOfEpisode(w, x.id) === chapter);
  return e && hasMedia(e) ? e : null;
}

type Span = { chapter: number; start: number; end: number };
const spanCache = new WeakMap<WorkDetail, Map<string, Span[]>>();
/** 自己的录音：每一集里有哪几章，按念的先后 */
function spansByEpisode(w: WorkDetail): Map<string, Span[]> {
  let map = spanCache.get(w);
  if (map) return map;
  map = new Map(items(w).filter(isOwn).map((e) => [e.id, []]));
  chaptersOf(w).forEach((c, chapter) => {
    for (const { episodeId, start, end } of c.recorded ?? []) if (end > start) map!.get(episodeId)?.push({ chapter, start, end });
  });
  for (const list of map.values()) list.sort((a, b) => a.start - b.start);
  spanCache.set(w, map);
  return map;
}

/** 这一章在自己录音里的哪几段；没录、没对上是空的 */
export const spansOf = (w: WorkDetail, chapter: number) => (chaptersOf(w)[chapter]?.recorded ?? []).filter((r) => r.end > r.start && spansByEpisode(w).has(r.episodeId));

/** 这一章能听：有合成的，或者自己录了 */
export const hasSound = (w: WorkDetail, chapter: number) => episodeOfChapter(w, chapter) != null || spansOf(w, chapter).length > 0;

/** 这一集和书对得上 */
export const followsBook = (w: WorkDetail, episodeId: string) => chapterOfEpisode(w, episodeId) != null || !!spansByEpisode(w).get(episodeId)?.length;

/** 这一集的这一秒在念第几章；片头、广告、章和章之间是 null */
export function chapterOnAir(w: WorkDetail, episodeId: string, time: number): number | null {
  const own = spansByEpisode(w).get(episodeId);
  if (!own) return chapterOfEpisode(w, episodeId);
  return own.findLast((s) => s.start <= time + 0.02 && time <= s.end)?.chapter ?? null;
}

/** 这一秒之前最后念到的是第几章 */
export const lastChapterOnAir = (w: WorkDetail, episodeId: string, time: number): number | null =>
  spansByEpisode(w).get(episodeId)?.findLast((s) => s.start <= time)?.chapter ?? chapterOfEpisode(w, episodeId);

/** 和这一集连着放的几集（含它自己）。有合成的章时，用户自己的音频和合成的章各是一条，互不接着放 */
function lineOf(w: WorkDetail, episodeId: string): Episode[] {
  const all = items(w);
  const e = all.find((x) => x.id === episodeId);
  if (!e || !isGenerated(w)) return all;
  return all.filter((x) => isSynthetic(x) === isSynthetic(e));
}

/** 听和看能不能对上：至少有一章有录音 */
export const isLinked = (w: WorkDetail) => bookOf(w)?.mediaType === "epub" && chaptersOf(w).some((_, i) => hasSound(w, i));

// ───────────── 接下来放什么 ─────────────

/** 没有声音的一章。目录没读出来（contents 是 null）时不知道是哪一章，chapter、title 是 null */
export type UnreadyChapter = { chapter: number | null; title: string | null };
export type NextUp = { kind: "episode"; episode: Episode } | ({ kind: "unready" } & UnreadyChapter) | { kind: "end" };

/** 这一集之后放什么（在同一条里，见 lineOf）。合成的有声书按章走，没转好的章不跳过 */
export function nextUp(w: WorkDetail, episodeId: string): NextUp {
  const line = lineOf(w, episodeId);
  const at = line.findIndex((e) => e.id === episodeId);
  if (at < 0) return { kind: "end" };
  const chapters = chaptersOf(w);
  const chapter = isGenerated(w) ? chapterOfEpisode(w, episodeId) : null;
  if (chapter != null) {
    if (chapter + 1 >= chapters.length) return { kind: "end" };
    const episode = episodeOfChapter(w, chapter + 1);
    return episode ? { kind: "episode", episode } : { kind: "unready", chapter: chapter + 1, title: chapters[chapter + 1]!.title };
  }
  const episode = line.slice(at + 1).find(hasMedia);
  if (episode) return { kind: "episode", episode };
  // 还在转、但不知道后面有哪些章：不能当作整部听完
  if (w.conversion && !chapters.length && isSynthetic(line[at]!)) return { kind: "unready", chapter: null, title: null };
  return { kind: "end" };
}

export function previousEpisode(w: WorkDetail, episodeId: string): Episode | null {
  const line = lineOf(w, episodeId);
  return line.slice(0, Math.max(0, line.findIndex((e) => e.id === episodeId))).findLast(hasMedia) ?? null;
}

// ───────────── 目录 ─────────────

export type ContentsRow = { number: number; episode: Episode; chapter?: undefined } | { number: number; episode: Episode | null; chapter: number };

/**
 * 作品页、播放页的目录。电子书正在转 / 转好了：每章一行，没声音的也列出来；转好后用户又加了自己的录音，两边都留着，录音在前。
 * 只有电子书：每章一行。其他（自己的录音、课程）：每集一行
 */
export function contentsRows(w: WorkDetail): ContentsRow[] {
  const all = items(w);
  const chapters = chaptersOf(w);
  if (!chapters.length || (all.length > 0 && !isGenerated(w))) {
    // 中间夹着容器时 index 会跳号，改成按顺序数
    const own = all.length === w.episodes.length;
    return all.map((episode, i) => ({ number: own ? episode.index : i + 1, episode }));
  }
  const byChapter = chapters.map((_, i) => episodeOfChapter(w, i));
  const used = new Set(byChapter.map((e) => e?.id));
  return [
    ...all.filter((e) => !used.has(e.id)).map((episode, i) => ({ number: i + 1, episode })),
    ...byChapter.map((episode, chapter) => ({ number: chapter + 1, episode, chapter })),
  ];
}

// ───────────── 书里的位置 → 章 ─────────────

/**
 * 可能是哪几章：从这个文件开始的，加上前一章——第一条不从文件开头开始时，前半截是它的结尾。
 * 没有章从这个文件开始：是阅读顺序里前面最近的那一章（一章跨几个文件）
 */
export function candidates(w: WorkDetail, href: string, order: readonly string[] = []): number[] {
  const chapters = chaptersOf(w);
  const key = hrefKey(href);
  const here = chapters.flatMap((c, i) => (hrefKey(c.href) === key ? [i] : []));
  const first = here[0];
  if (first != null) return first > 0 && chapters[first]!.anchor ? [first - 1, ...here] : here;
  const places = new Map(order.map((h, i) => [hrefKey(h), i]));
  const at = places.get(key);
  if (at == null) return [];
  const before = chapters.findLastIndex((c) => (places.get(hrefKey(c.href)) ?? Infinity) < at);
  return before < 0 ? [] : [before];
}

/**
 * 这个位置在第几章。对不上返回 null，不按百分比猜。
 * order：书的阅读顺序（各文件的 href），一章跨几个文件时靠它归到前面最近的章；
 * contains：分不清是哪一章时，问这一章里有没有这个位置（逐句时间里找）。书已经打开时用 chapterStarts，更准
 */
export function chapterAt(w: WorkDetail, location: BookLocation, order: readonly string[] = [], contains: (chapter: number) => boolean = () => false): number | null {
  const chapters = chaptersOf(w);
  const list = candidates(w, location.href, order);
  if (!list.length) {
    const i = chapters.findIndex((_, c) => contains(c));
    return i < 0 ? null : i;
  }
  if (list.length === 1) return list[0]!;
  const hit = list.find(contains);
  if (hit != null) return hit;
  // 正好是分界那句
  const text = squash(location.text?.highlight ?? "");
  const boundary = list.find((i) => {
    const a = hrefKey(chapters[i]!.href) === hrefKey(location.href) ? squash(chapters[i]!.anchor?.highlight ?? "") : "";
    return a !== "" && text.startsWith(a);
  });
  if (boundary != null) return boundary;
  // 章名前面可能带着卷名：「卷一 · 第一章」
  const title = location.title;
  if (!title) return null;
  const titled = list.filter((i) => chapters[i]!.title === title || chapters[i]!.title.endsWith(` · ${title}`));
  return titled.length === 1 ? titled[0]! : null;
}

/** 一条阅读记录在第几章：存的时候书开着，知道是第几章；分章变了（重新扫描、换了文件）再按位置认 */
export function chapterOfReading(w: WorkDetail, reading: { chapter?: number; location: BookLocation }): number | null {
  const c = reading.chapter;
  return c != null && chaptersOf(w)[c]?.title === reading.location.title ? c : chapterAt(w, reading.location);
}

/**
 * 打开着的这个文件里，每一章从第几句开始（sentences 是这个文件的全部句子）。第一条不在 0 时，前面是上一章的结尾；
 * 没有章从这里开始：整个文件属于前面最近的章。有一条分界在文字里找不到就不猜，返回 null
 */
export function chapterStarts(w: WorkDetail, href: string, order: readonly string[], sentences: readonly { text: string; before?: string }[]): { chapter: number; from: number }[] | null {
  const chapters = chaptersOf(w);
  const key = hrefKey(href);
  const out: { chapter: number; from: number }[] = [];
  const texts = sentences.map((s) => squash(s.text));
  let last = 0;
  for (const chapter of candidates(w, href, order)) {
    const c = chapters[chapter]!;
    if (hrefKey(c.href) !== key || !c.anchor) {
      out.push({ chapter, from: 0 });
      continue;
    }
    const wanted = squash(c.anchor.highlight);
    const before = squash(c.anchor.before ?? "");
    // 重复的话取前文一样的；都排在上一条后面
    let from = texts.findIndex((t, i) => i >= last && t === wanted && squash(sentences[i]!.before ?? "") === before);
    if (from < 0) {
      const i = matchSentence(c.anchor, sentences.slice(last));
      if (i == null) return null;
      from = last + i;
    }
    // 标题在文件里出现过两次时，分界用的是正文里的一句：标题就在前面几句，一起算进来
    const title = squash(c.title);
    for (let i = from - 1; i >= Math.max(last, from - 6); i--) {
      if (texts[i] && title.endsWith(texts[i]!)) {
        from = i;
        break;
      }
    }
    out.push({ chapter, from });
    last = from;
  }
  return out;
}

export const chapterStart = (c: BookChapter): BookLocation => ({ href: c.href, text: c.anchor ?? undefined, title: c.title });
