// 阅读页：作品里的 PDF、Markdown（讲义、电子书章节）
import { Link } from "wouter";
import { IconBack } from "../../../admin/src/ui/icons";
import { Empty } from "../../../admin/src/ui/kit";
import { t } from "../i18n";
import { useWork } from "../queries";
import { DocView } from "../reader/DocView";
import { IconDownload } from "../ui/icons";

export function ReadPage({ workId, assetId }: { workId: string; assetId: string }) {
  const q = useWork(workId);
  const episode = q.data?.episodes.find((e) => e.assets.some((a) => a.id === assetId));
  const asset = episode?.assets.find((a) => a.id === assetId);
  if (q.isPending) return <div className="h-[60vh]" aria-busy />;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link href={`/works/${workId}`} className="flex min-w-0 items-center gap-1 text-sm text-muted hover:text-ink">
          <IconBack size={16} className="shrink-0" />
          <span className="truncate">{q.data?.title ?? t("作品")}</span>
        </Link>
        {asset && (
          <>
            <h1 className="min-w-0 flex-1 truncate font-serif text-[20px] tracking-[0.04em]">
              {[episode!.title, asset.title && asset.title !== episode!.title ? asset.title : null].filter(Boolean).join(" · ")}
            </h1>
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
      {asset ? <DocView asset={asset} className="h-[calc(100vh-170px)] min-h-[420px]" /> : <Empty>{t("这个文件不存在，可能已被移除")}</Empty>}
    </div>
  );
}
