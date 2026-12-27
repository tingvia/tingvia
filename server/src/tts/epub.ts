import { dirname, posix } from "node:path";
import type { BookChapter, ChapterAnchor } from "../db/schema";
import { msg } from "../i18n";
import { yieldToEventLoop } from "../library/util";
import { ZipReader } from "./zip";
import { buildChapters, type BookFile, type Paragraph } from "./chapters";
import { withoutGutenberg } from "./gutenberg";
import { TtsError } from "./providers";
import { charCount, guessLanguage } from "./text";

// EPUB 文字提取：container.xml → OPF（清单、阅读顺序、语言）→ 目录（EPUB 3 的 nav 或 EPUB 2 的 NCX）取章节名，
// 按阅读顺序把每个 XHTML 拆成段落；怎么分成一章章在 chapters.ts。每句带 Readium 风格的位置：资源地址（相对 EPUB 根目录）+ 段落里的前后文。

export type PlanSentence = {
  text: string;
  /** 段落序号（章节内），段落之间停顿长一些 */
  para: number;
  before: string;
  after: string;
  /** 不在这一章的 href 里时才有：一章跨几个文件，或者前面带着另一个文件里的卷名 */
  href?: string;
};

/** href、anchor：这一章从哪个文件的哪句话开始，anchor 为 null 就是文件开头 */
export type PlanChapter = { href: string; title: string; anchor: ChapterAnchor | null; sentences: PlanSentence[] };

export type EpubText = {
  title: string | null;
  author: string | null;
  language: "zh" | "en";
  /** 正文真正是哪种语言：不是中文、英文时是 null（朗读那边会当成英文念，听写不行） */
  spoken: "zh" | "en" | null;
  chapters: PlanChapter[];
  totalChars: number;
};

type Manifest = Map<string, { href: string; type: string; props: string }>;

const BLOCK = new Set([
  "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "pre", "tr", "td", "th", "dt", "dd",
  "section", "article", "aside", "header", "footer", "figcaption", "caption", "table", "ul", "ol", "dl", "body", "hr", "br", "figure", "address",
]);
// 不朗读的元素：页面元数据、脚本、注音（ruby 的 rt / rp）、公式、图
const SKIP = new Set(["head", "script", "style", "rt", "rp", "math", "svg", "noscript", "title", "template"]);
const HEADING = /^h[1-6]$/;

export async function extractEpub(path: string): Promise<EpubText> {
  const zip = await ZipReader.open(path);
  const container = await zip.text("META-INF/container.xml");
  const opfPath = container && attr(container.match(/<rootfile\b[^>]*>/i)?.[0] ?? "", "full-path");
  if (!opfPath) throw new Error("EPUB has no OPF (META-INF/container.xml)");
  const opf = (await zip.text(safeDecode(opfPath))) ?? (await zip.text(opfPath));
  if (!opf) throw new Error(`EPUB OPF not found: ${opfPath}`);
  const base = dirname(opfPath) === "." ? "" : dirname(opfPath);
  const resolve = (href: string, from = base) => posix.normalize(posix.join(from, safeDecode(href.split("#")[0]!)));

  const manifest: Manifest = new Map();
  for (const m of opf.matchAll(/<(?:\w+:)?item\b[^>]*>/gi)) {
    const id = attr(m[0], "id");
    const href = attr(m[0], "href");
    if (id && href) manifest.set(id, { href: resolve(href), type: attr(m[0], "media-type") ?? "", props: attr(m[0], "properties") ?? "" });
  }
  const spine = [...opf.matchAll(/<(?:\w+:)?itemref\b[^>]*>/gi)]
    .filter((m) => attr(m[0], "linear") !== "no")
    .map((m) => manifest.get(attr(m[0], "idref") ?? ""))
    // 目录页（EPUB 3 的 nav）也在阅读顺序里时不读：念一遍目录没有意义
    .filter((x): x is { href: string; type: string; props: string } => x != null && /html|xml/.test(x.type) && !x.props.split(/\s+/).includes("nav"));

  // 有版权保护的书：正文是密文，硬读出来是乱码。只加密字体的（混淆字体，很常见）照常读
  const locked = await encryptedFiles(zip);
  if (spine.some((x) => locked.has(x.href))) throw new EncryptedBookError();

  const toc = await tocEntries(zip, opf, manifest, resolve);
  const meta = (tag: string) => decodeEntities(stripTags(opf.match(new RegExp(`<dc:${tag}\\b[^>]*>([\\s\\S]*?)</dc:${tag}>`, "i"))?.[1] ?? "")).trim() || null;

  const marked = await frontMatterFiles(zip, opf, manifest, resolve);
  const files: BookFile[] = [];
  for (const item of spine) {
    // 大书解析要一两秒：每个文件让出一次事件循环，不卡住正在播放的人
    await yieldToEventLoop();
    const html = await zip.text(item.href);
    if (!html) continue;
    const { paragraphs, ids } = paragraphsOf(html);
    const entries = (toc.get(item.href) ?? []).map((e) => ({ at: Math.min((e.id && ids.get(e.id)) || 0, paragraphs.length), title: e.title, depth: e.depth }));
    if (paragraphs.length === 0 && entries.length === 0) continue;
    files.push({ href: item.href, paragraphs, entries, marked: marked.has(item.href) || isMarked(html) });
  }
  const chapters = await buildChapters(withoutGutenberg(files), meta("title"));

  const sample = chapters.flatMap((c) => c.sentences.slice(0, 50).map((s) => s.text)).join("").slice(0, 5000);
  const declared = meta("language")?.toLowerCase() ?? "";
  const language = /^zh/.test(declared) ? "zh" : /^en/.test(declared) ? "en" : guessLanguage(sample);
  const totalChars = chapters.reduce((n, c) => n + c.sentences.reduce((m, s) => m + charCount(s.text), 0), 0);
  return { title: meta("title"), author: meta("creator"), language, spoken: spokenLanguage(declared, sample), chapters, totalChars };
}

export class EncryptedBookError extends TtsError {
  constructor() {
    super(msg("这本电子书有加密，打不开"), false, "encrypted");
  }
}

/** META-INF/encryption.xml 里列着的加密文件，路径从 EPUB 根目录算起 */
async function encryptedFiles(zip: ZipReader): Promise<Set<string>> {
  const xml = (await zip.text("META-INF/encryption.xml")) ?? "";
  const uris = [...xml.matchAll(/<(?:\w+:)?CipherReference\b[^>]*>/gi)].flatMap((m) => attr(m[0], "URI") ?? []);
  return new Set(uris.map((u) => posix.normalize(safeDecode(u.split("#")[0]!)).replace(/^\/+/, "")));
}

/** 书里写的语言经常是错的（中文书写着 en）：先看文字本身，看不出来的（各种拉丁字母的语言）才信书里写的 */
export function spokenLanguage(declared: string, sample: string): "zh" | "en" | null {
  const count = (r: RegExp) => sample.match(r)?.length ?? 0;
  const letters = count(/\p{L}/gu);
  if (letters === 0) return null;
  if (count(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) / letters > 0.1) return null;
  if (guessLanguage(sample) === "zh") return "zh";
  if (count(/\p{Script=Latin}/gu) / letters < 0.7) return null;
  return declared === "" || /^(en|zh|und|mul)/.test(declared) ? "en" : null;
}

/** EPUB 3 的 epub:type、EPUB 2 的 guide type */
const FRONT_TYPE = /^(cover|titlepage|title-page|halftitlepage|copyright-page|imprint|colophon|toc|loi|lot|endnotes|footnotes|rearnotes)$/;

/** 页面自己写明的：<body epub:type="cover"> 或里面第一层的 <section epub:type="titlepage"> */
function isMarked(html: string): boolean {
  const body = html.match(/<body\b[^>]*>\s*(?:<(?:section|div)\b[^>]*>)?/i)?.[0] ?? "";
  return [...body.matchAll(/epub:type\s*=\s*["']([^"']*)["']/gi)].some((m) => m[1]!.split(/\s+/).some((t) => FRONT_TYPE.test(t)));
}

/** 书里标明是封面、扉页、版权页、目录页的文件：EPUB 3 的 landmarks、EPUB 2 的 guide */
async function frontMatterFiles(zip: ZipReader, opf: string, manifest: Manifest, resolve: (href: string, from?: string) => string): Promise<Set<string>> {
  const files = new Set<string>();
  const add = (type: string | null, href: string | null, from?: string) => {
    if (href && type?.toLowerCase().split(/\s+/).some((t) => FRONT_TYPE.test(t))) files.add(resolve(href, from));
  };
  for (const m of opf.matchAll(/<(?:\w+:)?reference\b[^>]*>/gi)) add(attr(m[0], "type"), attr(m[0], "href"));
  const nav = [...manifest.values()].find((m) => m.props.split(/\s+/).includes("nav"));
  const html = nav && (await zip.text(nav.href));
  const landmarks = html?.match(/<nav\b[^>]*epub:type\s*=\s*["'][^"']*\blandmarks\b[^"']*["'][^>]*>([\s\S]*?)<\/nav>/i)?.[1];
  const from = nav && posix.dirname(nav.href);
  for (const a of landmarks?.matchAll(/<a\b[^>]*>/gi) ?? []) add(attr(a[0], "epub:type"), attr(a[0], "href"), from === "." ? "" : from);
  return files;
}

/** 目录项：给 App 的目录和任务记录用 */
export function bookChapters(chapters: PlanChapter[]): BookChapter[] {
  return chapters.map(({ title, href, anchor, sentences: list }) => ({ title, href, anchor, chars: list.reduce((n, s) => n + charCount(s.text), 0) }));
}

type TocEntry = { title: string; id: string | null; depth: number };

/** 目录：文件 → 指到它的目录项（锚点、第几层） */
async function tocEntries(zip: ZipReader, opf: string, manifest: Manifest, resolve: (href: string, from?: string) => string) {
  const entries = new Map<string, TocEntry[]>();
  const add = (href: string, label: string, depth: number, from: string) => {
    const file = resolve(href, from === "." ? "" : from);
    const title = decodeEntities(stripTags(label)).replace(/\s+/g, " ").trim();
    if (!title) return;
    const id = href.includes("#") ? safeDecode(href.slice(href.indexOf("#") + 1)) : null;
    const list = entries.get(file) ?? [];
    if (!list.some((e) => e.id === id && e.title === title)) entries.set(file, [...list, { title, id, depth }]);
  };
  const nav = [...manifest.values()].find((m) => m.props.split(/\s+/).includes("nav"));
  const navHtml = nav && (await zip.text(nav.href));
  if (navHtml) {
    // 只看 epub:type="toc" 的 nav（还有 landmarks、page-list）
    const toc = navHtml.match(/<nav\b[^>]*epub:type\s*=\s*["'][^"']*\btoc\b[^"']*["'][^>]*>([\s\S]*?)<\/nav>/i)?.[1] ?? navHtml;
    let depth = 0;
    for (const m of toc.matchAll(/<(\/?)(ol|ul)\b[^>]*>|<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      if (m[2]) depth += m[1] ? -1 : 1;
      else {
        const href = attr(`<a ${m[3]}>`, "href");
        if (href) add(href, m[4]!, depth, posix.dirname(nav!.href));
      }
    }
  }
  if (entries.size > 0) return entries;
  const ncxId = attr(opf.match(/<(?:\w+:)?spine\b[^>]*>/i)?.[0] ?? "", "toc");
  const ncx = (ncxId && manifest.get(ncxId)) || [...manifest.values()].find((m) => m.type === "application/x-dtbncx+xml");
  const ncxXml = ncx && (await zip.text(ncx.href));
  if (ncxXml) {
    let depth = 0;
    let label = "";
    for (const m of ncxXml.matchAll(/<(\/?)(?:\w+:)?navPoint\b[^>]*>|<(?:\w+:)?navLabel\b[^>]*>([\s\S]*?)<\/(?:\w+:)?navLabel>|<(?:\w+:)?content\b([^>]*)>/gi)) {
      if (m[2] != null) label = m[2];
      else if (m[3] != null) {
        const src = attr(`<c ${m[3].replace(/\/$/, "")}>`, "src");
        if (src && depth > 0) add(src, label, depth, posix.dirname(ncx!.href));
      } else depth += m[1] ? -1 : 1;
    }
  }
  return entries;
}

/** 不朗读的部分：脚注、页码、注释链接；Project Gutenberg 加在书前后的声明和许可证 */
const QUIET = /epub:type\s*=\s*["'][^"']*\b(footnote|endnote|rearnote|pagebreak|noteref)\b|\sid\s*=\s*["']pg-(header|footer)["']/i;

/**
 * 维基文库导出的书，每篇前后由模板生成的页眉（上下篇、书名、作者）和版权说明。
 * 只认模板生成的（about="#mwt…"）、而且编号或类名就是这几个的：别的模板里可能是正文
 */
const isWikiFrame = (attrs: string) =>
  /\sabout\s*=\s*["']#mwt/.test(attrs) && (/^headerContainer(-n\d+)?$/.test(attr(attrs, "id") ?? "") || (attr(attrs, "class") ?? "").split(/\s+/).some((c) => c === "ws-header" || c === "licenseContainer"));

/** XHTML 拆成段落（块级元素之间断开），合并空白；ids：每个 id（和 <a name>）从第几段开始 */
export function paragraphsOf(html: string): { paragraphs: Paragraph[]; ids: Map<string, number> } {
  const paragraphs: Paragraph[] = [];
  const ids = new Map<string, number>();
  let current = "";
  let linked = 0;
  let linkCount = 0;
  let skip = 0;
  const stack: string[] = [];
  /** 现在在哪一级标题、几层链接里 */
  const headings: number[] = [];
  let links = 0;
  const flush = () => {
    const text = current.replace(/\s+/g, " ").trim();
    if (text) paragraphs.push({ text, level: headings.at(-1) ?? 0, linked: Math.min(linked, text.length), links: linkCount });
    current = "";
    linked = 0;
    linkCount = 0;
  };
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  for (const m of html.matchAll(re)) {
    const text = m[6] ?? m[1];
    if (text != null) {
      if (skip > 0) continue;
      const decoded = m[6] != null ? decodeEntities(text) : text;
      current += decoded;
      if (links > 0) linked += decoded.replace(/\s+/g, " ").length;
      continue;
    }
    if (!m[3]) continue;
    const name = m[3].toLowerCase().replace(/^\w+:/, "");
    const closing = m[2] === "/";
    const selfClosing = m[5] === "/" || name === "br" || name === "hr" || name === "img";
    const attrs = m[4] ?? "";
    if (closing) {
      // 找到对应的开始标签（XHTML 一般是配对的；容错：没找到就忽略）
      const at = stack.findLastIndex((n) => n === name || n === `!${name}`);
      if (at < 0) continue;
      for (const n of stack.splice(at)) {
        if (n.startsWith("!")) skip--;
        const real = n.replace(/^!/, "");
        if (BLOCK.has(real)) flush();
        if (HEADING.test(real)) headings.pop();
        if (real === "a") links--;
      }
      continue;
    }
    if (BLOCK.has(name)) flush();
    for (const key of name === "a" ? ["id", "name"] : ["id"]) {
      const id = attr(` ${attrs}`, key);
      if (id && !ids.has(id)) ids.set(id, paragraphs.length);
    }
    if (selfClosing) continue;
    const silent = SKIP.has(name) || QUIET.test(attrs) || isWikiFrame(attrs);
    stack.push(silent ? `!${name}` : name);
    if (silent) skip++;
    if (HEADING.test(name)) headings.push(Number(name[1]));
    if (name === "a") {
      links++;
      linkCount++;
    }
  }
  flush();
  return { paragraphs, ids };
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name.replace(/[.:-]/g, "\\$&")}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  return m ? decodeEntities(m[1] ?? m[2] ?? "") : null;
}

const stripTags = (s: string) => s.replace(/<[^>]*>/g, "");
const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ",
  mdash: "—", ndash: "–", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»",
  middot: "·", bull: "•", copy: "©", reg: "®", trade: "™", deg: "°", times: "×", divide: "÷", shy: "", zwj: "", zwnj: "",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}
