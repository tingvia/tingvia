import type { ChapterAnchor } from "../db/schema";
import { yieldToEventLoop } from "../library/util";
import type { PlanChapter, PlanSentence } from "./epub";
import { charCount, estimateSeconds, sentences } from "./text";

// 把 EPUB 里一个个文件整理成一章章：
// - 目录项指到文件中间的，在那里断开；一章被拆成几个文件的（Calibre 按大小拆），没有目录项的后半截并回前一章
// - 小节（目录里更深一层）并进它的章；整章太长时才各自成章
// - 只有标题的「卷一」「第一部」不单独成章，念在下一章前面，章名也带上它
// - 目录没用（没有，或只列了一两项）时，按「第 N 回」「Chapter N」这样的标题行分
// - 封面、扉页、版权页、目录页、插图目录不要

export type Paragraph = {
  text: string;
  /** h1–h6；不是标题是 0 */
  level: number;
  /** 其中在链接里的字符数 */
  linked: number;
  /** 有几个链接 */
  links: number;
};

/** 阅读顺序里的一个文件 */
export type BookFile = {
  href: string;
  paragraphs: Paragraph[];
  /** 指到这个文件的目录项，at 是从第几段开始 */
  entries: { at: number; title: string; depth: number }[];
  /** 书里标明是封面、扉页、版权页、目录页 */
  marked: boolean;
};

/** 前后文的长度（UTF-16），和 App 朗读时给 Readium 的一样 */
const CONTEXT = 40;

/** 一章最长听多久（秒），超过就拆：MIN 以后遇到标题就断，到 TARGET 还没遇到就在段落处断 */
const LENGTH = { max: 45 * 60, target: 30 * 60, min: 5 * 60 };

/** 这几种页面的字数上限：超过的多半是正文，只是标题碰巧一样 */
const FRONT_MAX = { page: 600, copyright: 6000, contents: 12000, stray: 80 };
/** 至少几段、每段至少多长才算文章 */
const PROSE = { paragraphs: 3, chars: 100 };
const COVER_TITLE = /^(封面|封底|扉页|扉頁|书名页|書名頁|cover( page)?|(half[- ]?)?title[- ]?page)$/i;
const COPYRIGHT_TITLE = /^(版[权權](页|頁|信息|声明|聲明|所有)?|(un)?copyright( (page|notice|information))?|imprint|colophon)$/i;
const CONTENTS_TITLE = /^(目\s*[录錄次]|(table of )?contents|(list of )?(illustrations|figures|tables|plates|maps)|插[图圖]目[录錄])\.?$/i;
/** 注释正文里不读，集中在书后的也不读 */
const NOTES_TITLE = /^((foot|end)notes|脚注|腳注|尾注)[:：.]?$/i;
/** 献词、题记：念在下一章前面，不单独成章 */
const EPIGRAPH_TITLE = /^(dedication|epigraph|献词|獻詞|献辞|獻辭|题献|題獻|题记|題記)$/i;
const RIGHTS = /copyright|©|all rights reserved|isbn|版[权權]所有/i;
/** 前言再短也是作者写的话 */
const PREFACE_TITLE = /^(自?序[言文]?|前言|引[言子]|楔子|导[言论]|導[言論]|(author.s )?(preface|foreword|introduction|prologue|note))[.:：]?$/i;
const FRONT_FILE = /^(cover|cover-?page|title-?page|half-?title(-?page)?|copyright(-?page)?|toc|contents)$/i;
/** 「第三回 ……」「卷二」「Chapter 4」 */
const NUMBERED = /^(第\s*[零〇○Ｏ一二三四五六七八九十百千两兩廿卅\d]+\s*[回章節节卷部篇集幕]|[卷部]\s*[一二三四五六七八九十百\d]+(?=\s|$)|(chapter|book|part|volume|canto|letter)\s+([ivxlcdm]+|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b)/i;
const NUMERAL = /^([ivxlcdm]+|\d+|[一二三四五六七八九十]+)\s*[.、．]?$/i;
/** 整段只有「第三回」，回目在下一段（中间可能隔着横线）：两句字数一样、每句 5–10 个汉字、没有标点才算 */
const BARE_NUMBER = /^第\S{1,6}回$/;
const COUPLET = /^(\p{Script=Han}{5,10}) (\p{Script=Han}{5,10})$/u;
const RULE_LINE = /^[\s\-—–─_=*~]+$/;
/** 一章太长要拆，而且比别的章长这么多倍：多半是目录漏了后面的章，后半截不能再叫它的名字 */
const OUTLIER = 4;
/** 目录漏掉的章，正文里常有单独一行的小标题：「藤野先生」「《二十四孝圖》」 */
const LOOSE_HEADING = /^(?=.*\p{Script=Han}{2})[\p{Script=Han}\s·•‧《》〈〉]{2,16}$/u;
const NUMBERED_PART = /^(第\s*\S{1,6}\s*[卷部]|[卷部]|(book|part|volume)\b)/i;
/** 页眉页脚里的翻页链接 */
const NAV_LINK = /^[\s◄◀←►▶→]*(返回)?(目[录錄]|上一[回章页頁篇节節]|下一[回章页頁篇节節]|back|next|prev(ious)?|top|contents)?[\s◄◀←►▶→]*$/i;

const squash = (s: string) => s.replace(/[\s\p{P}]+/gu, "").toLowerCase();
/** 去掉标题里当装饰的横线 */
const plain = (s: string) => s.replace(/[-—–─_=*~]{3,}/g, " ").replace(/\s+/g, " ").trim();

/** 这一段是「第 N 回 ……」这样的标题就返回标题；「第一回是民国元年……」这样的正文不算 */
function numberedTitle(paragraph: string): string | null {
  const text = plain(paragraph.slice(0, 400));
  const m = text.match(NUMBERED);
  if (!m) return null;
  const rest = text.slice(m[0].length);
  const apart = /^\s*$|^[\s:：.．、·—-]/.test(rest);
  if (text.length <= 60) return (apart || !/[，,]/.test(rest)) && !/([。！？；”」]|.[．｡])$/.test(rest) ? text : null;
  // 回目和正文挤在一段里：取前面几节
  return /^\s/.test(rest) && /[回]$/.test(m[0]) ? truncate(text.split(" ").slice(0, 3).join(" "), 60) : null;
}

type Sentence = PlanSentence & { href: string; heading: boolean };
/** 文件里从一个目录项（或文件开头）到下一个目录项 */
type Piece = {
  href: string;
  title: string | null;
  depth: number;
  sentences: Sentence[];
  chars: number;
  seconds: number;
  /** 第一段的标题级别，不是标题是 0 */
  level: number;
  /** 除了标题没有别的内容 */
  bare: boolean;
  /** 是一段段的文章，不是目录、清单：讲「Tables」「Footnotes」的小节标题和插图目录、注释一样，靠这个区分 */
  prose: boolean;
  skip: boolean;
  fileStart: boolean;
};

export async function buildChapters(files: BookFile[], bookTitle: string | null): Promise<PlanChapter[]> {
  let places = new Places();
  // 大书分句要一两秒：每个文件让出一次事件循环，不卡住正在播放的人
  const cutAll = async (list: BookFile[]) => {
    const out: Piece[] = [];
    for (const [i, f] of list.entries()) {
      out.push(...cut(f, i, bookTitle, places));
      await yieldToEventLoop();
    }
    return out;
  };
  let pieces = await cutAll(files);
  // 目录没用：按标题行分
  if (pieces.filter((p) => p.title != null && !p.skip && !p.bare).length < 2) {
    const guessed = files.map((f) => {
      const split = { ...f, paragraphs: f.paragraphs.flatMap(splitBuried) };
      return { ...split, entries: guessEntries(split) };
    });
    if (guessed.reduce((n, f) => n + f.entries.length, 0) >= 2) {
      // 段落重新断过，句子缓存作废
      places = new Places();
      pieces = await cutAll(guessed);
    }
  }
  const used = pieces.filter((p) => !p.skip && p.sentences.length > 0);
  // 整本都像封面、扉页（只有一页的小册子）：那就都算
  const chapters = used.length > 0 ? group(pieces) : pieces.filter((p) => p.sentences.length > 0).map((p) => new Draft(p, titleOf(p)));
  const lengths = chapters.map((c) => c.seconds);
  const out: PlanChapter[] = [];
  for (const [i, c] of chapters.entries()) {
    const others = lengths.filter((_, n) => n !== i).sort((a, b) => a - b);
    const typical = others.length > 0 ? others[Math.floor((others.length - 1) / 2)]! : 0;
    out.push(...c.finish(places, lengths[i]! > OUTLIER * typical ? out.length : null));
  }
  return out;
}

const titleOf = (p: Piece) => p.title ?? (p.level > 0 ? headingOf(p.sentences) : truncate(p.sentences[0]!.text, 30));

/** 第一段是标题时，标题的文字 */
function headingOf(list: Sentence[]): string {
  const text = list.filter((x) => x.para === list[0]!.para).map((x) => x.text).join(" ");
  return numberedTitle(text) ?? truncate(plain(text), 60);
}

/** 一个文件按目录项断开，去掉文件里的目录表和翻页链接 */
function cut(file: BookFile, fileIndex: number, bookTitle: string | null, places: Places): Piece[] {
  const { paragraphs } = file;
  const dropped = linkLists(paragraphs);
  const entries = [...file.entries].sort((a, b) => a.at - b.at || a.depth - b.depth);
  const cuts: { at: number; title: string | null; depth: number }[] = entries.length > 0 && entries[0]!.at === 0 ? entries : [{ at: 0, title: null, depth: 0 }, ...entries];
  const pieces = cuts.map((c, n) => {
    const end = cuts[n + 1]?.at ?? paragraphs.length;
    const list: Sentence[] = [];
    let bare = true;
    let removed = false;
    let level: number | null = null;
    let long = 0;
    let links = 0;
    let stops = false;
    for (let i = c.at; i < end; i++) {
      const p = paragraphs[i]!;
      if (dropped.has(i)) {
        removed = true;
        continue;
      }
      level ??= p.level;
      links += p.links;
      if (p.text.length >= PROSE.chars) long++;
      if (/[。．｡！？!?;；:：,，.][”」』"]?$/.test(p.text) && p.level === 0) stops = true;
      if (p.level === 0 && !(c.title && squash(c.title).includes(squash(p.text)))) bare = false;
      for (const s of places.sentences(file, i)) {
        // 段落序号在整本书里不重复，几个文件并成一章时段落停顿还对
        list.push({ ...s, para: fileIndex * 1_000_000 + i, href: file.href, heading: p.level > 0 || numberedTitle(p.text) != null });
      }
    }
    const chars = list.reduce((x, s) => x + charCount(s.text), 0);
    const piece: Piece = {
      href: file.href,
      title: c.title,
      depth: c.depth,
      sentences: list,
      chars,
      seconds: secondsOf(list),
      level: level ?? 0,
      // 卷名页上还有插图说明的，也算只有标题
      bare: list.length === 0 || ((bare || (!stops && NUMBERED_PART.test(c.title ?? ""))) && chars <= 200),
      prose: long >= PROSE.paragraphs && links < PROSE.paragraphs,
      skip: false,
      fileStart: c.at === 0,
    };
    piece.skip = isFrontMatter(piece, file, bookTitle, removed);
    return piece;
  });
  // 书名页、目录页上零散的几行（版本、译者、出版社）有时也各有一个目录项
  if (pieces.some((p) => p.skip) && pieces.every((p) => p.skip || (p.chars <= 200 && !NUMBERED.test(p.title ?? "")))) {
    for (const p of pieces) p.skip ||= !isPreface(p);
  }
  return pieces;
}

const isPreface = (p: Piece) => !p.bare && PREFACE_TITLE.test((p.title ?? "").trim());

function isFrontMatter(p: Piece, file: BookFile, bookTitle: string | null, removed: boolean): boolean {
  const title = (p.title ?? (p.level > 0 && p.sentences[0] ? titleOf(p) : "")).trim();
  if (CONTENTS_TITLE.test(title) && !p.prose && p.chars <= FRONT_MAX.contents) return true;
  if (COPYRIGHT_TITLE.test(title) && p.chars <= FRONT_MAX.copyright) return true;
  if (NOTES_TITLE.test(title) && (p.fileStart || !p.prose)) return true;
  if (COVER_TITLE.test(title) && p.chars <= FRONT_MAX.page) return true;
  // 去掉目录表以后只剩标题
  if (removed && p.chars <= FRONT_MAX.page && !isPreface(p)) return true;
  if (file.entries.length <= 1) {
    if (file.marked && p.chars <= FRONT_MAX.copyright) return true;
    if (p.chars <= FRONT_MAX.page && FRONT_FILE.test(file.href.replace(/^.*\//, "").replace(/\.[^.]*$/, ""))) return true;
  }
  // 书名页：标题就是书名，后面是作者、译者、出版社
  if (title === "" || bookTitle == null || squash(title) !== squash(bookTitle)) return false;
  return p.chars <= FRONT_MAX.page || (p.chars <= FRONT_MAX.copyright && p.sentences.some((s) => RIGHTS.test(s.text)));
}

/** 目录表：连着至少 5 段主要是链接（中间可以夹着短的说明、页码），连同前面的「目录」二字。翻页链接也去掉 */
function linkLists(paragraphs: Paragraph[]): Set<number> {
  const out = new Set<number>();
  const isLink = (p: Paragraph) => p.linked >= p.text.length * 0.5;
  let run: number[] = [];
  const close = () => {
    if (run.length >= 5) {
      const [first, last] = [run[0]!, run.at(-1)!];
      const at = first > 0 && CONTENTS_TITLE.test(paragraphs[first - 1]!.text) ? first - 1 : first;
      for (let i = at; i <= last; i++) out.add(i);
      // 最后一项的说明（「<a>第十二章</a> 爱丽丝的证词」拆成两段的）
      const tail = paragraphs[last + 1];
      if (tail && tail.level === 0 && tail.text.length <= 60 && last + 2 >= paragraphs.length) out.add(last + 1);
    }
    run = [];
  };
  for (const [i, p] of paragraphs.entries()) {
    if (isLink(p)) {
      // 所有章节排成一段的目录
      if (p.links >= 5) out.add(i);
      if (p.level === 0 && p.linked >= p.text.length && NAV_LINK.test(p.text)) out.add(i);
      if (run.length > 0 && i - run.at(-1)! > 3) close();
      run.push(i);
    } else if (run.length > 0 && p.text.length > 80) close();
  }
  close();
  return out;
}

/** 整章挤成一段的书，下一回的回目埋在段落中间（「……且听下回分解． 第七回 送宮花……」）：在回目前断开 */
const BURIED = /(?<=[\s。．｡.！!？?”」』—–-])(?=第[零〇○一二三四五六七八九十百]{1,6}回(?:\s|$))/;
const splitBuried = (p: Paragraph): Paragraph[] =>
  p.level > 0 || p.links > 0 ? [p] : p.text.split(BURIED).map((t) => ({ ...p, text: t.trim() })).filter((x) => x.text !== "");

/** 没有目录可用：「第 N 回」这样的行；没有就看 h1–h3 */
function guessEntries(f: BookFile): BookFile["entries"] {
  const pick = (title: (p: Paragraph) => string | null) =>
    f.paragraphs.flatMap((p, at) => {
      const t = title(p);
      return t ? [{ at, title: t, depth: NUMBERED_PART.test(t) ? 0 : 1 }] : [];
    });
  const numbered = pick((p) => numberedTitle(p.text)).map((e) => {
    if (!BARE_NUMBER.test(e.title)) return e;
    let next = e.at + 1;
    while (next <= e.at + 3 && RULE_LINE.test(f.paragraphs[next]?.text ?? "")) next++;
    const m = f.paragraphs[next]?.text.match(COUPLET);
    return m && m[1]!.length === m[2]!.length ? { ...e, title: `${e.title} ${m[0]}` } : e;
  });
  return numbered.length > 0 ? numbered : pick((p) => (p.level > 0 && p.level <= 3 ? truncate(plain(p.text), 60) : null));
}

function group(pieces: Piece[]): Draft[] {
  const out: Draft[] = [];
  const hasToc = pieces.some((p) => p.title != null);
  /** 只有标题、等着并进下一章的「卷一」 */
  let carry: Piece[] = [];
  const open = (p: Piece) => {
    const d = new Draft(p, titleOf(p));
    d.lead(carry);
    carry = [];
    out.push(d);
    return d;
  };
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i]!;
    if (p.skip) continue;
    if (p.title == null) {
      if (p.sentences.length === 0) continue;
      const last = out.at(-1);
      // 正文之前、目录里没列的很短的一页，多半是书名、题献
      if (!last && carry.length === 0 && hasToc && p.chars <= FRONT_MAX.stray) continue;
      const own = p.fileStart && p.level > 0 && p.level <= (last?.level || 2);
      if (carry.length > 0 && !own) {
        // 「卷一」后面跟着没有标题的正文：卷名就是章名
        const d = open(p);
        d.title = d.parts.pop() ?? d.title;
      } else if (!last || own || !hasToc) open(p);
      else last.add(p);
      continue;
    }
    if (p.bare || (EPIGRAPH_TITLE.test(p.title) && p.chars <= FRONT_MAX.page)) {
      // 「I. A Scandal in Bohemia」下面只分「I.」「II.」「III.」：是一章里的几节
      let last = i + 1;
      while (last < pieces.length && pieces[last]!.href === p.href && pieces[last]!.depth > p.depth && NUMERAL.test(pieces[last]!.title ?? "")) last++;
      const parts = pieces.slice(i + 1, last);
      if (p.bare && parts.length > 1 && !NUMBERED_PART.test(p.title) && parts.reduce((n, x) => n + x.seconds, 0) <= LENGTH.max && p.sentences.length > 0) {
        const d = open(p);
        for (const x of parts) d.add(x);
        i = last - 1;
        continue;
      }
      carry.push(p);
      continue;
    }
    const chapter = open(p);
    // 它下面的小节：整章不太长就并进来；小节自己像一章（「第二章」）的不并
    let end = i + 1;
    while (end < pieces.length && (pieces[end]!.title == null ? !(pieces[end]!.fileStart && pieces[end]!.level > 0 && pieces[end]!.level <= (p.level || 2)) : pieces[end]!.depth > p.depth)) end++;
    const inside = pieces.slice(i + 1, end).filter((x) => !x.skip);
    if (inside.some((x) => x.title != null) && inside.every((x) => x.title == null || !NUMBERED.test(x.title)) && inside.reduce((n, x) => n + x.seconds, p.seconds) <= LENGTH.max) {
      for (const x of inside) chapter.add(x);
      i = end - 1;
    }
  }
  return out;
}

/** 正在拼的一章 */
class Draft {
  private readonly sentences: Sentence[];
  readonly level: number;
  /** 前面的卷名、部名 */
  parts: string[] = [];
  private leading: Sentence[] = [];

  constructor(p: Piece, public title: string) {
    this.sentences = [...p.sentences];
    this.level = p.level;
  }

  add(p: Piece) {
    this.sentences.push(...p.sentences);
  }

  lead(pieces: Piece[]) {
    this.parts = pieces.map((p) => p.title!).filter((t, i, all) => !EPIGRAPH_TITLE.test(t) && !squash(this.title).includes(squash(t)) && all.indexOf(t) === i);
    this.leading = pieces.flatMap((p) => p.sentences);
  }

  get seconds(): number {
    return secondsOf(this.leading) + secondsOf(this.sentences);
  }

  /** untitled：拆出来的后几段不能沿用章名时，前面已经有几章；能沿用是 null */
  finish(places: Places, untitled: number | null): PlanChapter[] {
    const title = [...this.parts, this.title].join(" · ");
    // 这一章从哪里开始：前面的卷名在同一个文件里就从卷名开始，在别的文件里就从正文的文件开始
    const href = this.sentences[0]!.href;
    const at = this.leading.findIndex((s) => s.href === href);
    const start = at < 0 ? this.sentences : [...this.leading.slice(at), ...this.sentences];
    const all = [...this.leading, ...this.sentences];
    const out: PlanChapter[] = [];
    const push = (list: Sentence[], from: Sentence[], name: string) =>
      out.push({
        href: from[0]!.href,
        title: name,
        anchor: places.anchor(from),
        sentences: list.map(({ href: h, heading: _, ...s }) => (h === from[0]!.href ? s : { ...s, href: h })),
      });
    if (secondsOf(all) <= LENGTH.max) {
      push(all, start, title);
      return out;
    }
    const loose = untitled == null ? new Map<number, string>() : looseHeadings(all);
    let current: Sentence[] = [];
    let from = start;
    let name = title;
    let length = 0;
    let left = secondsOf(all);
    for (const [i, s] of all.entries()) {
      const opens = i > 0 && s.para !== all[i - 1]!.para;
      // 剩下的不到 MIN 就不再断，免得留个很短的尾巴。标题连着的几行不从中间断
      // 转换得不好的书，几万字挤在一段里：到了上限就在句子处断
      if ((opens && left >= LENGTH.min && length >= LENGTH.min && ((s.heading && !all[i - 1]!.heading) || loose.has(i) || length >= LENGTH.target)) || (left >= LENGTH.min && length >= LENGTH.max)) {
        const rest = all.slice(i, i + 40);
        if (places.starts(rest)) {
          push(current, from, name);
          name = s.heading ? headingOf(rest) : (loose.get(i) ?? (untitled == null ? `${title} (${out.length + 1})` : partName(untitled + out.length + 1, rest)));
          current = [];
          from = rest;
          length = 0;
        }
      }
      const t = estimateSeconds(s.text);
      current.push(s);
      length += t;
      left -= t;
    }
    push(current, from, name);
    return out;
  }
}

/** 单独一行、下面是正文的小标题：从第几句开始，叫什么。连着三行以上的是诗、名单，不算 */
function looseHeadings(all: Sentence[]): Map<number, string> {
  const lines: { at: number; text: string }[] = [];
  for (const [i, s] of all.entries()) {
    if (i > 0 && s.para === all[i - 1]!.para) lines.at(-1)!.text += s.text;
    else lines.push({ at: i, text: s.text });
  }
  const out = new Map<number, string>();
  for (let i = 0; i < lines.length; ) {
    let end = i;
    while (end < lines.length && LOOSE_HEADING.test(lines[end]!.text)) end++;
    if ((end - i === 1 || end - i === 2) && (lines[end]?.text.length ?? 0) >= 40) out.set(lines[i]!.at, lines.slice(i, end).map((l) => l.text.trim()).join(" "));
    i = Math.max(end, i + 1);
  }
  return out;
}

/** 中性的名字，N 是它在章节列表里排第几 */
const partName = (n: number, list: Sentence[]) => (/\p{Script=Han}/u.test(list.map((s) => s.text).join("")) ? `第 ${n} 部分` : `Part ${n}`);

/** 每个文件的句子，和「这句话在文件里是不是只有一处」：App 靠一句话在文件里找到分界，重复的不能用 */
class Places {
  private readonly cache = new Map<string, PlanSentence[][]>();
  private readonly counts = new Map<string, Map<string, number>>();

  sentences(file: BookFile, paragraph: number): PlanSentence[] {
    let all = this.cache.get(file.href);
    if (!all) {
      const seen = new Map<string, number>();
      all = file.paragraphs.map(({ text }, para) =>
        sentences(text).map((s) => {
          const key = s.text.replace(/\s+/g, "");
          seen.set(key, (seen.get(key) ?? 0) + 1);
          return { text: s.text, para, before: text.slice(Math.max(0, s.start - CONTEXT), s.start), after: text.slice(s.end, s.end + CONTEXT) };
        }),
      );
      this.cache.set(file.href, all);
      this.counts.set(file.href, seen);
    }
    return all[paragraph]!;
  }

  private isFirst(s: Sentence): boolean {
    const p = this.cache.get(s.href)!.findIndex((x) => x.length > 0);
    return s.para % 1_000_000 === p && s.before === "";
  }

  /** 开头几句里第一句独一无二的 */
  private unique(list: Sentence[]): Sentence | undefined {
    const href = list[0]!.href;
    return list.slice(0, 6).find((s) => s.href === href && this.counts.get(href)!.get(s.text.replace(/\s+/g, "")) === 1);
  }

  starts(list: Sentence[]): boolean {
    return this.isFirst(list[0]!) || this.unique(list) != null;
  }

  /** 从文件开头开始的是 null。标题在文件里出现过两次（前面有目录表）时用正文的第一句 */
  anchor(list: Sentence[]): ChapterAnchor | null {
    const first = list[0]!;
    if (this.isFirst(first)) return null;
    const s = this.unique(list) ?? first;
    return { before: s.before, highlight: s.text, after: s.after };
  }
}

const secondsOf = (list: { text: string }[]) => list.reduce((n, s) => n + estimateSeconds(s.text), 0);
export const truncate = (s: string, n: number) => (Array.from(s).length > n ? Array.from(s).slice(0, n).join("") + "…" : s);
