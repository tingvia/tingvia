/**
 * 电子书里的一个位置：哪个文件、哪句话。听读换算只用这些（文件 + 文字 + 前后文），不用百分比。
 * 规则和 App 的 BookLocation.swift 一致
 */
import type { TextAnchor } from "../types";

export type BookLocation = {
  href: string;
  text?: TextAnchor;
  /** 所在章的标题：几章在同一个文件里、又没有逐句时间时，用它认是哪一章 */
  title?: string;
};

/** 同一个文件的不同写法（带开头的 /、百分号编码、锚点）统一后再比 */
export function hrefKey(href: string): string {
  const path = href.split("#")[0]!;
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {}
  return decoded.replace(/^\//, "");
}

/** 去掉空白再比：换行、缩进、全角空格在两边常常不一样 */
export const squash = (s: string) => s.replace(/\s+/g, "");

/** 从末尾往前有几个字一样 */
function commonTail(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

/**
 * 在一串句子里找 anchor 是哪一句：同一句 → 整段的第一句 → 选中的字在哪句里 →
 * 跨着几句的，取它开头在的那句（分句规则升级以前存的位置、对好的录音，切在别的地方）→ 段落里包含的第一句。
 * 有几处一样的，前文对得上最长的优先，还分不出就取第一处。找不到返回 null，不猜
 */
export function matchSentence(anchor: TextAnchor, sentences: readonly { text: string; before?: string }[]): number | null {
  const wanted = squash(anchor.highlight);
  if (!wanted) return null;
  const texts = sentences.map((s) => squash(s.text));
  const find = (ok: (t: string) => boolean) => texts.flatMap((t, i) => (ok(t) ? [i] : []));
  let hits = find((t) => t === wanted);
  if (!hits.length) {
    hits = find((t) => t !== "" && wanted.startsWith(t));
    // 旧切法的「Mr.」到处都是：要后面也接着对得上的
    const whole = hits.length > 1 ? hits.filter((i) => continues(wanted, texts, i)) : [];
    if (whole.length) hits = whole;
  }
  if (!hits.length) hits = find((t) => t.includes(wanted));
  const previous = squash(anchor.before ?? "");
  const across = hits.length ? null : acrossSentences(wanted, previous, texts);
  if (across && across.shared >= 6) return across.sentence;
  // 屏幕上第一段从半句开始：里面第一个完整的句子（太短的「好。」到处都是，不算）
  if (!hits.length) hits = find((t) => t.length >= 6 && wanted.includes(t));
  if (!hits.length) return across?.sentence ?? null;
  if (hits.length < 2 || !previous) return hits[0] ?? null;
  // 要找的是句子中间的几个字：前文要加上句子里它前面的那些
  const scores = hits.map((i) => {
    const own = squash(sentences[i]!.before ?? "");
    let best = 0;
    for (let p = texts[i]!.indexOf(wanted); p >= 0; p = texts[i]!.indexOf(wanted, p + 1)) best = Math.max(best, commonTail(own + texts[i]!.slice(0, p), previous));
    return best || commonTail(own, previous);
  });
  return hits[scores.indexOf(Math.max(...scores))]!;
}

/** 从第 i 句开始连着的几句就是这些字 */
function continues(wanted: string, texts: string[], i: number): boolean {
  let at = 0;
  for (; at < wanted.length && i < texts.length; i++) {
    const t = texts[i]!.slice(0, wanted.length - at);
    if (!wanted.startsWith(t, at)) return false;
    at += t.length;
  }
  return at === wanted.length;
}

/** 开头在哪一句，那句里有它的几个字 */
function acrossSentences(wanted: string, previous: string, texts: string[]): { sentence: number; shared: number } | null {
  const all = texts.join("");
  let best = -1;
  let at = -1;
  for (let p = all.indexOf(wanted); p >= 0; p = all.indexOf(wanted, p + 1)) {
    const n = commonTail(all.slice(Math.max(0, p - previous.length), p), previous);
    if (n > best) [best, at] = [n, p];
  }
  if (at < 0) return null;
  let sentence = 0;
  let end = texts[0]!.length;
  while (end <= at) end += texts[++sentence]!.length;
  return { sentence, shared: end - at };
}
