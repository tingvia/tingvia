/**
 * 逐句时间里的句子 ↔ 页面上的句子。都去掉空白，按字的位置往下配，不要求两边切成一样的句子：
 * 分句规则升级以前转好的声音、对好的录音，切法和现在的页面不同。同样的话（「他点点头。」）出现几次也不会串
 */
import { hrefKey, squash } from "./location";
import type { Timeline } from "./timeline";

type Sentence = { text: string; before?: string };
/** 录音里的一句在页面上：从第 first 句的第 from 个字，到第 last 句的第 to 个字之前（不数空白） */
export type Spoken = { first: number; from: number; last: number; to: number };
/** 前文对不上时最多往后找这么多句：缺了一句不能一下子跳到几页以后同样的话 */
const NEAR = 40;

/**
 * 一段录音里可能有好几章，先后也可以和书不同：一章一章地配。chapterOf 是这一秒在念第几章，startOf 是这一章在页面上从第几句开始。
 * 不在这一页、对不上的是 null
 */
export function alignRecording(timeline: Timeline, href: string, page: readonly Sentence[], chapterOf: (time: number) => number | null, startOf: (chapter: number) => number): (Spoken | null)[] {
  const key = hrefKey(href);
  const text = new PageText(page);
  const out: (Spoken | null)[] = [];
  // 一章被片头、广告隔成几段：后一段接着前一段往下配
  const next = new Map<number, number>();
  for (let a = 0; a < timeline.length; ) {
    const chapter = chapterOf(timeline[a]!.start);
    let at = chapter == null ? 0 : (next.get(chapter) ?? text.starts[startOf(chapter)] ?? 0);
    for (; a < timeline.length && chapterOf(timeline[a]!.start) === chapter; a++) {
      const s = timeline[a]!;
      const words = squash(s.text);
      const hit = words && hrefKey(s.href) === key ? text.find(words, squash(s.before ?? ""), at) : null;
      if (hit != null) at = hit + words.length;
      out.push(hit == null ? null : text.range(hit, at));
    }
    if (chapter != null) next.set(chapter, at);
  }
  return out;
}

/** 一页的文字连成一串（去掉空白），和每句从第几个字开始 */
class PageText {
  readonly starts: number[] = [];
  private readonly all: string;

  constructor(private readonly page: readonly Sentence[]) {
    let all = "";
    for (const s of page) {
      this.starts.push(all.length);
      all += squash(s.text);
    }
    this.all = all;
  }

  /** 从第 at 个字往后找这些字：先要前文也一样的；没有就要近处正好是整句的 */
  find(words: string, before: string, at: number): number | null {
    const limit = this.sentenceAt(at - 1) + NEAR;
    let near: number | null = null;
    for (let p = this.all.indexOf(words, at); p >= 0; p = this.all.indexOf(words, p + 1)) {
      const i = this.sentenceAt(p);
      const own = squash(this.page[i]!.before ?? "") + this.all.slice(this.starts[i], p);
      if (before ? own.endsWith(before) : !own) return p;
      const end = p + words.length;
      if (i <= limit && p === this.starts[i] && (end === this.all.length || this.starts[this.sentenceAt(end)] === end)) near ??= p;
    }
    return near;
  }

  range(from: number, to: number): Spoken {
    const first = this.sentenceAt(from);
    const last = this.sentenceAt(to - 1);
    return { first, from: from - this.starts[first]!, last, to: to - this.starts[last]! };
  }

  /** 第 p 个字在第几句；p 是 -1 时也是 -1 */
  private sentenceAt(p: number): number {
    let lo = 0;
    let hi = this.starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.starts[mid]! <= p) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }
}
