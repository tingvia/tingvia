// 作品详情：封面、简介、听 / 看书、有声书转换进度、附件、目录、同系列
import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { IconBack } from "../../../admin/src/ui/icons";
import { Badge, Button, cx, Empty } from "../../../admin/src/ui/kit";
import { Cover } from "../../../admin/src/ui/Cover";
import { ApiError } from "../api";
import { byline, fmtDur, fmtSize, fmtTotal, KIND_LABEL, MEDIA_LABEL } from "../format";
import { t } from "../i18n";
import { bookOf, chapterOfReading, chapterOnAir, chaptersOf, contentsRows, episodeDocuments, hasOwnRecording, isGenerated, items, mediaAssets, workAttachments } from "../listenRead/structure";
import { useWork, useWorks } from "../queries";
import type { Asset, BookChapter, Conversion, Episode, WorkDetail, WorkSummary } from "../types";
import { openingListenTarget, type Reading } from "../listenRead/convert";
import { timelineSoon } from "../listenRead/timelines";
import type { Progress } from "../player/progressRule";
import { Equalizer } from "../ui/Equalizer";
import { IconBook, IconDoc, IconDownload, IconPlay } from "../ui/icons";
import { useProgress, useReading } from "../player/progress";
import { firstPlayable, resumeWork } from "../player/resume";
import { canPlay, setExpanded, toggleEpisode, usePlayer } from "../player/store";
import { isReadable, isViewable } from "../reader/DocView";
import { canRead, readPath } from "../reader/path";
import { LoadError } from "../ui/LoadError";
import { WorkCard } from "../ui/WorkCard";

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
  const episodes = items(work);
  const chapters = chaptersOf(work);
  const rows = contentsRows(work);
  const attachments = workAttachments(work);
  // 目录按电子书的章列出来的（只有电子书，或者有声书是用它转的）：数章，不数集
  const byChapter = rows.some((r) => r.chapter != null);
  const total = episodes.reduce((s, e) => s + (e.duration ?? 0), 0);
  // 还没转完：时长只是转好的那几章的，不能让人以为整本就这么长
  const unfinished = isGenerated(work) && chapters.some((c) => c.state !== "ready");
  // 音频、视频混在一起的作品才在每集后面标类型，全是音频就不用每行都写一遍
  const mixed = new Set(episodes.flatMap((e) => mediaAssets(e).map((a) => a.mediaType))).size > 1;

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
          <p className="text-[15px] text-muted">{[byline(work), voiceOf(work)].filter(Boolean).join(" · ")}</p>
          <p className="text-sm text-faint">
            {[byChapter ? t("{n} 章", { n: chapters.length }) : work.itemCount > 0 && t("{n} 集", { n: work.itemCount }), total > 0 && (unfinished ? t("已转好 {duration}", { duration: fmtTotal(total) }) : fmtTotal(total)), work.seriesName && seriesLabel(work)].filter(Boolean).join(" · ")}
          </p>
          <Actions work={work} />
          {work.conversion && <ConversionCard conversion={work.conversion} chapters={chapters} />}
          {work.description && <p className="mt-2 max-w-[68ch] text-[15px] leading-[1.85] whitespace-pre-line text-ink-2">{work.description}</p>}
        </div>
      </header>

      {attachments.length > 0 && (
        <section className="flex flex-col gap-4">
          <Heading>{t("附件")}</Heading>
          <div className="flex flex-wrap gap-2">
            {attachments.map((a) => (
              <AttachmentLink key={a.id} workId={work.id} asset={a} />
            ))}
          </div>
        </section>
      )}

      {(rows.length > 0 || (!bookOf(work) && attachments.length === 0)) && (
        <section className="flex flex-col gap-4">
          <Heading>{t("目录")}</Heading>
          {rows.length === 0 ? (
            <Empty>{t("这部作品还没有内容")}</Empty>
          ) : (
            <ol className="stagger flex flex-col divide-y divide-line-soft rounded-[14px] border border-line bg-surface/80">
              {rows.map((r) =>
                r.episode ? (
                  <EpisodeRow key={r.episode.id} work={work} episode={r.episode} number={r.number} showKind={mixed} />
                ) : (
                  <ChapterRow key={`chapter-${r.chapter}`} work={work} chapter={r.chapter!} number={r.number} />
                ),
              )}
            </ol>
          )}
        </section>
      )}

      {series.length > 1 && (
        <section className="flex flex-col gap-5">
          <Heading>{t("同系列")}</Heading>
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

function Heading({ children }: { children: ReactNode }) {
  return <h2 className="ink-title border-b border-line pb-2.5 font-serif text-[24px] leading-none tracking-[0.08em]">{children}</h2>;
}

/** 合成的声音叫什么：小岚（AI 合成） */
function voiceOf(work: WorkDetail): string | null {
  const voice = items(work).flatMap((e) => e.assets).find((a) => a.aiGenerated)?.voice ?? work.conversion?.voice;
  return voice ? t("{voice}（AI 合成）", { voice }) : null;
}

/** 点继续收听时，会不会换到看到的地方。有自己录音的：要对得到录音里的某一句才换，得取来逐句时间才知道 */
function useListeningMoves(work: WorkDetail, progress: Progress | undefined, reading: Reading | undefined): boolean {
  const own = hasOwnRecording(work);
  const [moves, setMoves] = useState(false);
  useEffect(() => {
    if (!own) return;
    let gone = false;
    setMoves(false);
    void openingListenTarget(work, progress, reading, timelineSoon).then((to) => !gone && setMoves(to != null));
    return () => {
      gone = true;
    };
  }, [own, work, progress?.updatedAt, reading?.updatedAt]);
  return own ? moves : isGenerated(work);
}

/**
 * 听、看书两个按钮。听过就「继续收听」，正在放这部就打开播放页；没有能放的声音时，看书是主要的那个。
 * 下面一行说明听和看从哪接着
 */
function Actions({ work }: { work: WorkDetail }) {
  const [, navigate] = useLocation();
  const progress = useProgress(work.id);
  const book = bookOf(work);
  const reading = useReading(book?.id);
  const current = usePlayer((s) => s.work?.id === work.id);
  const first = firstPlayable(work);
  const readable = canRead(work);
  const moves = useListeningMoves(work, progress, reading);
  if (!first && !book) return null;
  const resume = progress && !progress.finished ? items(work).find((e) => e.id === progress.episodeId) : undefined;
  const readChapter = reading && chapterOfReading(work, reading);
  const readLater = reading != null && reading.updatedAt > (progress?.updatedAt ?? 0);
  // 看得比听得新：听也从看到的地方接着
  const readNewer = moves && readLater && readChapter != null;
  let label = t("播放");
  if (current) label = t("打开播放页");
  else if (resume && !readNewer) label = progress!.awaiting ? t("继续收听") : t("继续收听：{title} {time}", { title: resume.title, time: fmtDur(progress!.position) });
  else if (resume) label = t("继续收听");
  else if (progress?.finished) label = t("重新收听");
  const heard = resume && !readLater && chapterOnAir(work, resume.id, progress!.position) != null ? resume : undefined;
  const hint =
    !first || !readable || book?.mediaType !== "epub"
      ? null
      : readNewer
        ? t("看到「{title}」，听也从这里接着", { title: chaptersOf(work)[readChapter!]!.title })
        : !current && heard && !progress!.awaiting && progress!.position > 1
          ? t("听到「{title}」{time}，看书也从这里接着", { title: heard.title, time: fmtDur(progress!.position) })
          : null;
  return (
    <div className="mt-2 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-3">
        {first && (
          <Button variant="primary" icon={<IconPlay size={18} />} className="max-w-full" onClick={() => void (current ? setExpanded(true) : resumeWork(work))}>
            <span className="truncate">{label}</span>
          </Button>
        )}
        {readable && (
          <Button variant={first ? "outline" : "primary"} icon={<IconBook size={18} />} onClick={() => navigate(readPath(work))}>
            {!first && reading ? t("继续看书") : t("看书")}
          </Button>
        )}
        {/* 网页里打不开的电子书（Word）：下载 */}
        {book && !readable && <AttachmentLink workId={work.id} asset={book} />}
      </div>
      {hint && <p className="text-[13px] text-muted">{hint}</p>}
    </div>
  );
}

/** 电子书正在转成有声书：一章一格，转到哪、谁在转、还要多久 */
function ConversionCard({ conversion: c, chapters }: { conversion: Conversion; chapters: BookChapter[] }) {
  const eta = c.etaSeconds != null ? fmtTotal(c.etaSeconds) : null;
  const running = eta ? t("「{worker}」在转，全部好大约还要 {time}", { worker: c.worker, time: eta }) : t("「{worker}」在转", { worker: c.worker });
  const text: Partial<Record<string, string>> = {
    queued: t("排队中，轮到了就开始"),
    paused: t("已经暂停，转好的章照常能听"),
    offline: t("连不上「{worker}」，它连回来会自动接着转", { worker: c.worker }),
    error: t("出了问题停下了，管理员可以在后台继续，转好的章照常能听"),
  };
  // 章太多一格一章画不下，画成一条
  const cells = chapters.length > 0 && chapters.length <= 60;
  return (
    <div role="group" aria-label={t("正在转成有声书")} className="mt-2 flex w-full flex-col sm:w-[440px] gap-2.5 rounded-[14px] border border-line bg-surface/80 px-4 py-3.5">
      <div className="flex items-baseline justify-between gap-4 text-[15px]">
        <span className="font-semibold">{t("正在转成有声书")}</span>
        <span className="shrink-0 font-semibold text-amber-text tabular-nums">{t("{done} / {total} 章", { done: c.done, total: c.total })}</span>
      </div>
      {cells ? (
        <div aria-hidden className="flex gap-1">
          {chapters.map((ch, i) => (
            <span key={i} className={cx("h-1.5 min-w-0 flex-1 rounded-full", ch.state === "ready" ? "bg-amber" : ch.state === "working" ? "animate-pulse bg-amber/50" : "bg-track")} />
          ))}
        </div>
      ) : (
        <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-track">
          <div className="h-full rounded-full bg-amber" style={{ width: `${c.total ? (c.done / c.total) * 100 : 0}%` }} />
        </div>
      )}
      {/* 不认识的状态按正在转显示 */}
      <p className="text-[13px] text-muted">{text[c.status] ?? running}</p>
    </div>
  );
}

/** 一分钟大约读多少字：中文按字，其他按字符 */
const READ_PER_MINUTE = { zh: 400, other: 1100 };

/** 电子书里还没有声音的一章：点了去看文字 */
function ChapterRow({ work, chapter, number }: { work: WorkDetail; chapter: number; number: number }) {
  const c = chaptersOf(work)[chapter]!;
  const reading = useReading(bookOf(work)?.id);
  const here = reading != null && chapterOfReading(work, reading) === chapter;
  const minutes = Math.max(1, Math.round(c.chars / (/\p{Script=Han}/u.test(c.title + work.title) ? READ_PER_MINUTE.zh : READ_PER_MINUTE.other)));
  const note =
    c.state === "working" ? t("正在转 · 可以先看文字") : c.state === "waiting" || isGenerated(work) ? t("还没有声音 · 可以先看文字") : t("约 {n} 分钟读完", { n: minutes });
  return (
    <li className={cx("flex items-center gap-4 px-4 py-3.5 transition-colors duration-300 sm:px-5", here ? "bg-amber-wash" : "hover:bg-sunken/50")}>
      <span className={cx("w-8 shrink-0 text-right font-serif text-[15px] tabular-nums", here ? "text-amber-text" : "text-faint")}>{number}</span>
      <Link href={readPath(work, chapter)} className="group flex min-w-0 flex-1 flex-col">
        <span className={cx("truncate text-[15px] group-hover:text-amber-text", here ? "font-semibold text-amber-text" : "text-ink")}>{c.title}</span>
        <span className="text-[13px] text-muted">{note}</span>
      </Link>
      {here && <Badge tone="soon">{t("看到这里")}</Badge>}
    </li>
  );
}

function EpisodeRow({ work, episode, number, showKind }: { work: WorkDetail; episode: Episode; number: number; showKind: boolean }) {
  const media = mediaAssets(episode);
  const docs = episodeDocuments(episode);
  const active = usePlayer((s) => s.episode?.id === episode.id && s.work?.id === work.id);
  const playing = usePlayer((s) => s.playing);
  const progress = useProgress(work.id);
  const resumeHere = !active && progress && !progress.finished && !progress.awaiting && progress.episodeId === episode.id && progress.position > 1;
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
          {active && playing ? <Equalizer /> : number}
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
          {media.some((a) => a.aiGenerated) && <Badge>{t("AI 合成")}</Badge>}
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
