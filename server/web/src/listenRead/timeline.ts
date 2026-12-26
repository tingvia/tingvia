/** 一章音频的逐句时间（/assets/{音频 id}/timeline）：这一秒读到哪句、这句在第几秒。和 App 的 ChapterTimeline.swift 一致 */
import { hrefKey, matchSentence, type BookLocation } from "./location";

export type TimedSentence = { start: number; end: number; text: string; href: string; before?: string; after?: string };
/** 按开始时间排好，至少有一句 */
export type Timeline = TimedSentence[];

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** 解析服务端的 JSON。个别坏句子跳过；不认识的格式、一句能用的都没有，当作没有逐句时间（null） */
export function parseTimeline(json: unknown): Timeline | null {
  const file = json as { format?: unknown; segments?: unknown } | null;
  if (!file || (file.format != null && file.format !== "epub") || !Array.isArray(file.segments)) return null;
  const out: Timeline = [];
  for (const s of file.segments as { start?: unknown; end?: unknown; text?: unknown; locator?: { href?: unknown; text?: { before?: unknown; after?: unknown } } }[]) {
    const text = str(s?.text);
    const href = str(s?.locator?.href);
    if (typeof s?.start !== "number" || typeof s.end !== "number" || !text || !href || s.start < 0 || s.end < s.start) continue;
    out.push({ start: s.start, end: s.end, text, href, before: str(s.locator?.text?.before), after: str(s.locator?.text?.after) });
  }
  return out.length ? out.sort((a, b) => a.start - b.start) : null;
}

/** 这一秒在读第几句；句间停顿算前一句，开头之前算第一句 */
export function sentenceAt(timeline: Timeline, time: number): number {
  let lo = 0;
  let hi = timeline.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid]!.start <= time + 0.02) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

/** 句子之间空得比这短（秒），就当还在念上一句：免得一停顿高亮就闪 */
export const PAUSE = 1.5;

/** 这一秒正在念第几句。自己的录音有片头、广告、没对上的地方：落在这种空档里是 -1，不高亮、不翻页 */
export function speakingAt(timeline: Timeline, time: number): number {
  const i = sentenceAt(timeline, time);
  const s = timeline[i]!;
  if (time + 0.02 < s.start) return s.start < PAUSE ? i : -1;
  if (time <= s.end) return i;
  const gap = (timeline[i + 1]?.start ?? Infinity) - s.end;
  return gap < PAUSE || (gap === Infinity && time < s.end + PAUSE) ? i : -1;
}

/** 离这一秒最近的一句；隔得比 within 秒远返回 null */
export function nearestAt(timeline: Timeline, time: number, within = Infinity): number | null {
  const i = sentenceAt(timeline, time);
  const away = (n: number) => (timeline[n] ? Math.max(timeline[n]!.start - time, time - timeline[n]!.end, 0) : Infinity);
  const n = away(i + 1) < away(i) ? i + 1 : i;
  return away(n) <= within ? n : null;
}

export const locationOf = (s: TimedSentence): BookLocation => ({ href: s.href, text: { highlight: s.text, before: s.before, after: s.after } });

/** 书里的位置是这一章的第几句；这一章里没有这个文件、对不上文字时返回 null */
export function indexOfLocation(timeline: Timeline, location: BookLocation): number | null {
  if (!location.text) return null;
  const key = hrefKey(location.href);
  const here = timeline.flatMap((s, i) => (hrefKey(s.href) === key ? [i] : []));
  const hit = matchSentence(location.text, here.map((i) => timeline[i]!));
  return hit == null ? null : here[hit]!;
}
