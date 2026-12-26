/** 逐句时间里的句子 ↔ 页面上的句子。两边是同一套分句，按顺序往下配；同样的话（「他点点头。」）出现几次也不会串 */
import { hrefKey, squash } from "./location";
import type { Timeline } from "./timeline";

type Sentence = { text: string; before?: string };
/** 前文对不上时最多往后找这么多句：缺了一句不能一下子跳到几页以后同样的话 */
const NEAR = 40;

/**
 * 一段录音里可能有好几章，先后也可以和书不同：一章一章地配。chapterOf 是这一秒在念第几章，startOf 是这一章在页面上从第几句开始
 */
export function alignRecording(timeline: Timeline, href: string, page: readonly Sentence[], chapterOf: (time: number) => number | null, startOf: (chapter: number) => number): number[] {
  const out: number[] = [];
  // 一章被片头、广告隔成几段：后一段接着前一段往下配
  const next = new Map<number, number>();
  for (let a = 0; a < timeline.length; ) {
    const chapter = chapterOf(timeline[a]!.start);
    let b = a + 1;
    while (b < timeline.length && chapterOf(timeline[b]!.start) === chapter) b++;
    const part = alignSentences(timeline.slice(a, b), href, page, chapter == null ? 0 : (next.get(chapter) ?? startOf(chapter)));
    const last = part.findLast((i) => i >= 0);
    if (chapter != null && last != null) next.set(chapter, last + 1);
    out.push(...part);
    a = b;
  }
  return out;
}

/** 录音里的这句话从页面上第 i 句开始，到第几句为止；和页面上的字对不上返回 null */
export function lastCovered(text: string, page: readonly Sentence[], i: number): number | null {
  let rest = squash(text);
  for (let k = i; k < page.length; k++) {
    const t = squash(page[k]!.text);
    if (!t || !rest.startsWith(t)) return null;
    rest = rest.slice(t.length);
    if (!rest) return k;
  }
  return null;
}

/** 返回每句时间对应页面上第几句；不在这一页、对不上是 -1。from：这一章在页面上从第几句开始 */
export function alignSentences(timeline: Timeline, href: string, page: readonly Sentence[], from = 0): number[] {
  const key = hrefKey(href);
  const places = new Map<string, number[]>();
  page.forEach((s, i) => {
    const k = squash(s.text);
    const list = places.get(k);
    if (list) list.push(i);
    else places.set(k, [i]);
  });
  let last = from - 1;
  return timeline.map((s) => {
    if (hrefKey(s.href) !== key) return -1;
    let found = places.get(squash(s.text));
    // 分句规则升级以前转好的：那时的一句，现在是连着的几句
    if (!found) found = page.flatMap((_, i) => (i > last && lastCovered(s.text, page, i) != null ? [i] : []));
    const later = found.filter((i) => i > last);
    const hit = later.find((i) => squash(page[i]!.before ?? "") === squash(s.before ?? "")) ?? later.find((i) => i <= last + NEAR);
    if (hit == null) return -1;
    last = lastCovered(s.text, page, hit) ?? hit;
    return hit;
  });
}
