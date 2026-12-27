// 分句、分词、字数估时长。分句规则和 App 的 SpeechText.sentences 一致（句末标点、英文句点和缩写的判断、超长句怎么切）；
// 两边都跑 spec/sentences/cases.json，改规则先改那里。
// 偏移都是 UTF-16（JS 字符串的下标），和时间轴、App 的 NSString 偏移一致。

const TERMINATORS = new Set(["。", "！", "？", "!", "?", "；", ";", "…", "｡"]);
const CLOSERS = new Set(["」", "』", "”", "’", '"', "'", ")", "）", "】", "》", "〉", "]"]);
/** 太长的句子先在冒号、破折号后面切，再是逗号、顿号 */
const STRONG_BREAKS = new Set(["：", ":", "—", "–"]);
const COMMAS = new Set(["，", "、", ","]);
/** 后面是大写字母时，句点是缩写的：Mr. Smith */
const TITLES = new Set("mr mrs ms dr prof st rev capt col gen lt sgt maj messrs mme mlle".split(" "));
/** 后面是数字时，句点是缩写的：No. 5 */
const NUMBERED = new Set("no nos vol fig pp".split(" "));

export type SentenceSpan = { text: string; start: number; end: number };

const isWhitespace = (c: string) => /\s/u.test(c);
const isLetterOrNumber = (c: string) => /[\p{L}\p{N}]/u.test(c);
const isCJK = (c: string) => /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u.test(c);
const isLatinLike = (c: string | undefined) => c != null && isLetterOrNumber(c) && !isCJK(c);
/** 有的老书用全角「．」当句号；夹在字母、数字中间的（１．５、Ａ．Ｂ）不是。汉字、假名、谚文不算字母 */
const isFullWidthStop = (chars: string[], i: number) => chars[i] === "．" && !(isLatinLike(chars[i - 1]) && isLatinLike(chars[i + 1]));
const isLowercase = (c: string) => /\p{Ll}/u.test(c);
const isUppercase = (c: string) => /\p{Lu}/u.test(c);

/**
 * 一段文字分成句子，返回每句的文字和 UTF-16 区间（已去掉首尾空白，不含没有字母数字的「句子」）。
 * maxLength：一句最长多少个汉字；西文字母、标点每个算 0.4 个，念起来差不多久
 */
export function sentences(text: string, maxLength = 120): SentenceSpan[] {
  const chars = Array.from(text);
  const offsets: number[] = [];
  let o = 0;
  for (const c of chars) {
    offsets.push(o);
    o += c.length;
  }
  offsets.push(o);

  const result: SentenceSpan[] = [];
  let start = 0;
  const emit = (end: number) => {
    for (const [lo, hi] of splitLong(chars, start, end, maxLength)) {
      let a = lo;
      let b = hi;
      while (a < b && isWhitespace(chars[a]!)) a++;
      while (b > a && isWhitespace(chars[b - 1]!)) b--;
      if (a >= b || !chars.slice(a, b).some(isLetterOrNumber)) continue;
      result.push({ text: chars.slice(a, b).join(""), start: offsets[a]!, end: offsets[b]! });
    }
    start = end;
  };
  let i = 0;
  while (i < chars.length) {
    const c = chars[i]!;
    if (c === "\n" || c === "\r") {
      emit(i + 1);
    } else if (TERMINATORS.has(c) || isFullWidthStop(chars, i) || (c === "." && isSentencePeriod(chars, i))) {
      let j = i + 1;
      while (j < chars.length && (TERMINATORS.has(chars[j]!) || chars[j] === "." || chars[j] === "．" || CLOSERS.has(chars[j]!))) j++;
      emit(j);
      i = j;
      continue;
    }
    i++;
  }
  emit(chars.length);
  return result;
}

function isSentencePeriod(chars: string[], i: number): boolean {
  let j = i + 1;
  while (j < chars.length && CLOSERS.has(chars[j]!)) j++;
  if (j >= chars.length) return true;
  if (!isWhitespace(chars[j]!)) return false;
  const closed = j > i + 1;
  while (j < chars.length && isWhitespace(chars[j]!)) j++;
  return j >= chars.length || !(isLowercase(chars[j]!) || (!closed && isAbbreviation(chars, i, chars[j]!)));
}

/** 句点前面是缩写，话还没说完：Mr. Smith、J. Smith、No. 5。next 是后面第一个字 */
function isAbbreviation(chars: string[], i: number, next: string): boolean {
  let a = i;
  while (a > 0 && i - a < 7 && isLetterOrNumber(chars[a - 1]!)) a--;
  const word = chars.slice(a, i).join("");
  if (i - a === 1 && isUppercase(word) && word !== "I") return true;
  return (isUppercase(next) && TITLES.has(word.toLowerCase())) || (/\p{Nd}/u.test(next) && NUMBERED.has(word.toLowerCase()));
}

/** 汉字、假名、谚文、全角标点 */
const isWide = (c: string) => c.codePointAt(0)! >= 0x2e80;

/**
 * 太长的一句切成长短差不多的几段：尽量切在标点后面，没有才切在空格上，都没有就到上限硬切。
 * 长短按五分之一个汉字数（宽的 5、窄的 2），和 App 算出来的一模一样
 */
function splitLong(chars: string[], lo: number, hi: number, maxLength: number): [number, number][] {
  const max = maxLength * 5;
  // 每个字前面有多长、有几个 UTF-16 单元
  const size = [0];
  const units = [0];
  for (let i = lo; i < hi; i++) {
    size.push(size.at(-1)! + (isWide(chars[i]!) ? 5 : 2));
    units.push(units.at(-1)! + chars[i]!.length);
  }
  const end = hi - lo;
  if (size[end]! <= max) return [[lo, hi]];
  const at = (i: number) => chars[lo + i]!;
  /** 切在第 i 个字前面有多不好；不能切是 Infinity */
  const cost = (i: number, a: number) => {
    const next = at(i);
    const spaced = isWhitespace(at(i - 1));
    // 收尾的引号跟着前面；空格后面的引号是下一段开头的
    if (isWhitespace(next) || STRONG_BREAKS.has(next) || COMMAS.has(next) || TERMINATORS.has(next) || (!spaced && CLOSERS.has(next))) return Infinity;
    let k = i - 1;
    while (k > a && (isWhitespace(at(k)) || CLOSERS.has(at(k)))) k--;
    const mark = at(k);
    const dash = mark === "—" || mark === "–";
    // 1,000、3:20、1914–1918 里的不算
    const free = spaced || (dash ? !/\p{Nd}/u.test(next) : isWide(mark) || isWide(next));
    if (free && STRONG_BREAKS.has(mark)) return 0;
    if (free && COMMAS.has(mark)) return 0.15;
    // 句子中间的句点都是缩写的，不从它后面切
    return spaced && mark !== "." ? 1.5 : Infinity;
  };
  const parts: [number, number][] = [];
  const least = Math.min(45, Math.floor(maxLength / 3));
  let a = 0;
  while (size[end]! - size[a]! > max) {
    const left = size[end]! - size[a]!;
    const target = left / Math.ceil(left / max);
    const tail = Math.min(least, Math.floor((units[end]! - units[a]!) / 4));
    let cut = -1;
    let best = Infinity;
    let i = a + 1;
    for (; size[i]! - size[a]! <= max; i++) {
      if (units[i]! - units[a]! < least || units[end]! - units[i]! < tail) continue;
      const score = cost(i, a) + Math.abs(size[i]! - size[a]! - target) / target;
      if (score < best) [best, cut] = [score, i];
    }
    if (cut < 0) cut = Math.max(i - 1, a + 1);
    parts.push([lo + a, lo + cut]);
    a = cut;
  }
  parts.push([lo + a, hi]);
  return parts;
}

const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]|[\u{20000}-\u{2fa1f}]/u;
const CJK_G = /[⺀-鿿豈-﫿\u{20000}-\u{2fa1f}]/gu;

/** 粗略判断文字的语言：汉字占字母的三成以上算中文 */
export function guessLanguage(sample: string): "zh" | "en" {
  const han = sample.match(CJK_G)?.length ?? 0;
  const letters = sample.match(/\p{L}/gu)?.length ?? 0;
  return letters > 0 && han / letters > 0.3 ? "zh" : "en";
}

/** 「字数」：中日韩文字一个算一个，其他按字符算（进度、估算都用它） */
export function charCount(text: string): number {
  return text.replace(/\s+/g, "").length;
}

/** 按字数估时长（秒）：中文约 250 字 / 分钟，英文约 900 字符 / 分钟 */
export function estimateSeconds(text: string): number {
  const han = text.match(CJK_G)?.length ?? 0;
  const other = charCount(text) - han;
  return (han / 250 + other / 900) * 60;
}

export type WordSpan = { text: string; offset: number; length: number; weight: number };

/**
 * 句子分成词（Intl.Segmenter，中文按词典分词），每个词带估时长用的权重：
 * 中日韩文字每个 1，其他字符每个 0.3；词之间的标点算停顿，权重加到前一个词后面（返回的 pauseAfter）。
 */
export function words(text: string, language: string): { words: WordSpan[]; pauses: number[] } {
  const seg = new Intl.Segmenter(language === "zh" ? "zh" : "en", { granularity: "word" });
  const out: WordSpan[] = [];
  const pauses: number[] = [];
  for (const s of seg.segment(text)) {
    if (s.isWordLike) {
      let weight = 0;
      for (const c of s.segment) weight += CJK.test(c) ? 1 : 0.3;
      out.push({ text: s.segment, offset: s.index, length: s.segment.length, weight });
      pauses.push(0);
    } else if (out.length > 0) {
      const p = /[，、；：,;:]/.test(s.segment) ? 0.6 : /[。．｡！？.!?…]/.test(s.segment) ? 0.9 : 0;
      pauses[pauses.length - 1]! += p;
    }
  }
  return { words: out, pauses };
}

/** 没有词时间时按权重把一句的时长分给每个词：[开始, 结束, 句内偏移, 长度]，时间相对句子开头 */
export function estimateWords(text: string, language: string, duration: number): [number, number, number, number][] {
  const { words: ws, pauses } = words(text, language);
  if (ws.length === 0) return [];
  // 最后一个词后面的停顿不占时间（句末标点后音频就结束了）
  pauses[pauses.length - 1] = 0;
  const total = ws.reduce((s, w, i) => s + w.weight + pauses[i]!, 0);
  if (total <= 0) return [];
  const out: [number, number, number, number][] = [];
  let t = 0;
  ws.forEach((w, i) => {
    const d = (w.weight / total) * duration;
    out.push([round(t), round(t + d), w.offset, w.length]);
    t += d + (pauses[i]! / total) * duration;
  });
  return out;
}

export const round = (n: number) => Math.round(n * 1000) / 1000;
