// 阅读页：作品里的 PDF、Markdown、TXT（讲义、电子书章节）、图片
import { Link } from "wouter";
import { IconBack } from "../../../admin/src/ui/icons";
import { Empty } from "../../../admin/src/ui/kit";
import { ApiError } from "../api";
import { t } from "../i18n";
import { useWork } from "../queries";
import { DocView } from "../reader/DocView";
import { EpubReader } from "../reader/EpubReader";
import { LoadError } from "../ui/LoadError";
import { IconDownload } from "../ui/icons";

export function ReadPage({ workId, assetId }: { workId: string; assetId: string }) {
  const q = useWork(workId);
  const episode = q.data?.episodes.find((e) => e.assets.some((a) => a.id === assetId));
  const asset = episode?.assets.find((a) => a.id === assetId);
  if (q.isPending) return <div className="h-[60vh]" aria-busy />;
  // 没拉到数据（断网、服务端出错）不等于文件不存在：说明原因、给重试。有上次的数据就照常打开
  if (q.data && asset?.isBook && asset.mediaType === "epub") return <EpubReader work={q.data} asset={asset} />;
  // 属于整部作品的（电子书、附件）不写集名：它在哪个容器里没有意义
  const heading = asset && [asset.scope === "work" ? (asset.title ?? asset.fileName) : episode!.title, asset.scope !== "work" && asset.title && asset.title !== episode!.title ? asset.title : null].filter(Boolean).join(" · ");
  const failed = !q.data && q.error && !(q.error instanceof ApiError && q.error.status === 404) ? q.error : null;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link href={`/works/${workId}`} className="flex min-w-0 items-center gap-1 text-sm text-muted hover:text-ink">
          <IconBack size={16} className="shrink-0" />
          <span className="truncate">{q.data?.title ?? t("作品")}</span>
        </Link>
        {asset && (
          <>
            <h1 className="min-w-0 flex-1 truncate font-serif text-[20px] tracking-[0.04em]">{heading}</h1>
            {asset.mediaType === "pdf" && (
              <a href={asset.streamUrl} target="_blank" rel="noopener" className="text-sm text-amber-text hover:underline">
                {t("新标签页打开")}
              </a>
            )}
            <a href={asset.downloadUrl} className="flex items-center gap-1.5 text-sm text-muted hover:text-ink">
              <IconDownload size={16} />
              {t("下载")}
            </a>
          </>
        )}
      </div>
      {failed ? (
        <LoadError error={failed} onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : asset ? (
        <DocView asset={asset} className="h-[calc(100vh-170px)] min-h-[420px]" />
      ) : (
        <Empty>{t("这个文件不存在，可能已被移除")}</Empty>
      )}
    </div>
  );
}
