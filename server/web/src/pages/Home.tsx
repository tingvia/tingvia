// 首页：公告、推荐（后台「首页运营」编辑）、最近更新
import { Link } from "wouter";
import { Empty } from "../../../admin/src/ui/kit";
import { IconMegaphone } from "../../../admin/src/ui/icons";
import { Cover } from "../../../admin/src/ui/Cover";
import { byline, fmtDay, fmtDur, fmtTotal } from "../format";
import { t } from "../i18n";
import { useHome, useWorks } from "../queries";
import type { Featured, Notice, WorkSummary } from "../types";
import { LoadError } from "../ui/LoadError";
import { Section, ShelfSkeleton } from "../ui/Section";
import { useProgressList, type Progress } from "../player/progress";
import { resumeTicket, resumeWork } from "../player/resume";
import { getPlayer, setExpanded, toggle } from "../player/store";
import { api } from "../api";
import type { WorkDetail } from "../types";
import { useQueryClient } from "@tanstack/react-query";
import { keys, usePrefetchWork } from "../queries";
import { IconPlay } from "../ui/icons";
import { shelfGrid, WorkCard } from "../ui/WorkCard";

const RECENT = 12;
const CONTINUE = 8;

/** 推荐、公告可以定时：还没到开始时间的先不显示（服务端会提前下发，方便 App 缓存） */
const started = (x: { startsAt: string | null }) => !x.startsAt || Date.parse(x.startsAt) <= Date.now();

export function HomePage() {
  const works = useWorks();
  const home = useHome().data;
  const byId = new Map((works.data ?? []).map((w) => [w.id, w]));
  const featured = (home?.featured ?? []).filter(started).flatMap((f) => (byId.has(f.workId) ? [{ f, w: byId.get(f.workId)! }] : []));
  const notices = (home?.notices ?? []).filter(started);
  const progress = useProgressList();
  const listening = progress.filter((p) => !p.finished && byId.has(p.workId)).slice(0, CONTINUE);
  const recent = [...(works.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RECENT);

  return (
    <div className="flex flex-col gap-12">
      {notices.length > 0 && (
        <div className="stagger flex flex-col gap-3">
          {notices.map((n) => (
            <NoticeCard key={n.id} notice={n} work={n.workId ? byId.get(n.workId) : undefined} />
          ))}
        </div>
      )}

      {listening.length > 0 && (
        <Section title={t("继续收听")} action={<span className="text-xs text-faint">{t("本浏览器")}</span>}>
          {/* 最近听的一部做成大卡片，其余的一排横着滑 */}
          <ContinueHero progress={listening[0]!} work={byId.get(listening[0]!.workId)!} />
          {listening.length > 1 && (
            <div className="stagger -mx-4 flex snap-x gap-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
              {listening.slice(1).map((p) => (
                <ContinueCard key={p.workId} progress={p} work={byId.get(p.workId)!} />
              ))}
            </div>
          )}
        </Section>
      )}

      {featured.length > 0 && (
        <Section title={t("推荐")}>
          <div className="stagger -mx-4 flex snap-x gap-5 overflow-x-auto px-4 pb-2 sm:mx-0 sm:grid sm:grid-cols-[repeat(auto-fill,minmax(320px,1fr))] sm:overflow-visible sm:px-0">
            {featured.map(({ f, w }) => (
              <FeaturedCard key={f.id} featured={f} work={w} />
            ))}
          </div>
        </Section>
      )}

      <Section
        title={t("最近更新")}
        action={
          <Link href="/works" className="text-sm text-amber-text hover:underline">
            {t("全部作品")}
          </Link>
        }
      >
        {works.isPending ? (
          <ShelfSkeleton />
        ) : works.isError && !works.data ? (
          // 拉取失败不是「还没有作品」：说明原因、给重试
          <LoadError error={works.error} onRetry={() => void works.refetch()} retrying={works.isFetching} />
        ) : recent.length === 0 ? (
          <Empty art="empty-works">{t("服务器上还没有作品。管理员在后台添加媒体库或上传之后，这里就会出现。")}</Empty>
        ) : (
          <div className={shelfGrid}>
            {recent.map((w) => (
              <WorkCard key={w.id} work={w} note={t("{date} 更新", { date: fmtDay(w.updatedAt) })} />
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}

function FeaturedCard({ featured, work }: { featured: Featured; work: WorkSummary }) {
  const prefetch = usePrefetchWork();
  return (
    <Link
      href={`/works/${work.id}`}
      data-cover-id={work.id}
      onPointerEnter={() => prefetch(work.id)}
      className="group flex w-[300px] shrink-0 snap-start gap-4 rounded-[14px] border border-line bg-surface/80 p-4 transition duration-300 hover:-translate-y-0.5 hover:border-gilt/50 hover:bg-surface hover:shadow-[0_18px_36px_-28px_rgb(26_25_22/0.55)] sm:w-auto"
    >
      <Cover work={work} src={work.coverUrl} size="sm" shape="book" className="book-lift w-[92px] shrink-0" />
      <div className="flex min-w-0 flex-col gap-1.5 py-1">
        <span className="line-clamp-2 font-serif text-[18px] leading-snug">{work.title}</span>
        <span className="truncate text-[13px] text-muted">{byline(work)}</span>
        {featured.blurb && <p className="mt-auto line-clamp-3 font-serif text-[14px] leading-relaxed text-ink-2">{t("「{blurb}」", { blurb: featured.blurb })}</p>}
      </div>
    </Link>
  );
}

function NoticeCard({ notice, work }: { notice: Notice; work?: WorkSummary }) {
  return (
    // 像一张夹在书里的便笺：烫金双细线框，左边一枚朱红小印
    <article className="gilt-frame relative flex gap-4 overflow-hidden rounded-[14px] bg-amber-wash px-5 py-4 sm:px-6 sm:py-5">
      <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-[8px] bg-seal text-on-seal shadow-[0_6px_14px_-8px_rgb(184_67_47/0.9)]">
        <IconMegaphone size={18} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h3 className="font-serif text-[17px] font-semibold">{notice.title}</h3>
          <time dateTime={notice.publishedAt} className="text-xs text-faint">
            {fmtDay(notice.publishedAt)}
          </time>
        </div>
        <p className="text-sm whitespace-pre-line text-ink-2">{notice.body}</p>
        {work && (
          <Link href={`/works/${work.id}`} className="mt-1 self-start text-sm font-semibold text-amber-text hover:underline">
            {t("去听《{title}》", { title: work.title })}
          </Link>
        )}
      </div>
    </article>
  );
}

/** 继续收听：书封 + 进度条，点一下从上次的位置接着放 */
function useResume(work: WorkSummary) {
  const qc = useQueryClient();
  return async () => {
    const wanted = resumeTicket();
    // 播放器里装着的就是它（听到哪、看到哪都跟上了）：接着放
    if (getPlayer().work?.id === work.id) {
      if (!getPlayer().playing) toggle();
      // 视频要看得见；停在没转好的章前面、放不了：播放页里写着原因
      const { asset, waitingFor, failed } = getPlayer();
      if (asset?.mediaType === "video" || waitingFor || failed) void setExpanded(true);
      return;
    }
    const detail = await qc.fetchQuery({ queryKey: keys.work(work.id), queryFn: () => api<WorkDetail>(`/works/${encodeURIComponent(work.id)}`) }).catch(() => null);
    if (detail) await resumeWork(detail, { wanted });
  };
}

const pctOf = (p: Progress) => (p.duration ? Math.min(100, (p.position / p.duration) * 100) : 0);

/** 最近听的一部：大书封、书名、进度和一个大播放键；背景是书封本身虚化后的颜色 */
function ContinueHero({ progress, work }: { progress: Progress; work: WorkSummary }) {
  const resume = useResume(work);
  const prefetch = usePrefetchWork();
  const pct = pctOf(progress);
  return (
    <div data-cover-id={work.id} className="enter relative isolate flex items-center gap-5 overflow-hidden rounded-[18px] border border-line bg-surface/80 p-4 sm:gap-7 sm:p-6">
      {work.coverUrl && <img src={work.coverUrl} alt="" aria-hidden className="absolute inset-0 -z-10 size-full scale-125 object-cover opacity-25 blur-3xl saturate-150" />}
      <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-r from-surface/40 via-surface/70 to-surface/90" />
      <Link href={`/works/${work.id}`} onPointerEnter={() => prefetch(work.id)} className="w-[84px] shrink-0 sm:w-[112px]">
        <Cover work={work} src={work.coverUrl} size="sm" shape="book" className="book-lift" />
      </Link>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="text-xs tracking-[0.12em] text-amber-text">{t("上次听到 {time}", { time: fmtDur(progress.position) })}</span>
        <Link href={`/works/${work.id}`} className="ink-title truncate font-serif text-[22px] leading-snug tracking-[0.04em] hover:text-amber-text sm:text-[28px]">
          {work.title}
        </Link>
        {byline(work) && <span className="truncate text-[13px] text-muted">{byline(work)}</span>}
        <div className="mt-2 flex items-center gap-3">
          <div aria-hidden className="h-1.5 max-w-[360px] flex-1 overflow-hidden rounded-full bg-track">
            <div className="h-full rounded-full bg-amber" style={{ width: `${Math.max(2, pct)}%` }} />
          </div>
          <span className="shrink-0 text-xs text-muted tabular-nums">{t("还剩 {time}", { time: fmtLeft(progress) })}</span>
        </div>
      </div>
      <button
        type="button"
        onClick={() => void resume()}
        aria-label={t("继续播放《{title}》", { title: work.title })}
        className="press grid size-14 shrink-0 place-items-center rounded-full bg-amber text-on-amber shadow-[0_10px_24px_-10px_rgb(240_166_64/0.95)] hover:brightness-105 sm:size-16"
      >
        <IconPlay size={26} className="translate-x-[2px]" />
      </button>
    </div>
  );
}

function ContinueCard({ progress, work }: { progress: Progress; work: WorkSummary }) {
  const resume = useResume(work);
  const pct = pctOf(progress);
  return (
    <div data-cover-id={work.id} className="group flex w-[280px] shrink-0 snap-start items-center gap-4 rounded-[14px] border border-line bg-surface/80 p-3 pr-4 transition hover:border-gilt/50">
      <Link href={`/works/${work.id}`} className="w-14 shrink-0">
        <Cover work={work} src={work.coverUrl} size="sm" shape="book" className="book-lift" />
      </Link>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Link href={`/works/${work.id}`} className="truncate font-serif text-[16px] hover:text-amber-text">
          {work.title}
        </Link>
        <span className="truncate text-[12px] text-muted">{t("还剩 {time}", { time: fmtLeft(progress) })}</span>
        <div aria-hidden className="h-1 overflow-hidden rounded-full bg-track">
          <div className="h-full rounded-full bg-amber" style={{ width: `${Math.max(2, pct)}%` }} />
        </div>
      </div>
      <button
        type="button"
        onClick={() => void resume()}
        aria-label={t("继续播放《{title}》", { title: work.title })}
        className="press grid size-10 shrink-0 place-items-center rounded-full bg-amber text-on-amber hover:brightness-105"
      >
        <IconPlay size={18} className="translate-x-[1px]" />
      </button>
    </div>
  );
}

const fmtLeft = (p: Progress) => (p.duration ? fmtTotal(Math.max(0, p.duration - p.position)) : fmtTotal(0));
