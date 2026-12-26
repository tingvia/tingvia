// 文档阅读：PDF 用浏览器自带的阅读器（同源 iframe），Markdown 在页面里排版，TXT 原样显示，图片直接显示。
// 不记阅读位置。整部作品的电子书是 EPUB 时在 EpubReader.tsx 里看
import { useQuery } from "@tanstack/react-query";
import { Marked } from "marked";
import { cx, Empty } from "../../../admin/src/ui/kit";
import { ApiError, notifyUnauthorized } from "../api";
import { t } from "../i18n";
import type { Asset } from "../types";
import { LoadError } from "../ui/LoadError";
import { decodeText } from "./decodeText";
import { safeHref } from "./safeHref";

/** 能在网页里打开的文档 */
export const isReadable = (a: Asset) => a.mediaType === "pdf" || a.mediaType === "markdown" || a.mediaType === "text";
/** 能在阅读页里看的附件：文档，加上图片（图片不当讲义并排、也不当电子书章节） */
export const isViewable = (a: Asset) => isReadable(a) || a.mediaType === "image";

// 引号写成 \u 转义：词条检查的源码扫描不认正则字面量，裸引号会被当成字符串开头
const escapeHtml = (s: string) => s.replace(/[&<>\u0022\u0027]/g, (c) => `&#${c.charCodeAt(0)};`);
// Markdown 里的原始 HTML 一律当文字显示（文件来自媒体库，不让它往页面里塞标签）；外链新标签页打开
const marked = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }) => escapeHtml(text),
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      return `<a href="${escapeHtml(safeHref(href))}"${title ? ` title="${escapeHtml(title)}"` : ""} target="_blank" rel="noopener noreferrer">${inner}</a>`;
    },
    image: ({ href, title, text }) => (/^https?:/i.test(href) ? `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${title ? ` title="${escapeHtml(title)}"` : ""} loading="lazy">` : escapeHtml(text)),
  },
});

export function DocView({ asset, className }: { asset: Asset; className?: string }) {
  if (asset.mediaType === "markdown") return <MarkdownView asset={asset} className={className} />;
  if (asset.mediaType === "text") return <TextView asset={asset} className={className} />;
  // 直接输网址进来的：Word 等放进 iframe 只会触发下载，说清楚
  if (!isViewable(asset))
    return (
      <div className={cx(frame, "p-6", className)}>
        <Empty>{asset.mediaType === "docx" ? t("网页里打不开 Word 文档，请在 App 中阅读，或下载后打开") : t("网页里打不开这种文件，请下载后打开")}</Empty>
      </div>
    );
  return <FileView asset={asset} className={className} />;
}

/** 读文档失败时的说法：没登录回加入页，文件没了、连不上分开说 */
async function openDoc(asset: Asset, method: "GET" | "HEAD"): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(asset.streamUrl, { method, credentials: "same-origin" });
  } catch {
    throw new ApiError(t("连不上服务器，请检查网络"), 0);
  }
  if (res.status === 401) notifyUnauthorized();
  if (res.status === 404) throw new ApiError(t("这个文件不存在，可能已被移除"), 404);
  if (!res.ok) throw new ApiError(t("请求失败（{status}）", { status: res.status }), res.status);
  return res;
}

const frame = "rounded-[14px] border border-line bg-surface";

/** PDF、图片：交给浏览器显示。先问一下服务端，免得打不开时框里是一段 JSON 或浏览器的错误页 */
function FileView({ asset, className }: { asset: Asset; className?: string }) {
  const q = useQuery({ queryKey: ["doc", asset.id, asset.fileSize], queryFn: () => openDoc(asset, "HEAD").then(() => true) });
  const name = asset.title ?? asset.fileName;
  if (!q.data) return <div className={cx(frame, "p-6", className)}>{q.error ? <DocError q={q} /> : <p className="text-sm text-muted">{t("正在打开…")}</p>}</div>;
  if (asset.mediaType === "image")
    return (
      <div className={cx(frame, "grid place-items-center overflow-auto p-3", className)}>
        <img src={asset.streamUrl} alt={name} className="max-h-full max-w-full object-contain" />
      </div>
    );
  return <iframe title={name} src={asset.streamUrl} className={cx("w-full", frame, className)} />;
}

function DocError({ q }: { q: { error: Error | null; isFetching: boolean; refetch: () => unknown } }) {
  if (q.error instanceof ApiError && q.error.status === 404) return <Empty>{q.error.message}</Empty>;
  return <LoadError error={q.error!} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
}

function MarkdownView({ asset, className }: { asset: Asset; className?: string }) {
  const q = useQuery({
    queryKey: ["markdown", asset.id, asset.fileSize],
    queryFn: async () => marked.parse(await (await openDoc(asset, "GET")).text()) as string,
    staleTime: Infinity,
  });
  return (
    <div className={cx("overflow-y-auto px-6 py-8 sm:px-10", frame, className)}>
      {q.data !== undefined ? (
        // 已经转义过原始 HTML，只剩 marked 生成的标签
        <article className="md-doc mx-auto max-w-[68ch]" dangerouslySetInnerHTML={{ __html: q.data }} />
      ) : q.error ? (
        <DocError q={q} />
      ) : (
        <p className="text-sm text-muted">{t("正在打开…")}</p>
      )}
    </div>
  );
}

/** TXT：按内容认编码，当纯文字显示（React 自己转义），保留换行 */
function TextView({ asset, className }: { asset: Asset; className?: string }) {
  const q = useQuery({
    queryKey: ["text", asset.id, asset.fileSize],
    queryFn: async () => decodeText(await (await openDoc(asset, "GET")).arrayBuffer()),
    staleTime: Infinity,
  });
  return (
    <div className={cx("overflow-y-auto px-6 py-8 sm:px-10", frame, className)}>
      {q.data !== undefined ? (
        <article className="mx-auto max-w-[68ch] leading-[1.9] break-words whitespace-pre-wrap">{q.data}</article>
      ) : q.error ? (
        <DocError q={q} />
      ) : (
        <p className="text-sm text-muted">{t("正在打开…")}</p>
      )}
    </div>
  );
}
