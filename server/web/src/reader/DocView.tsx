// 文档阅读：PDF 用浏览器自带的阅读器（同源 iframe），Markdown 在页面里排版。
// 第一版不记阅读位置；EPUB 以后再做
import { useQuery } from "@tanstack/react-query";
import { Marked } from "marked";
import { cx } from "../../../admin/src/ui/kit";
import { t } from "../i18n";
import type { Asset } from "../types";
import { safeHref } from "./safeHref";

/** 能在网页里打开的文档 */
export const isReadable = (a: Asset) => a.mediaType === "pdf" || a.mediaType === "markdown";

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
  if (asset.mediaType === "pdf") {
    return <iframe title={asset.title ?? asset.fileName} src={asset.streamUrl} className={cx("w-full rounded-[14px] border border-line bg-surface", className)} />;
  }
  return <MarkdownView asset={asset} className={className} />;
}

function MarkdownView({ asset, className }: { asset: Asset; className?: string }) {
  const q = useQuery({
    queryKey: ["markdown", asset.id, asset.fileSize],
    queryFn: async () => {
      const res = await fetch(asset.streamUrl, { credentials: "same-origin" });
      if (!res.ok) throw new Error(t("请求失败（{status}）", { status: res.status }));
      return marked.parse(await res.text()) as string;
    },
    staleTime: Infinity,
  });
  return (
    <div className={cx("overflow-y-auto rounded-[14px] border border-line bg-surface px-6 py-8 sm:px-10", className)}>
      {q.isPending ? (
        <p className="text-sm text-muted">{t("正在打开…")}</p>
      ) : q.error ? (
        <p className="text-sm text-danger">{q.error.message}</p>
      ) : (
        // 已经转义过原始 HTML，只剩 marked 生成的标签
        <article className="md-doc mx-auto max-w-[68ch]" dangerouslySetInnerHTML={{ __html: q.data }} />
      )}
    </div>
  );
}
