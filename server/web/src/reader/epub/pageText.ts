/**
 * 页面上的文字分成句子，每句记住在 DOM 里的起止位置。分段、合并空白、分句和服务端转有声书时完全一样
 * （段落规则对应 src/tts/epub.ts 的 paragraphsOf，分句直接用同一份 src/tts/text.ts）
 */
import { sentences } from "../../../../src/tts/text";

const BLOCK = new Set(
  "p div h1 h2 h3 h4 h5 h6 li blockquote pre tr td th dt dd section article aside header footer figcaption caption table ul ol dl hr br figure address".split(" "),
);
const SKIP = new Set(["rt", "rp"]);
const CONTEXT = 40;

/** block、start：在哪一段、从那一段的第几个字开始 */
export type PageSentence = { text: string; before: string; after: string; block: Block; start: number };

/** 一段：合并空白后的文字，和每个字在 DOM 里的位置 */
type Block = { text: string; nodes: Text[]; offsets: number[] };

/** heads：这个文件里排在段落开头的分章句（anchor.before 是空的）。有的书章名和正文挤在一段里，服务端从章名那里断开了，这里照样断 */
export function pageSentences(root: Element, heads: readonly string[] = []): PageSentence[] {
  const blocks = splitAt(blocksOf(root), heads);
  return blocks.flatMap((block) =>
    sentences(block.text).map((s) => ({
      text: s.text,
      before: block.text.slice(Math.max(0, s.start - CONTEXT), s.start),
      after: block.text.slice(s.end, s.end + CONTEXT),
      block,
      start: s.start,
    })),
  );
}

function splitAt(blocks: Block[], heads: readonly string[]): Block[] {
  let last = 0;
  for (const head of heads) {
    const starts = blocks.findIndex((b, i) => i >= last && b.text.startsWith(head));
    if (starts >= 0) {
      last = starts;
      continue;
    }
    const i = blocks.findIndex((b, i) => i >= last && b.text.includes(` ${head}`));
    if (i < 0) continue;
    const b = blocks[i]!;
    const at = b.text.indexOf(` ${head}`) + 1;
    const part = (from: number, to: number): Block => ({ text: b.text.slice(from, to), nodes: b.nodes.slice(from, to), offsets: b.offsets.slice(from, to) });
    blocks = [...blocks.slice(0, i), part(0, at - 1), part(at, b.text.length), ...blocks.slice(i + 1)];
    last = i + 1;
  }
  return blocks;
}

function blocksOf(root: Element): Block[] {
  const out: Block[] = [];
  let chars: string[] = [];
  let nodes: Text[] = [];
  let offsets: number[] = [];
  const flush = () => {
    const text = chars.join("").trimEnd();
    if (text) out.push({ text, nodes, offsets });
    chars = [];
    nodes = [];
    offsets = [];
  };
  const walk = (parent: Node) => {
    for (const node of parent.childNodes) {
      if (node instanceof Text) {
        const data = node.data;
        for (let i = 0; i < data.length; i++) {
          const space = /\s/.test(data[i]!);
          if (space && (chars.length === 0 || chars.at(-1) === " ")) continue;
          chars.push(space ? " " : data[i]!);
          nodes.push(node);
          offsets.push(i);
        }
      } else if (node instanceof HTMLElement) {
        const name = node.localName;
        if (SKIP.has(name) || node.dataset.quiet != null) continue;
        const block = BLOCK.has(name);
        if (block) flush();
        walk(node);
        if (block) flush();
      }
    }
  };
  walk(root);
  flush();
  return out;
}

/** 一句在页面上的范围；给了 from、to 就只要其中第 from 到第 to 个字（不数空白） */
export function rangeOf({ text, block, start }: PageSentence, from = 0, to = Infinity): Range {
  let a = 0;
  let b = text.length;
  for (let i = 0, n = 0; i < text.length; i++) {
    if (/\s/.test(text[i]!)) continue;
    if (n === from) a = i;
    if (++n === to) b = i + 1;
  }
  const r = document.createRange();
  r.setStart(block.nodes[start + a]!, block.offsets[start + a]!);
  r.setEnd(block.nodes[start + b - 1]!, block.offsets[start + b - 1]! + 1);
  return r;
}
