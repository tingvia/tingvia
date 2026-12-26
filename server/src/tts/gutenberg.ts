import type { BookFile, Paragraph } from "./chapters";

// Project Gutenberg 加在书里、不属于正文的几样。新的 EPUB 把声明放在 id="pg-header" / "pg-footer" 里（epub.ts 已经不念），
// 老的、别人转手的没有，靠固定的原文认：
// - 「*** START OF THE PROJECT GUTENBERG EBOOK … ***」和它前面的声明，「*** END OF …」和它后面的许可证
// - 「There are several editions of this ebook in the Project Gutenberg collection …」和下面的版本编号
// - 书前面的制作者署名「Produced by …」：声明按 id 去掉以后它常常单独剩下，被当成第一章的名字
// 整段整段地去掉，不改段落里的字：阅读器靠前后文定位。拿不准就留着，宁可多念

const START = /^\**\s*\*\*\* ?START OF (THE|THIS) PROJECT GUTENBERG E(BOOK|TEXT)\b/i;
const END = /^(End of (the |this )?Project Gutenberg('s|’s)? .{0,300})?\**\s*\*\*\* ?END OF (THE|THIS) PROJECT GUTENBERG E(BOOK|TEXT)\b/i;
const LAST_LINE = /^End of (the |this )?Project Gutenberg\b.{0,300}$/i;
/** 开头的声明从这句开始，后面跟着书名、作者、编号 */
const HEADER = /^(\S{0,3}The Project Gutenberg E(Book|text)\b|This eBook is for the use of anyone anywhere)/i;
/** 声明和开始标记挤在一段里，标记后面最多还有制作者 */
const HEADER_WITH_START = /\*\*\* ?START OF (THE|THIS) PROJECT GUTENBERG E(BOOK|TEXT)\b[^*]{0,300}\*\*\*.{0,200}$/i;
const EDITIONS = /^There are several editions of this ebook in the Project Gutenberg collection\b/i;
const EDITIONS_REST = /^(Various characteristics of each ebook\b.*|Click on any of the filenumbers\b.*|\d{1,6}|\(.*\)|\d{1,6} \(.*\))$/i;
/** 声明最多这么长（字符）：更长的话里面多半夹着正文 */
const HEADER_MAX = 15_000;
/** 许可证最多这么长，现在的约 19,000 */
const LICENSE_MAX = 40_000;
/** 有开始标记的那一段最多这么长 */
const MARK_MAX = 3000;

/** 制作者署名：只在整本书最前面几段里认 */
const CREDITS = /^(Credits: ?\S.{0,300}|((This (e-?book|e-?text|file) was )?(produced|prepared|transcribed|digiti[sz]ed|scanned)|e-?text prepared) by .{1,300}|\(?This (file|book|e-?book) was (produced|made) from (images|scans|page images)\b.{0,300})$/i;
const CREDITS_WITHIN = 10;

export function withoutGutenberg(files: BookFile[]): BookFile[] {
  let ended = false;
  /** 这个文件前面，整本书已经过了几段 */
  let passed = 0;
  return files.map((f) => {
    const { paragraphs } = f;
    const mentions = paragraphs.some((p) => /Project Gutenberg/i.test(p.text));
    const drop = new Set<number>();
    for (let i = 0; i < Math.min(paragraphs.length, CREDITS_WITHIN - passed); i++) if (CREDITS.test(paragraphs[i]!.text)) drop.add(i);
    passed += paragraphs.length;
    if (!mentions) return drop.size > 0 ? without(f, drop) : f;
    const range = (from: number, to: number) => {
      for (let i = from; i < to; i++) drop.add(i);
    };
    // 许可证拆到了后面的文件里
    if (ended && paragraphs.filter((p) => /Project Gutenberg/i.test(p.text)).length >= Math.min(3, paragraphs.length) && length(paragraphs) <= LICENSE_MAX) range(0, paragraphs.length);
    const start = paragraphs.findIndex((p) => p.text.length <= MARK_MAX && (HEADER.test(p.text) || START.test(p.text)) && HEADER_WITH_START.test(p.text));
    if (start >= 0) {
      drop.add(start);
      const header = paragraphs.findIndex((p) => HEADER.test(p.text));
      if (header >= 0 && header < start && length(paragraphs.slice(header, start)) <= HEADER_MAX) range(header, start);
    }
    const end = paragraphs.findIndex((p) => END.test(p.text));
    if (end >= 0) {
      // 几本合成一本的，后面还有别的书：只去掉标记
      const rest = paragraphs.slice(end);
      const whole = length(rest) <= LICENSE_MAX && !rest.some((p) => HEADER_WITH_START.test(p.text));
      range(end, whole ? paragraphs.length : end + 1);
      if (end > 0 && LAST_LINE.test(paragraphs[end - 1]!.text)) drop.add(end - 1);
      ended = true;
    }
    const editions = paragraphs.findIndex((p) => EDITIONS.test(p.text));
    if (editions >= 0) {
      let i = editions + 1;
      while (i < paragraphs.length && EDITIONS_REST.test(paragraphs[i]!.text)) i++;
      range(editions, i);
    }
    return drop.size > 0 ? without(f, drop) : f;
  });
}

function without(f: BookFile, drop: Set<number>): BookFile {
  /** 原来第 i 段前面还剩几段 */
  const before = (at: number) => at - [...drop].filter((i) => i < at).length;
  return {
    ...f,
    paragraphs: f.paragraphs.filter((_, i) => !drop.has(i)),
    // 指到去掉的地方、说的就是它的目录项也不要；指到文件开头的章名要留着
    entries: f.entries.filter((e) => !(drop.has(e.at) && (/Project Gutenberg/i.test(e.title) || CREDITS.test(e.title)))).map((e) => ({ ...e, at: before(e.at) })),
  };
}

const length = (list: Paragraph[]) => list.reduce((n, p) => n + p.text.length, 0);
