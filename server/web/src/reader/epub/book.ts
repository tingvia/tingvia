/**
 * 打开一本 EPUB：阅读顺序、书里自己的目录、把一个 XHTML 文件变成能放进页面的内容。
 * 书是别人的文件：只留白名单里的标签和很少几个属性，重新建一份 DOM；脚本、样式、事件属性、外部图片一概不要
 */
import { ApiError, notifyUnauthorized } from "../../api";
import { t } from "../../i18n";
import { hrefKey } from "../../listenRead/location";
import type { Asset } from "../../types";
import { decodeText } from "../decodeText";
import { safeHref } from "../safeHref";
import { Zip } from "./zip";

/** 不大于这么多就一次取完，省得来回请求 */
const WHOLE_FILE = 4 * 1024 * 1024;

/** 正文加了密（DRM）：没有密钥，解出来是乱码 */
export class EncryptedBook extends Error {}
/** 书里缺了这一页（和连不上服务器分开） */
export class MissingPage extends ApiError {}

export type Book = {
  /** 阅读顺序：各文件在包里的路径 */
  spine: string[];
  /** 能打开的全部文件：阅读顺序里的，加上只从链接点过去看的（注释常标着 linear="no"） */
  pages: string[];
  /** 书里自己的目录。服务端给了 contents 时用服务端的 */
  toc: { title: string; href: string }[];
  page: (href: string) => Promise<DocumentFragment>;
  close: () => void;
};

/** 相对 from 这个文件的地址 → 包里的路径 */
function resolve(href: string, from: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const p of hrefKey(href).split("/")) {
    if (p === "..") parts.pop();
    else if (p !== "." && p !== "") parts.push(p);
  }
  return parts.join("/");
}

const tags = (root: Document | Element, name: string) => [...root.getElementsByTagNameNS("*", name)];
const parseXml = (s: string) => new DOMParser().parseFromString(s, "application/xml");

export async function openBook(asset: Asset): Promise<Book> {
  const zip = await openZip(asset);
  const text = async (name: string) => {
    const bytes = await zip.bytes(name);
    return bytes && decodeText(bytes);
  };
  const container = await text("META-INF/container.xml");
  const opfPath = container && tags(parseXml(container), "rootfile")[0]?.getAttribute("full-path");
  const opfText = opfPath && ((await text(opfPath)) ?? (await text(hrefKey(opfPath))));
  if (!opfText) throw new Error("EPUB has no OPF");
  const opf = parseXml(opfText);
  const manifest = new Map(
    tags(opf, "item").map((i) => [i.getAttribute("id"), { href: resolve(i.getAttribute("href") ?? "", opfPath), type: i.getAttribute("media-type") ?? "", props: (i.getAttribute("properties") ?? "").split(/\s+/) }]),
  );
  const spine = [
    ...new Set(
      tags(opf, "itemref")
        .filter((r) => r.getAttribute("linear") !== "no")
        .map((r) => manifest.get(r.getAttribute("idref")))
        .filter((i) => i && /html|xml/.test(i.type) && !i.props.includes("nav"))
        .map((i) => i!.href),
    ),
  ];
  if (!spine.length) throw new Error("EPUB has no pages");
  const locked = lockedFiles(await text("META-INF/encryption.xml"));
  if (spine.some((h) => locked.has(hrefKey(h)))) throw new EncryptedBook("EPUB is encrypted");

  const all = [...manifest.values()];
  const images = new Map<string, Promise<string | null>>();
  let closed = false;
  const image = (href: string) => {
    let url = images.get(href);
    if (!url) {
      const type = all.find((i) => i.href === href)?.type ?? "";
      url = zip.bytes(href).then((b) => (b && !closed ? URL.createObjectURL(new Blob([b], { type: type.startsWith("image/") ? type : "" })) : null), () => null);
      images.set(href, url);
    }
    return url;
  };

  return {
    spine,
    pages: [...new Set([...spine, ...all.filter((i) => /html/.test(i.type)).map((i) => i.href)])],
    toc: await readToc(all, text),
    async page(href) {
      const html = await text(href);
      if (html == null) throw new MissingPage(t("这本书少了这一页，文件可能不完整"), 0);
      return clean(parsePage(html), href, image);
    },
    close() {
      closed = true;
      for (const url of images.values()) void url.then((u) => u && URL.revokeObjectURL(u));
    },
  };
}

/** 加密清单里的文件。只看阅读顺序里的正文在不在里面：只加密了字体的书照样能读（服务端 src/tts/epub.ts 规则一样） */
function lockedFiles(xml: string | null): Set<string> {
  return new Set(xml ? tags(parseXml(xml), "CipherReference").map((r) => hrefKey(r.getAttribute("URI") ?? "")) : []);
}

async function openZip(asset: Asset): Promise<Zip> {
  let whole: Uint8Array<ArrayBuffer> | null = null;
  let size = asset.fileSize;
  const get = async (range?: string) => {
    let res: Response;
    try {
      res = await fetch(asset.streamUrl, { credentials: "same-origin", headers: range ? { Range: range } : {} });
    } catch {
      throw new ApiError(t("连不上服务器，请检查网络"), 0);
    }
    if (res.status === 401) notifyUnauthorized();
    if (res.status === 404) throw new ApiError(t("这个文件不存在，可能已被移除"), 404);
    if (!res.ok) throw new ApiError(t("请求失败（{status}）", { status: res.status }), res.status);
    const body = new Uint8Array(await res.arrayBuffer());
    // 中间的代理不支持分段：给的是整个文件
    if (res.status === 200) whole = body;
    return { res, body };
  };
  if (size <= WHOLE_FILE) size = (await get()).body.length;
  else {
    // 文件可能换过、大小变了：以这一次回来的为准
    const { res, body } = await get("bytes=0-0");
    size = Number(res.headers.get("content-range")?.split("/")[1]) || body.length;
  }
  return Zip.open(async (start, end) => {
    if (whole) return whole.subarray(start, end);
    const { body } = await get(`bytes=${start}-${end - 1}`);
    return whole ? (whole as Uint8Array<ArrayBuffer>).subarray(start, end) : body;
  }, size);
}

/** EPUB 3 的 nav，没有就 EPUB 2 的 NCX；都没有是空的 */
async function readToc(manifest: { href: string; type: string; props: string[] }[], text: (name: string) => Promise<string | null>): Promise<Book["toc"]> {
  const label = (e: Element | null | undefined) => (e?.textContent ?? "").replace(/\s+/g, " ").trim();
  const nav = manifest.find((m) => m.props.includes("nav"));
  const html = nav && (await text(nav.href));
  if (html) {
    const navs = [...parsePage(html).getElementsByTagName("nav")];
    const toc = navs.find((n) => (n.getAttribute("epub:type") ?? "").split(/\s+/).includes("toc")) ?? navs[0];
    const links = toc ? [...toc.getElementsByTagName("a")].filter((a) => a.getAttribute("href") && label(a)) : [];
    if (links.length) return links.map((a) => ({ title: label(a), href: resolve(a.getAttribute("href")!, nav.href) }));
  }
  const ncx = manifest.find((m) => m.type === "application/x-dtbncx+xml");
  const xml = ncx && (await text(ncx.href));
  if (!xml) return [];
  return tags(parseXml(xml), "navPoint").flatMap((p) => {
    const src = tags(p, "content")[0]?.getAttribute("src");
    const title = label(tags(p, "text")[0]);
    return src && title ? [{ title, href: resolve(src, ncx.href) }] : [];
  });
}

// ───────────── 一页 ─────────────

const VOID = "area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr";
const ENTITY = new Map<string, string>([["shy", ""], ["zwj", ""], ["zwnj", ""]]);
/** &nbsp; 这类 HTML 实体，XML 解析器不认，先换成字。软连字符去掉（服务端分句时也去掉，不然对不上） */
function entity(all: string, name: string): string {
  if (/^(amp|lt|gt|quot|apos)$/.test(name)) return all;
  let value = ENTITY.get(name);
  if (value == null) {
    value = new DOMParser().parseFromString(all, "text/html").body.textContent ?? "";
    ENTITY.set(name, value);
  }
  return value.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** XHTML 按 XML 解析；写得不规范的退回 HTML 解析，先把 <a/> 这种自闭合的写开（HTML 里它不会自己关上） */
function parsePage(source: string): Document {
  const s = source.replace(/&([A-Za-z][A-Za-z0-9]*);/g, entity);
  const xml = new DOMParser().parseFromString(s, "application/xhtml+xml");
  if (!xml.getElementsByTagName("parsererror").length && xml.getElementsByTagName("body").length) return xml;
  return new DOMParser().parseFromString(s.replace(new RegExp(`<(?!(?:${VOID})\\b)([A-Za-z][\\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)/>`, "gi"), "<$1$2></$1>"), "text/html");
}

const KEEP = new Set(
  ("a abbr address article aside b bdi bdo blockquote br caption center cite code col colgroup dd del dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i " +
    "img ins kbd li main mark ol p pre q rp rt ruby s samp section small span strong sub sup table tbody td tfoot th thead tr u ul var wbr").split(" "),
);
const DROP = new Set("head script style title template noscript iframe object embed audio video form input button select textarea math link meta base".split(" "));
const ATTRS = ["dir", "lang", "colspan", "rowspan", "start"];
/** 脚注、页码、注释链接：不朗读，分句时要跳过（和服务端 paragraphsOf 一样） */
const QUIET = /\b(footnote|endnote|rearnote|pagebreak|noteref)\b/i;

/** Project Gutenberg 加在书前后的声明和许可证：照样显示，不朗读 */
const PG = /^pg-(header|footer)$/;

/** 白名单重建。链接：书里的放进 data-href（点了由阅读器跳），外面的新标签页打开；锚点放进 data-id，不占用页面的 id */
function clean(doc: Document, href: string, image: (href: string) => Promise<string | null>): DocumentFragment {
  const out = document.createDocumentFragment();
  const img = (src: string | null, alt: string) => {
    if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src)) return null;
    const el = document.createElement("img");
    el.alt = alt;
    void image(resolve(src, href)).then((url) => (url ? (el.src = url) : el.remove()));
    return el;
  };
  const copy = (from: Node, to: Node) => {
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
        to.appendChild(document.createTextNode(node.nodeValue ?? ""));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const e = node as Element;
      const name = e.localName.toLowerCase();
      if (DROP.has(name)) continue;
      if (name === "svg") {
        // 封面常见的写法：<svg><image xlink:href="cover.jpg"/></svg>
        const pic = tags(e, "image")[0];
        const el = pic && img(pic.getAttribute("href") ?? pic.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? pic.getAttribute("xlink:href"), "");
        if (el) to.appendChild(el);
        continue;
      }
      if (name === "img") {
        const el = img(e.getAttribute("src"), e.getAttribute("alt") ?? "");
        if (el) to.appendChild(el);
        continue;
      }
      const el = document.createElement(KEEP.has(name) ? name : "span");
      for (const a of ATTRS) {
        const v = e.getAttribute(a);
        if (v != null) el.setAttribute(a, v);
      }
      const id = e.getAttribute("id") ?? (name === "a" ? e.getAttribute("name") : null);
      if (id) el.dataset.id = id;
      if (QUIET.test(e.getAttribute("epub:type") ?? e.getAttributeNS("http://www.idpf.org/2007/ops", "type") ?? "") || PG.test(id ?? "")) el.dataset.quiet = "";
      const link = name === "a" ? e.getAttribute("href") : null;
      if (link && /^(?!data:|javascript:|vbscript:)[a-z][a-z0-9+.-]*:/i.test(link.trim())) {
        el.setAttribute("href", safeHref(link));
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      } else if (link && !/^\s*[a-z][a-z0-9+.-]*:/i.test(link)) {
        const hash = link.indexOf("#");
        el.dataset.href = hash === 0 ? href : resolve(link, href);
        if (hash >= 0) el.dataset.anchor = decode(link.slice(hash + 1));
        el.setAttribute("role", "link");
        el.tabIndex = 0;
      }
      copy(e, el);
      to.appendChild(el);
    }
  };
  copy(doc.body ?? doc.documentElement, out);
  return out;
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
