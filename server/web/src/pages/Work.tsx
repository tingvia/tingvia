// 作品详情：封面、简介、系列、选集、讲义附件
import { Link } from "wouter";
import { IconBack } from "../../../admin/src/ui/icons";
import { Badge, Button, cx, Empty } from "../../../admin/src/ui/kit";
import { Cover } from "../../../admin/src/ui/Cover";
import { ApiError } from "../api";
import { byline, fmtDur, fmtSize, fmtTotal, KIND_LABEL, MEDIA_LABEL } from "../format";
import { t } from "../i18n";
import { useWork, useWorks } from "../queries";
import type { Asset, Episode, WorkDetail, WorkSummary } from "../types";
import { IconDoc, IconDownload, IconPlay } from "../ui/icons";
import { useProgress } from "../player/progress";
import { canPlay, mediaAssets, playEpisode, setExpanded, toggleEpisode, usePlayer } from "../player/store";
import { isReadable, isViewable } from "../reader/DocView";
import { LoadError } from "../ui/LoadError";
import { WorkCard } from "../ui/WorkCard";

const PLAYABLE = new Set(["audio", "video"]);

export function WorkPage({ id }: { id: string }) {
  const q = useWork(id);
  const works = useWorks().data;
  if (q.isPending) return <WorkSkeleton />;
  const gone = q.error instanceof ApiError && q.error.status === 404;
  // 后台刷新失败（断网）但手里有上次的数据：照常显示。只有服务端明确说没有这部作品，或者一次都没拉到，才换成提示
  if (gone || !q.data) {
    return (
      <div className="flex flex-col gap-6">
        <BackLink />
        {gone || !q.error ? <Empty art="empty-works">{t("这部作品不存在，可能已被移除")}</Empty> : <LoadError error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      </div>
    );
  }
  const work = q.data;
  const series = work.seriesName
    ? (works ?? []).filter((w) => w.seriesName === work.seriesName).sort((a, b) => (a.seriesIndex ?? 1e9) - (b.seriesIndex ?? 1e9) || a.title.localeCompare(b.title))
    : [];
  const total = work.episodes.reduce((s, e) => s + (e.duration ?? 0), 0);
  // 音频、视频混在一起的作品才在每集后面标类型，全是音频就不用每行都写一遍
  const mixed = new Set(work.episodes.flatMap((e) => mediaAssets(e).map((a) => a.mediaType))).size > 1;

  return (
    <div className="flex flex-col gap-10">
      <BackLink />
      <header className="relative isolate flex flex-col gap-7 sm:flex-row sm:items-start sm:gap-10">
        {/* 书封的颜色虚化成一片晕染铺在页头后面，往下渐隐进纸面 */}
        <div aria-hidden className="cover-wash pointer-events-none absolute -inset-x-4 -top-24 -z-10 h-[460px] overflow-hidden sm:-inset-x-8">
          {work.coverUrl ? (
            <img src={work.coverUrl} alt="" className="size-full scale-125 object-cover opacity-30 blur-3xl saturate-150" />
          ) : (
            // 没有封面图（生成的书封）：一片淡淡的琥珀光
            <div className="warm-wash size-full" />
          )}
        </div>
        <div data-cover-hero className="w-[180px] shrink-0 self-center sm:w-[220px] sm:self-start">
          <Cover work={work} src={work.coverUrl} size="lg" shape="book" />
        </div>
        <div className="enter flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="soon">{t(KIND_LABEL[work.kind])}</Badge>
            {work.tags.slice(0, 6).map((tag) => (
              <Badge key={tag}>{tag}</Badge>
            ))}
          </div>
          <h1 className="ink-title font-serif text-[34px] leading-tight tracking-[0.04em] sm:text-[40px]">{work.title}</h1>
          {work.subtitle && <p className="font-serif text-lg text-ink-2">{work.subtitle}</p>}
          <p className="text-[15px] text-muted">{byline(work)}</p>
          <p className="text-sm text-faint">
            {[t("{n} 集", { n: work.episodes.length }), total > 0 && fmtTotal(total), work.seriesName && seriesLabel(work)].filter(Boolean).join(" · ")}
          </p>
          <PlayAction work={work} />
          {work.description && <p className="mt-2 max-w-[68ch] text-[15px] leading-[1.85] whitespace-pre-line text-ink-2">{work.description}</p>}
        </div>
      </header>

      <section className="flex flex-col gap-4">
        <h2 className="ink-title border-b border-line pb-2.5 font-serif text-[24px] leading-none tracking-[0.08em]">{t("选集")}</h2>
        {work.episodes.length === 0 ? (
          <Empty>{t("这部作品还没有内容")}</Empty>
        ) : (
          <ol className="stagger flex flex-col divide-y divide-line-soft rounded-[14px] border border-line bg-surface/80">
            {work.episodes.map((e) => (
              <EpisodeRow key={e.id} work={work} episode={e} showKind={mixed} />
            ))}
          </ol>
        )}
      </section>

      {series.length > 1 && (
        <section className="flex flex-col gap-5">
          <h2 className="ink-title border-b border-line pb-2.5 font-serif text-[24px] leading-none tracking-[0.08em]">{t("同系列")}</h2>
          <div className="-mx-4 flex gap-5 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
            {series.map((w) => (
              <div key={w.id} className={w.id === work.id ? "w-[130px] shrink-0 opacity-50" : "w-[130px] shrink-0"}>
                <WorkCard work={w} note={w.seriesIndex != null ? t("第 {n} 部", { n: w.seriesIndex }) : undefined} />
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

const seriesLabel = (w: WorkDetail | WorkSummary) =>
  w.seriesIndex != null ? t("{series} 第 {n} 部", { series: w.seriesName!, n: w.seriesIndex }) : t("{series} 系列", { series: w.seriesName! });

/** 详情还没拉到（没预取、网慢）：书封和几行字的占位 */
function WorkSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-10">
      <BackLink />
      <div className="flex flex-col gap-7 sm:flex-row sm:gap-10">
        <div className="skeleton aspect-[2/3] w-[180px] shrink-0 self-center rounded-[2px_5px_5px_2px] sm:w-[220px] sm:self-start" />
        <div className="flex flex-1 flex-col gap-4 pt-2">
          <div className="skeleton h-5 w-20 rounded-full" />
          <div className="skeleton h-10 w-2/3 max-w-[360px] rounded-lg" />
          <div className="skeleton h-4 w-40 rounded" />
          <div className="skeleton mt-3 h-11 w-36 rounded-[10px]" />
        </div>
      </div>
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/works" className="group flex items-center gap-1 self-start text-sm text-muted hover:text-ink">
      <IconBack size={16} className="transition-transform duration-300 group-hover:-translate-x-0.5" />
      {t("作品")}
    </Link>
  );
}

/** 播放按钮：听过就「继续收听」，正在放这部就打开播放页 */
function PlayAction({ work }: { work: WorkDetail }) {
  const progress = useProgress(work.id);
  const current = usePlayer((s) => s.work?.id === work.id);
  const first = work.episodes.find((e) => mediaAssets(e).some(canPlay));
  if (!first) return null;
  const resume = progress && !progress.finished ? work.episodes.find((e) => e.id === progress.episodeId) : undefined;
  let label = t("播放");
  if (current) label = t("打开播放页");
  else if (resume) label = t("继续收听：{title} {time}", { title: resume.title, time: fmtDur(progress!.position) });
  else if (progress?.finished) label = t("重新收听");
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3">
      <Button
        variant="primary"
        icon={<IconPlay size={18} />}
        className="max-w-full"
        onClick={() => (current ? setExpanded(true) : playEpisode(work, (resume ?? first).id, resume ? {} : { at: 0 }))}
      >
        <span className="truncate">{label}</span>
      </Button>
    </div>
  );
}

function EpisodeRow({ work, episode, showKind }: { work: WorkDetail; episode: Episode; showKind: boolean }) {
  const media = mediaAssets(episode);
  // 字幕是播放时用的，不当讲义列出来
  const docs = episode.assets.filter((a) => a.mediaType !== "subtitle" && (a.role === "attachment" || !PLAYABLE.has(a.mediaType)));
  const active = usePlayer((s) => s.episode?.id === episode.id && s.work?.id === work.id);
  const playing = usePlayer((s) => s.playing);
  const progress = useProgress(work.id);
  const resumeHere = !active && progress && !progress.finished && progress.episodeId === episode.id && progress.position > 1;
  const kinds = [...new Set(media.map((a) => a.mediaType))];
  // 有音视频但浏览器一个都放不了（mkv、ape、wma…）：提示去 App，给下载链接
  const unsupported = media.length > 0 && !media.some(canPlay);
  // 没有音视频的集（电子书章节）：点标题打开第一份能读的文档
  const readable = media.length === 0 ? docs.find(isReadable) : undefined;
  // 整集只有 Word 文档：网页里看不了，提示去 App 或下载
  const word = media.length === 0 && !readable ? docs.find((a) => a.mediaType === "docx") : undefined;
  const play = () => toggleEpisode(work, episode.id);
  return (
    <li className={cx("flex flex-col gap-2 px-4 py-3.5 transition-colors duration-300 sm:px-5", active ? "bg-amber-wash" : "hover:bg-sunken/50")}>
      <div className="flex items-center gap-4">
        <span className={cx("w-8 shrink-0 text-right font-serif text-[15px] tabular-nums", active ? "text-amber-text" : "text-faint")}>
          {active && playing ? <Equalizer /> : episode.index}
        </span>
        {media.length > 0 && !unsupported ? (
          <button type="button" onClick={play} className="group flex min-w-0 flex-1 flex-col text-left">
            <span className={cx("truncate text-[15px] group-hover:text-amber-text", active ? "font-semibold text-amber-text" : "text-ink")}>{episode.title}</span>
            {resumeHere ? (
              <span className="text-[13px] text-amber-text">{t("上次听到 {time}", { time: fmtDur(progress.position) })}</span>
            ) : (
              episode.description && <span className="line-clamp-1 text-[13px] text-muted">{episode.description}</span>
            )}
          </button>
        ) : readable ? (
          <Link href={`/works/${work.id}/read/${readable.id}`} className="group flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[15px] text-ink group-hover:text-amber-text">{episode.title}</span>
            {episode.description && <span className="line-clamp-1 text-[13px] text-muted">{episode.description}</span>}
          </Link>
        ) : (
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[15px] text-ink">{episode.title}</span>
            {unsupported ? (
              <span className="text-[13px] text-muted">{t("浏览器放不了这个格式，请在 App 中播放")}</span>
            ) : word ? (
              <span className="text-[13px] text-muted">{t("网页里打不开 Word 文档，请在 App 中阅读，或下载后打开")}</span>
            ) : (
              episode.description && <span className="line-clamp-1 text-[13px] text-muted">{episode.description}</span>
            )}
          </div>
        )}
        <div className="flex shrink-0 items-center gap-2">
          <span className={cx("hidden gap-2", showKind && "sm:flex")}>
            {kinds.map((k) => (
              <Badge key={k}>{t(MEDIA_LABEL[k])}</Badge>
            ))}
          </span>
          {unsupported ? (
            <a href={media[0]!.downloadUrl} className="flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[13px] text-ink-2 transition hover:bg-sunken">
              <IconDownload size={15} />
              {t("下载")}
            </a>
          ) : (
            episode.duration != null && <span className="w-16 text-right text-[13px] text-muted tabular-nums">{fmtDur(episode.duration)}</span>
          )}
        </div>
      </div>
      {docs.length > 0 && (
        <div className="flex flex-wrap gap-2 pl-12">
          {docs.map((a) => (
            <AttachmentLink key={a.id} workId={work.id} asset={a} />
          ))}
        </div>
      )}
    </li>
  );
}

/** 正在播放：三根跳动的小竖条 */
function Equalizer() {
  return (
    <span aria-label={t("正在播放")} role="img" className="inline-flex h-3.5 items-end justify-end gap-[2px]">
      {[0, 0.2, 0.4].map((d) => (
        <span key={d} className="w-[3px] animate-[eq_0.9s_ease-in-out_infinite] rounded-full bg-amber" style={{ animationDelay: `${d}s`, height: "100%" }} />
      ))}
    </span>
  );
}

/** 讲义等附件：PDF、Markdown、TXT、图片在阅读页打开（桌面版的窗口里也能看，不用另开标签页），其他的下载 */
function AttachmentLink({ workId, asset }: { workId: string; asset: Asset }) {
  const className = "flex h-8 max-w-full items-center gap-1.5 rounded-lg border border-line px-2.5 text-[13px] text-ink-2 transition hover:border-gilt/50 hover:bg-amber-wash";
  const body = (
    <>
      <IconDoc size={15} className="shrink-0 text-amber-text" />
      <span className="truncate">{asset.title ?? asset.fileName}</span>
      <span className="shrink-0 text-faint">{fmtSize(asset.fileSize)}</span>
    </>
  );
  if (isViewable(asset))
    return (
      <Link href={`/works/${workId}/read/${asset.id}`} className={className}>
        {body}
      </Link>
    );
  return (
    <a href={asset.downloadUrl} className={className}>
      {body}
    </a>
  );
}
