import { yieldToEventLoop } from "../library/util";
import { BYTES, SOUNDS } from "./tables";

// 「文字跟着录音走」的核心：听写出来的带时间的字，和电子书的句子对上。
// 1. 两边都变成一串符号：中文一个字一个读音（同音错字也算对），英文一个字母一个（听写常把词连在一起）
// 2. 找两边都少见的连续片段当种子，串成一条条同向的链；链之间可以乱序，所以跳章、乱序、片头广告都不怕
// 3. 链内的空隙和两头用动态规划补齐，算出每句对上了几成、从哪到哪
// 4. 没把握的句子不要：宁可留空，不能高亮错
//
// 全书一百多万个字母、一段十小时的录音都要能跑：符号都存成整数数组，长的循环隔一会儿让出一次事件循环。

export type Lang = "zh" | "en";
/** [字, 秒] */
export type Token = [string, number];
/** 有把握的一句：第几句、从几秒到几秒 */
export type Match = { sentence: number; start: number; end: number };
export type MatchResult = {
  matches: Match[];
  /** 听到的字里有几成落在有把握的句子里（0–1） */
  coverage: number;
  /** 听到了多少个字（英文是字母） */
  heard: number;
};

type Params = {
  /** 种子长度；一边最多出现几次 */
  k: number;
  maxGap: number;
  minScore: number;
  /** 链的两头往外补多远 */
  extend: number;
  /** 一个「字」约几个符号 */
  unit: number;
  /** 每个符号最长念多久 */
  maxSecondsPerSymbol: number;
  /** 模型给的时间比真正发声晚多少秒（负数是偏早），试验里量出来的 */
  bias: number;
};
const PARAMS: Record<Lang, Params> = {
  zh: { k: 5, maxGap: 400, minScore: 8, extend: 40, unit: 1, maxSecondsPerSymbol: 1, bias: -0.1 },
  en: { k: 12, maxGap: 1200, minScore: 30, extend: 150, unit: 4, maxSecondsPerSymbol: 0.35, bias: 0.13 },
};
const MAX_OCCURRENCES = 4;
/** 超过这么久没有声音算停顿（秒） */
const PAUSE = 0.35;

// ───────────── 文字变符号 ─────────────

let sounds: Map<string, number> | null = null;
const symbolIds = new Map<string, number>();
/** 单个 ASCII 字母的符号（中文里夹的英文） */
const latin = new Set<number>();

function symbol(s: string): number {
  let id = symbolIds.get(s);
  if (id === undefined) {
    id = symbolIds.size + 1;
    symbolIds.set(s, id);
    if (/^[\x00-\x7f]$/.test(s)) latin.add(id);
  }
  return id;
}

function soundTable(): Map<string, number> {
  if (sounds) return sounds;
  sounds = new Map();
  for (const line of SOUNDS.split("\n")) {
    const at = line.indexOf(" ");
    const id = symbol(line.slice(0, at));
    for (let i = at + 1; i < line.length; i++) sounds.set(line[i]!, id);
  }
  return sounds;
}

const DIGITS = "零一二三四五六七八九";

function* zhSymbols(text: string): Generator<[number, number]> {
  const table = soundTable();
  let i = 0;
  for (const c of text) {
    const id = table.get(c);
    if (id !== undefined) yield [id, i];
    else if (c >= "0" && c <= "9") yield [table.get(DIGITS[Number(c)]!)!, i];
    else if (/[\p{L}\p{Nd}]/u.test(c)) yield [symbol(c.toLowerCase()), i];
    i += c.length;
  }
}

function* enSymbols(text: string): Generator<[number, number]> {
  for (const m of text.matchAll(/[A-Za-zÀ-ɏ]|\d+/g)) {
    const w = m[0];
    const letters = w[0]! >= "0" && w[0]! <= "9" ? numberWords(w) : w.normalize("NFD").toLowerCase().replace(/[^a-z]/g, "");
    for (const c of letters) yield [symbol(c), m.index];
  }
}

const symbolsOf = (text: string, lang: Lang) => (lang === "zh" ? zhSymbols(text) : enSymbols(text));

const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "  twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES = ["", "thousand", "million", "billion", "trillion"];

/** 数字怎么念（不带空格）：1895 → onethousandeighthundredandninetyfive；太长的一位一位念 */
export function numberWords(digits: string): string {
  const n = digits.replace(/^0+(?=\d)/, "");
  if (n.length > 15) return [...digits].map((d) => ONES[Number(d)]).join("");
  if (n === "0") return ONES[0]!;
  const below1000 = (x: number) => {
    const rest = x % 100;
    const tail = rest < 20 ? (rest ? ONES[rest]! : "") : TENS[Math.floor(rest / 10)]! + (rest % 10 ? ONES[rest % 10]! : "");
    return x < 100 ? tail : `${ONES[Math.floor(x / 100)]}hundred${rest ? `and${tail}` : ""}`;
  };
  const groups: number[] = [];
  for (let end = n.length; end > 0; end -= 3) groups.push(Number(n.slice(Math.max(0, end - 3), end)));
  return groups
    .map((g, i) => (g === 0 ? "" : `${i === 0 && g < 100 && groups.length > 1 ? "and" : ""}${below1000(g)}${SCALES[i]}`))
    .reverse()
    .join("");
}

let bytes: Map<string, number> | null = null;

/** 中文听写模型给的是按字节编码的词元，还原成字；一个字的时间是它第一个字节的时间 */
export function decodeByteTokens(tokens: Token[]): Token[] {
  bytes ??= new Map([...BYTES].map((c, i) => [c, i]));
  const utf8 = new TextDecoder();
  const out: Token[] = [];
  let pending: number[] = [];
  let need = 0;
  let at = 0;
  for (const [text, time] of tokens) {
    if (isMark(text)) continue;
    for (const c of text) {
      if (c === "▁") continue;
      const b = bytes.get(c) ?? 63;
      const follows = (b & 0xc0) === 0x80;
      // 不完整的字丢掉，从下一个字的开头接着来
      if (!follows || pending.length === 0) {
        pending = [];
        if (follows) continue;
        need = b < 0x80 ? 1 : b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4;
        at = time;
      }
      pending.push(b);
      if (pending.length < need) continue;
      out.push([utf8.decode(new Uint8Array(pending)), at]);
      pending = [];
    }
  }
  return out;
}

/** 模型的标记（<unk> 之类），不是字 */
const isMark = (t: string) => t.length > 1 && t.startsWith("<");

// ───────────── 一本书的索引 ─────────────

class Grams {
  private readonly heads: Int32Array;
  private readonly next: Int32Array;
  private readonly mask: number;

  constructor(
    readonly symbols: Int32Array,
    readonly k: number,
  ) {
    const size = 1 << Math.max(8, Math.ceil(Math.log2(symbols.length + 1)));
    this.mask = size - 1;
    this.heads = new Int32Array(size).fill(-1);
    this.next = new Int32Array(symbols.length);
    // 倒着插：每个桶里位置从小到大
    for (let i = symbols.length - k; i >= 0; i--) {
      const h = this.hash(symbols, i);
      this.next[i] = this.heads[h]!;
      this.heads[h] = i;
    }
  }

  private hash(s: Int32Array, at: number): number {
    let h = 0;
    for (let d = 0; d < this.k; d++) h = Math.imul(h, 16777619) ^ s[at + d]!;
    h ^= h >>> 15;
    return Math.imul(h, 0x9e3779b1) >>> 7 & this.mask;
  }

  /** s 从 at 开始的 k 个符号在这里出现的位置；超过 MAX_OCCURRENCES 处返回 null */
  find(s: Int32Array, at: number): number[] | null {
    const out: number[] = [];
    next: for (let i = this.heads[this.hash(s, at)]!; i >= 0; i = this.next[i]!) {
      for (let d = 0; d < this.k; d++) if (this.symbols[i + d] !== s[at + d]) continue next;
      if (out.length === MAX_OCCURRENCES) return null;
      out.push(i);
    }
    return out;
  }
}

/** 整本书的句子（按书里的顺序）。对每个录音文件都用同一份，不重复建 */
export class BookIndex {
  readonly symbols: Int32Array;
  /** 每个符号是第几句的 */
  readonly owner: Int32Array;
  /** 每句的符号从哪开始；多一项当结尾 */
  readonly starts: Int32Array;
  readonly grams: Grams;

  private constructor(readonly lang: Lang, symbols: number[], starts: number[]) {
    this.symbols = Int32Array.from(symbols);
    this.starts = Int32Array.from(starts);
    this.owner = new Int32Array(symbols.length);
    for (let s = 0; s + 1 < starts.length; s++) this.owner.fill(s, starts[s], starts[s + 1]);
    this.grams = new Grams(this.symbols, PARAMS[lang].k);
  }

  static async build(sentences: string[], lang: Lang): Promise<BookIndex> {
    const symbols: number[] = [];
    const starts = [0];
    const pause = pauser();
    for (const s of sentences) {
      for (const [id] of symbolsOf(s, lang)) symbols.push(id);
      starts.push(symbols.length);
      if (pause.due()) await pause.now();
    }
    return new BookIndex(lang, symbols, starts);
  }
}

/** 每干 10 毫秒让出一次事件循环，不卡住正在播放的人 */
function pauser() {
  let started = performance.now();
  return {
    due: () => performance.now() - started > 10,
    now: async () => {
      await yieldToEventLoop();
      started = performance.now();
    },
  };
}

// ───────────── 对 ─────────────

type Row = {
  sentence: number;
  chain: number;
  /** 这句的符号数、对上的比例 */
  size: number;
  ratio: number;
  /** 句首、句尾各有几个符号没对上 */
  first: number;
  last: number;
  /** 句子中间：录音里多出来的、书里没念的，最长一处有几个符号 */
  extra: number;
  missed: number;
  /** 对上的第一个、最后一个听写符号 */
  from: number;
  to: number;
  /** 补上句首句尾以后的范围 */
  begin: number;
  end: number;
  /** 往前补完还差几个符号 */
  short: number;
  good: boolean;
};

/** 一个录音文件和整本书对。返回按时间排好、互不重叠的句子 */
export async function matchRecording(book: BookIndex, tokens: Token[]): Promise<MatchResult> {
  const { lang } = book;
  const p = PARAMS[lang];
  const pause = pauser();

  let text = "";
  const at: number[] = [];
  for (const [t, time] of tokens) {
    if (isMark(t)) continue;
    const s = lang === "zh" ? t.replaceAll("▁", "") : t.replaceAll("▁", " ");
    text += s;
    for (let i = 0; i < s.length; i++) at.push(time);
  }
  const symbols: number[] = [];
  const times: number[] = [];
  for (const [id, i] of symbolsOf(text, lang)) {
    symbols.push(id);
    times.push(at[i]!);
    if (pause.due()) await pause.now();
  }
  const heard = Int32Array.from(symbols);
  if (heard.length === 0) return { matches: [], coverage: 0, heard: 0 };

  const chains = await linkChains(await findSeeds(book, heard, pause), heard.length, p, pause);
  const rows: Row[] = [];
  for (const [c, chain] of chains.entries()) {
    rows.push(...fillChain(book, heard, chain, c, p));
    if (pause.due()) await pause.now();
  }
  rows.sort((a, b) => a.from - b.from || a.sentence - b.sentence);
  locate(rows, heard, times);
  const sure = confident(rows, times, p);

  // 结束时间：后面紧接着还有字就到那个字，不然给最后一个字留一点时间
  const duration = (i: number) => (i + 1 < times.length && times[i + 1]! - times[i]! <= PAUSE ? times[i + 1]! : times[i]! + PAUSE);
  const matches: Match[] = [];
  let covered = 0;
  let reached = -1;
  for (const r of sure) {
    const m = { sentence: r.sentence, start: round(Math.max(0, times[r.begin]! - p.bias)), end: round(Math.max(0, duration(r.end) - p.bias)) };
    const before = matches.at(-1);
    if (before && before.end > m.start) before.end = m.start;
    if (before && before.end <= before.start) matches.pop();
    if (m.end > m.start) matches.push(m);
    covered += Math.max(0, r.end - Math.max(reached, r.begin - 1));
    reached = Math.max(reached, r.end);
  }
  return { matches, coverage: covered / heard.length, heard: heard.length };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
type Pauser = ReturnType<typeof pauser>;
/** 种子、链都是 [录音里第几个符号, 书里第几个符号]，分开放两个数组省内存 */
type Points = { audio: number[]; book: number[] };

async function findSeeds(book: BookIndex, heard: Int32Array, pause: Pauser): Promise<Points> {
  const { k } = PARAMS[book.lang];
  const own = new Grams(heard, k);
  const out: Points = { audio: [], book: [] };
  for (let j = 0; j + k <= heard.length; j++) {
    const list = book.grams.find(heard, j);
    if (list && list.length > 0 && own.find(heard, j)) for (const i of list) {
      out.audio.push(j);
      out.book.push(i);
    }
    if ((j & 1023) === 0 && pause.due()) await pause.now();
  }
  return out;
}

/** 把种子串成同向的链，分数高的先挑；一段录音只归一条链。返回按录音先后排 */
async function linkChains(seeds: Points, heardLength: number, p: Params, pause: Pauser): Promise<Points[]> {
  const n = seeds.audio.length;
  const J = Int32Array.from(seeds.audio);
  const I = Int32Array.from(seeds.book);
  const best = new Float64Array(n).fill(1);
  const prev = new Int32Array(n).fill(-1);
  const penalty = Float64Array.from({ length: p.maxGap + 1 }, (_, d) => (d === 0 ? 0 : 0.02 * d + 0.5 * Math.log2(1 + d)));
  let lo = 0;
  for (let a = 0; a < n; a++) {
    while (J[lo]! < J[a]! - p.maxGap) lo++;
    for (let b = a - 1; b >= Math.max(lo, a - 399); b--) {
      const dj = J[a]! - J[b]!;
      const di = I[a]! - I[b]!;
      if (dj <= 0 || di <= 0 || di > p.maxGap) continue;
      const score = best[b]! + 1 - penalty[Math.abs(dj - di)]!;
      if (score > best[a]!) {
        best[a] = score;
        prev[a] = b;
      }
    }
    if ((a & 255) === 0 && pause.due()) await pause.now();
  }

  const taken = new Uint8Array(n);
  const used = new Uint8Array(heardLength);
  const chains: Points[] = [];
  const order = Array.from({ length: n }, (_, i) => i).filter((a) => best[a]! >= p.minScore).sort((a, b) => best[b]! - best[a]! || a - b);
  for (const a of order) {
    if (taken[a]) continue;
    const members: number[] = [];
    let x = a;
    while (x !== -1 && !taken[x]) {
      members.push(x);
      x = prev[x]!;
    }
    if (best[a]! - (x === -1 ? 0 : best[x]!) < p.minScore) continue;
    for (const m of members) taken[m] = 1;
    // 和更强的链在录音上重叠的部分去掉
    const kept = members.reverse().filter((m) => !used[J[m]!]);
    // 中间被拿走一大段的断成两条：硬接起来补空隙，格子大到要几百 MB
    for (let from = 0, to = 1; from < kept.length; from = to++) {
      while (to < kept.length && J[kept[to]!]! - J[kept[to - 1]!]! <= p.maxGap && I[kept[to]!]! - I[kept[to - 1]!]! <= p.maxGap) to++;
      const part = kept.slice(from, to);
      if (part.length < p.minScore) continue;
      used.fill(1, J[part[0]!]!, J[part.at(-1)!]! + 1);
      chains.push({ audio: part.map((m) => J[m]!), book: part.map((m) => I[m]!) });
    }
  }
  return chains.sort((a, b) => a.audio[0]! - b.audio[0]!);
}

/** 补空隙的格子最多这么多（24 MB）：链里相邻两点至多隔 maxGap，正常用不到；再大的宁可留空 */
const MAX_CELLS = 6_000_000;
let grid = new Int32Array(0);

/** 两小段之间补齐（Needleman–Wunsch，相等 +2，其余 −1），相等的位置交给 emit，按先后 */
function fillGap(x: Int32Array, y: Int32Array, emit: (i: number, j: number) => void) {
  const n = x.length;
  const m = y.length;
  if (n === 0 || m === 0) return;
  const w = m + 1;
  if ((n + 1) * w > MAX_CELLS) return;
  if (grid.length < (n + 1) * w) grid = new Int32Array((n + 1) * w);
  for (let i = 0; i <= n; i++) grid[i * w] = -i;
  for (let j = 0; j <= m; j++) grid[j] = -j;
  for (let i = 1; i <= n; i++) {
    const row = i * w;
    for (let j = 1; j <= m; j++) grid[row + j] = Math.max(grid[row - w + j - 1]! + (x[i - 1] === y[j - 1] ? 2 : -1), grid[row - w + j]! - 1, grid[row + j - 1]! - 1);
  }
  const found: [number, number][] = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const equal = x[i - 1] === y[j - 1];
    const v = grid[i * w + j]!;
    if (v === grid[(i - 1) * w + j - 1]! + (equal ? 2 : -1)) {
      i--;
      j--;
      if (equal) found.push([i, j]);
    } else if (v === grid[(i - 1) * w + j]! - 1) i--;
    else j--;
  }
  for (const [a, b] of found.reverse()) emit(a, b);
}

/** 一条链补齐成逐个符号的对应，再按句子归拢 */
function fillChain(book: BookIndex, heard: Int32Array, chain: Points, index: number, p: Params): Row[] {
  const T = book.symbols;
  // 种子展开成一个个符号，去掉不单调的
  const direct = new Map<number, number>();
  for (let q = 0; q < chain.audio.length; q++) for (let d = 0; d < p.k; d++) direct.set(chain.book[q]! + d, chain.audio[q]! + d);
  const I: number[] = [];
  const J: number[] = [];
  for (const i of [...direct.keys()].sort((a, b) => a - b)) {
    const j = direct.get(i)!;
    if (J.length > 0 && j <= J.at(-1)!) continue;
    I.push(i);
    J.push(j);
  }
  let bi: number[] = [];
  let aj: number[] = [];
  const between = (i0: number, i1: number, j0: number, j1: number) =>
    fillGap(T.subarray(i0, i1), heard.subarray(j0, j1), (a, b) => {
      bi.push(i0 + a);
      aj.push(j0 + b);
    });
  between(Math.max(0, I[0]! - p.extend), I[0]!, Math.max(0, J[0]! - p.extend), J[0]!);
  for (let q = 0; q < I.length; q++) {
    bi.push(I[q]!);
    aj.push(J[q]!);
    if (q + 1 < I.length) between(I[q]! + 1, I[q + 1]!, J[q]! + 1, J[q + 1]!);
  }
  between(I.at(-1)! + 1, I.at(-1)! + 1 + p.extend, J.at(-1)! + 1, J.at(-1)! + 1 + p.extend);

  if (book.lang === "en") {
    // 单个字母碰巧相同不算，至少连着 3 个
    const keepI: number[] = [];
    const keepJ: number[] = [];
    for (let a = 0, b = 0; a < bi.length; a = b) {
      b = a + 1;
      while (b < bi.length && bi[b]! - bi[b - 1]! === 1 && aj[b]! - aj[b - 1]! === 1) b++;
      if (b - a >= 3) for (let q = a; q < b; q++) {
        keepI.push(bi[q]!);
        keepJ.push(aj[q]!);
      }
    }
    bi = keepI;
    aj = keepJ;
  }

  const rows: Row[] = [];
  for (let a = 0, b = 0; a < bi.length; a = b) {
    const s = book.owner[bi[a]!]!;
    const start = book.starts[s]!;
    const stop = book.starts[s + 1]!;
    let extra = 0;
    let missed = 0;
    for (b = a + 1; b < bi.length && bi[b]! < stop; b++) {
      const d = aj[b]! - aj[b - 1]! - (bi[b]! - bi[b - 1]!);
      extra = Math.max(extra, d);
      missed = Math.max(missed, -d);
    }
    rows.push({ sentence: s, chain: index, size: stop - start, ratio: (b - a) / (stop - start), first: bi[a]! - start, last: stop - 1 - bi[b - 1]!, extra, missed, from: aj[a]!, to: aj[b - 1]!, begin: 0, end: 0, short: 0, good: false });
  }
  return rows;
}

/** 每句从哪个字到哪个字：句首没对上时往前补，用它前面、上一句之后的字 */
function locate(rows: Row[], heard: Int32Array, times: number[]) {
  const gap = (i: number) => times[i]! - times[i - 1]!;
  for (const [q, d] of rows.entries()) {
    const before = rows[q - 1];
    const after = rows[q + 1];
    const lo = before && before.to < d.from ? before.to + 1 : 0;
    const hi = after && after.from > d.to ? after.from - 1 : heard.length - 1;
    let want = Math.max(lo, d.from - d.first);
    // 往前补时不越过停顿（停顿前面是上一句）；停顿前只有孤零零一两个字、再前面又是停顿的，算这一句（「曰：」）
    let x = d.from;
    while (x > want) {
      if (gap(x) <= PAUSE) {
        x--;
        continue;
      }
      let g = x - 1;
      while (g > lo && gap(g) <= PAUSE) g--;
      if (g < lo || (g > 0 && gap(g) <= PAUSE)) break;
      let letters = true;
      for (let i = g; i < x; i++) letters &&= latin.has(heard[i]!);
      if (x - g > Math.max(1, d.first - (d.from - x)) + (letters ? 8 : 0)) break;
      want = Math.min(want, g);
      x = g;
    }
    d.begin = x;
    d.short = d.first - (d.from - x);
    d.end = Math.min(hi, d.to + d.last);
  }
}

/** 只留有把握的 */
function confident(rows: Row[], times: number[], p: Params): Row[] {
  const u = p.unit;
  for (const d of rows)
    d.good = d.ratio >= 0.6 && d.extra <= 6 * u && d.missed <= 8 * u && d.short <= 2 * u && times[d.end]! - times[d.begin]! <= Math.max(3, p.maxSecondsPerSymbol * d.size + 1.5);
  return rows.filter((d, q) => {
    if (!d.good) return false;
    const n = d.size / u;
    const before = rows[q - 1];
    const after = rows[q + 1];
    // 短句容易碰巧对上：要紧挨着一句对得上的邻句，而且自己对得更准
    if (n < 6) {
      const near = (x: Row | undefined) =>
        x != null && x.chain === d.chain && x.good && x.size / u >= 4 && Math.abs(x.sentence - d.sentence) <= 2 && Math.min(Math.abs(x.begin - d.end), Math.abs(d.begin - x.end)) <= 4 * u;
      if (d.ratio < 0.65 || !(near(before) || near(after))) return false;
    }
    // 一两个字的句子：自己全对、前后两句都对得上，而且真的夹在它们中间
    if (n < 3)
      return d.ratio === 1 && !!before?.good && !!after?.good && before.sentence + 1 === d.sentence && after.sentence === d.sentence + 1 && d.begin - before.end <= 2 * u && after.begin - d.end <= 2 * u;
    return true;
  });
}
