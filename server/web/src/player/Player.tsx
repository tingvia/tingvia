// 播放器界面：底部常驻迷你播放条 + 可展开的全屏播放页（视频、章节、选集、倍速、睡眠定时、画中画、网页全屏）。
// <video> 元素只有一个，一直挂在播放页里（收起时播放页隐藏，声音照常），展开、收起、换集都不重建
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { Link, useLocation } from "wouter";
import { speakingAt, sentenceAt, type Timeline } from "../listenRead/timeline";
import { loadTimeline, timelineKey } from "../listenRead/timelines";
import { bookOf, contentsRows, episodeDocuments, mediaAssets } from "../listenRead/structure";
import { useWork, workQuery } from "../queries";
import { DocView, isReadable } from "../reader/DocView";
import { canRead, readPath, type ReadState } from "../reader/path";
import { Cover } from "../../../admin/src/ui/Cover";
import { Pill } from "../../../admin/src/ui/Pill";
import { cx } from "../../../admin/src/ui/kit";
import { supportsViewTransition } from "../../../admin/src/ui/motion";
import { api } from "../api";
import { byline, fmtDur } from "../format";
import { t } from "../i18n";
import type { Asset, WorkDetail } from "../types";
import { chipClass, chipOff, chipOn, PopMenu } from "../ui/PopMenu";
import { RoundButton } from "../ui/RoundButton";
import { IconBook, IconChevronDown, IconChevronUp, IconClose, IconDoc, IconDownload, IconFullscreen, IconMoon, IconNextTrack, IconPause, IconPip, IconPlay, IconPrevTrack, IconSkip } from "../ui/icons";
import { listProgress, progressReady } from "./progress";
import {
  attach,
  chapterIndex,
  close,
  focusBeforeExpand,
  getPlayer,
  installMediaSession,
  pipSupported,
  readyEpisode,
  RATES,
  retry,
  seek,
  setExpanded,
  setRate,
  setSleep,
  setWorkRefresher,
  skip,
  SKIP_BACK,
  SKIP_FORWARD,
  stepChapter,
  stepRate,
  switchAsset,
  syncWork,
  timelineSiblings,
  toggle,
  toggleEpisode,
  togglePictureInPicture,
  usePlayer,
  videoIsLandscape,
} from "./store";
import { resumeTicket, resumeWork } from "./resume";
import { isLocked, toggleFullscreen, useScreenMode } from "./screen";
import { PanelVideoScrubber, VideoStage } from "./VideoStage";

const SLEEP_MINUTES = [15, 30, 45, 60, 90] as const;
/** 刷新页面后恢复多久以内的播放条 */
const RESTORE_WITHIN_MS = 14 * 24 * 3600_000;

export function Player() {
  const video = useRef<HTMLVideoElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const drag = useDragToDismiss(sheet);
  const screenMode = useScreenMode();
  const work = usePlayer((s) => s.work);
  const expanded = usePlayer((s) => s.expanded);
  const asset = usePlayer((s) => s.asset);
  const episode = usePlayer((s) => s.episode);
  const isVideo = asset?.mediaType === "video";
  // 迷你条只在刚开始播放时从底部升上来；从播放页收起时由视图过渡负责，不再升一次
  const wasExpanded = useRef(expanded);
  useEffect(() => {
    wasExpanded.current = expanded;
  }, [expanded]);
  // 讲义并排（宽屏）：这一集有 PDF / Markdown / TXT 时，视频默认左右并排，音频要手动打开；窄屏上按钮去阅读页
  const doc = episode && episodeDocuments(episode).find(isReadable);
  const wide = useMediaQuery("(min-width: 1024px)");
  const [docPref, setDocPref] = useState<boolean | null>(null);
  const sideBySide = Boolean(doc && wide && (docPref ?? isVideo));
  const [, navigate] = useLocation();
  const onDoc = () => {
    if (!doc || !work) return;
    if (wide) setDocPref(!sideBySide);
    else {
      void setExpanded(false).then(() => navigate(`/works/${work.id}/read/${doc.id}`));
    }
  };

  const readBook = (chapter?: number | null) => {
    if (!work) return;
    const state: ReadState = chapter != null ? { read: true } : { follow: Date.now() };
    void setExpanded(false).then(() => navigate(readPath(work, chapter), { state }));
  };

  useEffect(() => {
    attach(video.current!);
    installMediaSession();
  }, []);
  // 影院模式（页面内铺满）：播放页滚回顶上、不让它滚，铺满的画面才正好盖住窗口
  useEffect(() => {
    if (screenMode !== "theater" || !sheet.current) return;
    sheet.current.scrollTop = 0;
  }, [screenMode]);

  useRestoreLast();
  useShortcuts();
  useFreshWork(work);

  // 展开：焦点移进播放页（背后的页面由 Layout 设成 inert，读屏和 Tab 都进不去）。焦点放在播放页本身、不放在按钮上，
  // 这样空格仍是播放 / 暂停，不会变成点「收起」。收起：焦点还给展开前的地方；那个元素没了（比如迷你条是新画出来的）就给迷你条
  const wasOpen = useRef(false);
  useEffect(() => {
    if (expanded) {
      wasOpen.current = true;
      const focus = () => sheet.current?.focus({ preventScroll: true });
      focus();
      // 不支持视图过渡的浏览器用 CSS 淡入，第一帧还算「不可见」、不能聚焦：下一帧再试
      if (document.activeElement === sheet.current) return;
      const id = setTimeout(focus, 50);
      return () => clearTimeout(id);
    } else if (wasOpen.current) {
      wasOpen.current = false;
      const active = document.activeElement;
      // 用户已经把焦点放到别处了（收起后马上换页）就不抢
      if (active && active !== document.body && !sheet.current?.contains(active)) return;
      const before = focusBeforeExpand();
      const target = before?.isConnected && !sheet.current?.contains(before) && before !== document.body ? before : document.querySelector<HTMLElement>("[data-np-expand]");
      target?.focus({ preventScroll: true });
    }
  }, [expanded]);

  // 展开时 Esc 收起；锁住背后页面的滚动
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !document.fullscreenElement && setExpanded(false);
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [expanded]);

  return (
    <>
      {work && !expanded && <MiniBar work={work} fresh={!wasExpanded.current} />}
      <div
        ref={sheet}
        role="dialog"
        tabIndex={-1}
        aria-modal={expanded}
        aria-label={t("播放页")}
        aria-hidden={!expanded}
        // 支持视图过渡的浏览器里，升起、落下由 store 的 setExpanded 做（书封同时飞过去）；不支持的退回 CSS 淡入上移
        style={expanded && work ? { viewTransitionName: "player-sheet" } : undefined}
        className={cx(
          "fixed inset-0 isolate z-50 flex flex-col bg-bg outline-none",
          screenMode === "theater" ? "overflow-hidden" : "overflow-y-auto",
          !supportsViewTransition() && "transition duration-300",
          expanded && work ? "visible translate-y-0 opacity-100" : "pointer-events-none invisible translate-y-6 opacity-0",
        )}
      >
        {/* 书封颜色的晕染，往下渐隐 */}
        {work && !isVideo && (
          <div aria-hidden className="cover-wash pointer-events-none absolute inset-x-0 top-0 -z-10 h-[560px] overflow-hidden">
            {work.coverUrl ? <img src={work.coverUrl} alt="" className="size-full scale-125 object-cover opacity-35 blur-3xl saturate-150" /> : <div className="warm-wash size-full" />}
          </div>
        )}
        <div className="mx-auto flex w-full max-w-[1180px] flex-1 flex-col gap-6 px-4 pt-2 pb-10 sm:px-8 sm:pt-4">
          {/* 手机上：顶部一道小横条，按住顶栏或书封往下拖就收起 */}
          <div aria-hidden className="mx-auto h-1.5 w-10 shrink-0 rounded-full bg-line-strong sm:hidden" {...drag} />
          <header className="flex touch-pan-x items-center gap-3" {...drag}>
            <RoundButton label={t("收起")} onClick={() => void setExpanded(false)}>
              <IconChevronDown size={22} />
            </RoundButton>
            {work && (
              <Link
                href={`/works/${work.id}`}
                onClick={(e) => {
                  // 先让播放页落下去，再进作品页（两段动画接着放，不抢）
                  e.preventDefault();
                  void setExpanded(false).then(() => navigate(`/works/${work.id}`));
                }}
                className="min-w-0 truncate font-serif text-[17px] tracking-[0.04em] text-ink-2 hover:text-ink">
                {work.title}
              </Link>
            )}
            <RoundButton label={t("停止播放")} onClick={close} className="ml-auto">
              <IconClose size={20} />
            </RoundButton>
          </header>
          <div className={cx("grid flex-1 gap-8", sideBySide ? "lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]" : "lg:grid-cols-[minmax(0,1fr)_360px]")}>
            <div className="flex min-w-0 flex-col gap-6">
              {/* 讲义并排时不自动全屏（要边看边翻讲义） */}
              <VideoStage video={video} work={work} visible={isVideo} autoFullscreen={!sideBySide} />
              {work && !isVideo && (
                <div className="touch-pan-x" {...drag}>
                  <NowPlayingArt work={work} />
                </div>
              )}
              {work && <Controls work={work} doc={doc ? { on: sideBySide, toggle: onDoc } : undefined} onRead={canRead(work) ? readBook : undefined} />}
            </div>
            {sideBySide && doc ? <DocView asset={doc} className="h-[calc(100vh-110px)] lg:sticky lg:top-0" /> : work && <SidePanel work={work} />}
          </div>
        </div>
      </div>
    </>
  );
}

// ───────────── 迷你播放条 ─────────────

function MiniBar({ work, fresh }: { work: WorkDetail; fresh: boolean }) {
  const [enter] = useState(fresh);
  const episode = usePlayer((s) => s.episode);
  const playing = usePlayer((s) => s.playing);
  const time = usePlayer((s) => s.time);
  const duration = usePlayer((s) => s.duration);
  const failed = usePlayer((s) => s.failed);
  const asset = usePlayer((s) => s.asset);
  const waiting = usePlayer((s) => s.waitingFor);
  const ready = usePlayer((s) => readyEpisode(s)?.id) != null;
  const pct = duration ? Math.min(100, (time / duration) * 100) : 0;
  return (
    <div style={{ viewTransitionName: "mini-bar" }} className={cx(enter && "bar-in", "fixed inset-x-0 bottom-0 z-40 border-t border-line/80 bg-surface/85 pb-[env(safe-area-inset-bottom)] shadow-[0_-12px_30px_-24px_rgb(26_25_22/0.5)] backdrop-blur-xl backdrop-saturate-150")}>
      <div aria-hidden className="absolute inset-x-0 top-0 h-[2px] bg-track">
        <div className="h-full bg-amber transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </div>
      <div className="mx-auto flex h-[72px] max-w-[1180px] items-center gap-3 px-3 sm:px-8">
        <button type="button" data-np-expand onClick={() => void setExpanded(true)} className="group flex min-w-0 flex-1 items-center gap-3 text-left" aria-label={t("展开播放页")}>
          <span data-np-cover="mini" className="w-10 shrink-0">
            <Cover work={work} src={work.coverUrl} size="sm" shape="book" />
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-[15px] text-ink">{episode?.title}</span>
            <span className="truncate text-[13px] text-muted">
              {failed === "network" ? t("连不上服务器，请检查网络") : failed === "missing" ? t("这个文件不存在，可能已被移除") : failed ? t("浏览器放不了这个格式，请在 App 中播放") : waiting ? waitingText(waiting.title, ready) : `${work.title}${duration ? ` · ${fmtDur(time)} / ${fmtDur(duration)}` : ""}`}
            </span>
          </span>
        </button>
        {failed === "network" ? (
          <RetryButton />
        ) : failed === "missing" ? null : failed ? (
          episode && <DownloadLink asset={asset ?? mediaAssets(episode)[0]} />
        ) : (
          <div className="flex shrink-0 items-center gap-1">
            <RoundButton label={t("后退 {n} 秒", { n: SKIP_BACK })} onClick={() => skip(-SKIP_BACK)} className="hidden sm:grid">
              <IconSkip dir={-1} seconds={SKIP_BACK} size={24} />
            </RoundButton>
            <PlayButton playing={playing} size="md" />
            <RoundButton label={t("前进 {n} 秒", { n: SKIP_FORWARD })} onClick={() => skip(SKIP_FORWARD)} className="hidden sm:grid">
              <IconSkip dir={1} seconds={SKIP_FORWARD} size={24} />
            </RoundButton>
          </div>
        )}
        <RoundButton label={t("展开播放页")} onClick={() => setExpanded(true)} className="hidden md:grid">
          <IconChevronUp size={20} />
        </RoundButton>
        <RoundButton label={t("停止播放")} onClick={close}>
          <IconClose size={18} />
        </RoundButton>
      </div>
    </div>
  );
}

// ───────────── 播放页 ─────────────

/** 大书封：暂停时缩小一点、影子变浅，播放时回到原大（像唱片机放下唱针） */
function NowPlayingArt({ work }: { work: WorkDetail }) {
  const playing = usePlayer((s) => s.playing);
  // 下面多一张句子卡：书封小一些，播放键不用滚就能按到
  const small = usePlayer((s) => s.asset?.timelineUrl != null) && canRead(work);
  return (
    <div className={cx("flex items-center justify-center", small ? "py-1" : "py-4")}>
      <div data-np-cover="full" className={cx("transition-[scale] duration-700 ease-[var(--ease-spring)]", small ? "w-[min(170px,20vh)]" : "w-[200px] sm:w-[240px]", playing ? "scale-100" : "scale-[0.92]")}>
        <Cover work={work} src={work.coverUrl} size="lg" shape="book" />
      </div>
    </div>
  );
}

/** 正在听的那句和前后各一句，点一下去看书 */
function NowReading({ asset, onRead }: { asset: Asset; onRead: () => void }) {
  const [loaded, setLoaded] = useState<{ key: string; timeline: Timeline | null } | null>(null);
  const key = timelineKey(asset);
  useEffect(() => {
    let gone = false;
    loadTimeline(asset).then((timeline) => !gone && setLoaded({ key, timeline }), () => {});
    return () => {
      gone = true;
    };
  }, [key]);
  const timeline = loaded?.key === key ? loaded.timeline : null;
  const n = usePlayer((s) => (timeline ? speakingAt(timeline, s.time) : 0));
  // 空档里（片头、广告、没对上的地方）：中间空着，上下是前一句和后一句。-1 是第一句之前
  const last = usePlayer((s) => (!timeline || n >= 0 ? n : s.time < timeline[0]!.start ? -1 : sentenceAt(timeline, s.time)));
  if (!asset.timelineUrl || (loaded?.key === key && !timeline)) return null;
  return (
    // 高度固定：句子长短不一，下面的进度条不能跟着上下跳
    <button type="button" aria-label={t("看书")} onClick={onRead} className="press flex h-[132px] flex-col justify-center gap-1.5 overflow-hidden rounded-[18px] border border-line bg-surface/80 px-5 text-left font-serif hover:border-gilt/50">
      <span className="line-clamp-1 text-[15px] text-muted">{timeline?.[n < 0 ? last : n - 1]?.text}</span>
      <span className="line-clamp-2 text-[18px] leading-[1.6] text-ink">{n < 0 ? <span aria-hidden className="text-faint">……</span> : timeline?.[n]?.text}</span>
      <span className="line-clamp-1 text-[15px] text-muted">{timeline?.[(n < 0 ? last : n) + 1]?.text}</span>
    </button>
  );
}

/** 停在还没转好的一章前面：说明原因；可以接着看文字，转好了接着听 */
function WaitingNote({ onRead }: { onRead?: (chapter: number) => void }) {
  const waiting = usePlayer((s) => s.waitingFor);
  const ready = usePlayer((s) => readyEpisode(s)?.id) != null;
  if (!waiting) return null;
  return (
    <div role="status" className="flex flex-col items-center gap-3 rounded-[14px] border border-line bg-amber-wash px-5 py-5 text-center text-sm text-ink-2">
      <p>{waitingText(waiting.title, ready)}</p>
      {!ready && <p className="text-[13px] text-muted">{t("转好后可以接着听")}</p>}
      {ready ? (
        <button type="button" onClick={toggle} className={cx(chipClass, chipOn)}>
          <IconPlay size={16} />
          {t("继续听")}
        </button>
      ) : (
        onRead &&
        waiting.chapter != null && (
          <button type="button" onClick={() => onRead(waiting.chapter!)} className={cx(chipClass, chipOn)}>
            <IconBook size={16} />
            {t("接着看文字")}
          </button>
        )
      )}
    </div>
  );
}

const waitingText = (title: string | null, ready: boolean) =>
  ready ? (title ? t("「{title}」转好了", { title }) : t("下一章转好了")) : title ? t("「{title}」还没有声音，先停在这里", { title }) : t("下一章还没有声音，先停在这里");

function Controls({ work, doc, onRead }: { work: WorkDetail; doc?: { on: boolean; toggle: () => void }; onRead?: (chapter?: number) => void }) {
  const episode = usePlayer((s) => s.episode);
  const asset = usePlayer((s) => s.asset);
  const playing = usePlayer((s) => s.playing);
  const waiting = usePlayer((s) => s.waiting);
  const stopped = usePlayer((s) => s.waitingFor != null);
  const time = usePlayer((s) => s.time);
  const duration = usePlayer((s) => s.duration);
  const failed = usePlayer((s) => s.failed);
  const chapters = asset?.chapters ?? null;
  const ci = chapterIndex(chapters, time);
  const siblings = episode && asset ? timelineSiblings(episode, asset) : [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1 text-center lg:text-left">
        <h2 className="font-serif text-[26px] leading-snug tracking-[0.03em]">{episode?.title}</h2>
        <p className="text-sm text-muted">
          {[work.title, byline(work), ci >= 0 && chapters ? chapters[ci]!.title : null].filter(Boolean).join(" · ")}
        </p>
      </div>

      {asset && onRead && !failed && !stopped && bookOf(work)?.mediaType === "epub" && <NowReading asset={asset} onRead={() => onRead()} />}
      <WaitingNote onRead={onRead} />

      {failed === "network" ? (
        <div role="alert" className="flex flex-col items-center gap-3 rounded-[14px] border border-dashed border-line-strong px-5 py-6 text-center text-sm text-muted">
          <p>{t("连不上服务器，检查网络后重试，会从刚才的位置接着放。")}</p>
          <RetryButton />
        </div>
      ) : failed === "missing" ? (
        <div role="alert" className="flex flex-col items-center gap-3 rounded-[14px] border border-dashed border-line-strong px-5 py-6 text-center text-sm text-muted">
          <p>{t("这个文件不存在，可能已被移除")}</p>
        </div>
      ) : failed ? (
        <div className="flex flex-col items-center gap-3 rounded-[14px] border border-dashed border-line-strong px-5 py-6 text-center text-sm text-muted">
          <p>{t("浏览器放不了这个格式（比如 MKV、APE、WMA，或这台电脑不支持的视频编码），请在 Tingvia App 中播放，或下载到本地。")}</p>
          {episode && <DownloadLink asset={asset ?? mediaAssets(episode)[0]} />}
        </div>
      ) : (
        <>
          {/* 视频用和全屏控制条同一款进度条（章节断口、已缓冲） */}
          {asset?.mediaType === "video" ? <PanelVideoScrubber /> : <Scrubber time={time} duration={duration} chapters={chapters} />}
          <div className="flex items-center justify-center gap-2 sm:gap-4">
            <RoundButton label={chapters?.length ? t("上一章") : t("上一集")} onClick={() => stepChapter(-1)} size="lg">
              <IconPrevTrack size={22} />
            </RoundButton>
            <RoundButton label={t("后退 {n} 秒", { n: SKIP_BACK })} onClick={() => skip(-SKIP_BACK)} size="lg">
              <IconSkip dir={-1} seconds={SKIP_BACK} size={30} />
            </RoundButton>
            <PlayButton playing={playing} waiting={waiting} size="lg" />
            <RoundButton label={t("前进 {n} 秒", { n: SKIP_FORWARD })} onClick={() => skip(SKIP_FORWARD)} size="lg">
              <IconSkip dir={1} seconds={SKIP_FORWARD} size={30} />
            </RoundButton>
            <RoundButton label={chapters?.length ? t("下一章") : t("下一集")} onClick={() => stepChapter(1)} size="lg">
              <IconNextTrack size={22} />
            </RoundButton>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center justify-center gap-2 lg:justify-start">
        <RateSelect />
        <SleepSelect />
        {onRead && (
          <button type="button" onClick={() => onRead()} className={cx(chipClass, chipOff)}>
            <IconBook size={16} />
            {t("看书")}
          </button>
        )}
        {doc && (
          <button
            type="button"
            aria-pressed={doc.on}
            onClick={doc.toggle}
            className={cx(chipClass, doc.on ? chipOn : chipOff)}
          >
            <IconDoc size={16} />
            {t("讲义")}
          </button>
        )}
        {asset && siblings.length > 0 && (
          <div role="radiogroup" aria-label={t("播放形式")} className="relative flex rounded-xl bg-track p-1">
            <Pill className="rounded-lg bg-surface shadow-sm" />
            {[asset, ...siblings]
              .sort((a, b) => (a.mediaType === b.mediaType ? 0 : a.mediaType === "video" ? -1 : 1))
              .map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  aria-checked={a.id === asset.id}
                  onClick={() => a.id !== asset.id && switchAsset(a.id)}
                  className={cx("press relative h-8 rounded-lg px-3 text-sm", a.id === asset.id ? "font-semibold text-ink" : "text-muted hover:text-ink")}
                >
                  {a.mediaType === "video" ? t("视频") : t("音频")}
                </button>
              ))}
          </div>
        )}
        {asset?.mediaType === "video" && (
          <>
            {pipSupported() && (
              <RoundButton label={t("画中画")} onClick={() => void togglePictureInPicture()}>
                <IconPip size={20} />
              </RoundButton>
            )}
            <RoundButton label={t("全屏")} onClick={() => void toggleFullscreen({ landscape: videoIsLandscape() })}>
              <IconFullscreen size={20} />
            </RoundButton>
          </>
        )}
      </div>
      <p className="hidden text-center text-xs text-faint lg:block lg:text-left">
        {t("空格 播放 / 暂停 · ← → 后退 / 前进 · Shift + ← → 上 / 下一章 · [ ] 调倍速")}
        {asset?.mediaType === "video" && " · "}
        {asset?.mediaType === "video" && t("F 全屏")}
      </p>
    </div>
  );
}

function Scrubber({ time, duration, chapters }: { time: number; duration: number; chapters: { title: string; start: number }[] | null }) {
  // 拖动时先只动滑块，松手再跳过去（边拖边跳会不停地重新请求分段）。
  // 读屏调节、方向键没有「松手」：停下一小会儿就跳（以前只等 pointerup / keyup，读屏一个都不发，滑块就卡在那里不跳）
  const [drag, setDrag] = useState<number | null>(null);
  const pressed = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(settle.current), []);
  const commit = (v: number | null) => {
    clearTimeout(settle.current);
    pressed.current = false;
    if (v != null) seek(v);
    setDrag(null);
  };
  const value = drag ?? time;
  const max = duration || 1;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative flex items-center">
        <input
          type="range"
          min={0}
          max={max}
          step={1}
          value={Math.min(value, max)}
          aria-label={t("播放进度")}
          aria-valuetext={`${fmtDur(value)} / ${fmtDur(duration)}`}
          onChange={(e) => {
            const v = Number(e.target.value);
            setDrag(v);
            clearTimeout(settle.current);
            if (!pressed.current) settle.current = setTimeout(() => commit(v), 250);
          }}
          onPointerDown={() => (pressed.current = true)}
          onPointerUp={() => commit(drag)}
          // 手指被系统收走（变成滚动、来电）：不跳，滑块回到正在放的位置
          onPointerCancel={() => commit(null)}
          className="scrubber w-full"
          style={{ "--pct": `${(Math.min(value, max) / max) * 100}%` } as React.CSSProperties}
        />
        {/* 章节分隔：进度条上的小刻度 */}
        {duration > 0 &&
          chapters?.slice(1).map((c) => (
            <span key={c.start} aria-hidden className="pointer-events-none absolute top-1/2 h-2.5 w-px -translate-y-1/2 bg-ink/25" style={{ left: `${(c.start / duration) * 100}%` }} />
          ))}
      </div>
      <div className="flex justify-between text-xs text-muted tabular-nums">
        <span>{fmtDur(value)}</span>
        <span>{duration ? `-${fmtDur(Math.max(0, duration - value))}` : ""}</span>
      </div>
    </div>
  );
}

function MenuItem({ checked, onSelect, children }: { checked: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      onClick={onSelect}
      className={cx("flex h-9 items-center justify-between gap-4 rounded-[9px] px-3 text-left text-sm transition", checked ? "bg-amber-soft font-semibold text-amber-text" : "text-ink hover:bg-sunken")}
    >
      {children}
    </button>
  );
}

function RateSelect() {
  const rate = usePlayer((s) => s.rate);
  return (
    <PopMenu label={t("倍速")} active={rate !== 1} button={<span className="tabular-nums">{rate}×</span>}>
      {(close) => (
        <div className="grid grid-cols-4 gap-1">
          {RATES.map((r) => (
            <button
              key={r}
              type="button"
              role="menuitemradio"
              aria-checked={r === rate}
              onClick={() => {
                setRate(r);
                close();
              }}
              className={cx("press h-9 rounded-[9px] text-sm tabular-nums", r === rate ? "bg-amber font-semibold text-on-amber" : "text-ink hover:bg-sunken")}
            >
              {r}×
            </button>
          ))}
        </div>
      )}
    </PopMenu>
  );
}

function SleepSelect() {
  const sleepAt = usePlayer((s) => s.sleepAt);
  // 剩余时间每 15 秒刷新一次就够了
  const [, tick] = useState(0);
  useEffect(() => {
    if (!sleepAt) return;
    const id = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(id);
  }, [sleepAt]);
  const left = sleepAt ? Math.max(1, Math.ceil((sleepAt - Date.now()) / 60_000)) : 0;
  return (
    <PopMenu
      label={t("睡眠定时")}
      active={Boolean(sleepAt)}
      button={
        <>
          <IconMoon size={16} />
          {sleepAt ? t("还剩 {n} 分钟", { n: left }) : t("睡眠定时")}
        </>
      }
    >
      {(close) => (
        <>
          <MenuItem
            checked={!sleepAt}
            onSelect={() => {
              setSleep(null);
              close();
            }}
          >
            {t("睡眠定时：关")}
          </MenuItem>
          {SLEEP_MINUTES.map((m) => (
            <MenuItem
              key={m}
              checked={false}
              onSelect={() => {
                setSleep(m);
                close();
              }}
            >
              {t("{n} 分钟后停止", { n: m })}
            </MenuItem>
          ))}
        </>
      )}
    </PopMenu>
  );
}

/** 右栏：章节（有的话）和选集 */
function SidePanel({ work }: { work: WorkDetail }) {
  const episode = usePlayer((s) => s.episode);
  const asset = usePlayer((s) => s.asset);
  const time = usePlayer((s) => s.time);
  const chapters = asset?.chapters ?? [];
  const [tab, setTab] = useState<"chapters" | "episodes">("episodes");
  const showChapters = chapters.length > 1;
  const current = showChapters && tab === "chapters" ? "chapters" : "episodes";
  const ci = chapterIndex(chapters, time);
  const list = useRef<HTMLOListElement>(null);
  // 打开播放页时把正在播的那一项滚到可见处
  useEffect(() => {
    list.current?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
  }, [current, episode?.id]);

  return (
    <aside className="flex min-h-0 flex-col gap-3 lg:max-h-[calc(100vh-120px)]">
      {showChapters && (
        <div role="tablist" className="relative flex self-start rounded-xl bg-track p-1">
          <Pill className="rounded-lg bg-surface shadow-sm" />
          {(["chapters", "episodes"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={current === k}
              onClick={() => setTab(k)}
              className={cx("press relative h-8 rounded-lg px-3.5 text-sm", current === k ? "font-semibold text-ink" : "text-muted hover:text-ink")}
            >
              {k === "chapters" ? t("章节") : t("目录")}
            </button>
          ))}
        </div>
      )}
      {!showChapters && <h3 className="font-serif text-lg tracking-[0.06em]">{t("目录")}</h3>}
      <ol ref={list} className="flex min-h-0 flex-col overflow-y-auto rounded-[14px] border border-line bg-surface/80">
        {current === "chapters"
          ? chapters.map((c, i) => (
              <ListRow key={`${c.start}-${i}`} active={i === ci} onClick={() => seek(c.start)} index={i + 1} title={c.title} meta={fmtDur(c.start)} />
            ))
          : contentsRows(work).map((r) => {
              const e = r.episode;
              const playable = e != null && mediaAssets(e).length > 0;
              return (
                <ListRow
                  key={e?.id ?? `chapter-${r.chapter}`}
                  active={e != null && e.id === episode?.id}
                  disabled={!playable}
                  onClick={() => e && toggleEpisode(work, e.id)}
                  index={r.number}
                  title={e?.title ?? work.contents![r.chapter!]!.title}
                  meta={playable ? fmtDur(e.duration) : e ? t("文档") : work.contents![r.chapter!]!.state === "working" ? t("正在转") : t("还没有声音")}
                />
              );
            })}
      </ol>
    </aside>
  );
}

function ListRow({ active, disabled, onClick, index, title, meta }: { active: boolean; disabled?: boolean; onClick: () => void; index: number; title: string; meta: ReactNode }) {
  return (
    <li className="border-b border-line-soft last:border-b-0">
      <button
        type="button"
        aria-current={active}
        disabled={disabled}
        onClick={onClick}
        className={cx("flex w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-300 disabled:opacity-45", active ? "bg-amber-wash" : "hover:bg-sunken")}
      >
        <span className={cx("w-6 shrink-0 text-right font-serif text-sm tabular-nums", active ? "text-amber-text" : "text-faint")}>{index}</span>
        <span className={cx("min-w-0 flex-1 truncate text-[15px]", active ? "font-semibold text-amber-text" : "text-ink")}>{title}</span>
        <span className="shrink-0 text-xs text-muted tabular-nums">{meta}</span>
      </button>
    </li>
  );
}

// ───────────── 小部件 ─────────────

function PlayButton({ playing, waiting, size }: { playing: boolean; waiting?: boolean; size: "md" | "lg" }) {
  return (
    <button
      type="button"
      aria-label={playing ? t("暂停") : t("播放")}
      title={playing ? t("暂停") : t("播放")}
      onClick={toggle}
      className={cx(
        "press grid shrink-0 place-items-center rounded-full bg-amber text-on-amber shadow-[0_8px_20px_-10px_rgb(240_166_64/0.9)] hover:brightness-105",
        size === "lg" ? "size-16" : "size-11",
        waiting && "animate-pulse",
      )}
    >
      {/* 两个图标叠在一起互换：一个缩小转走，一个转进来 */}
      <span className="swap">
        <span data-off={playing ? undefined : ""}>
          <IconPause size={size === "lg" ? 28 : 20} />
        </span>
        <span data-off={playing ? "" : undefined}>
          <IconPlay size={size === "lg" ? 28 : 20} className="translate-x-[1px]" />
        </span>
      </span>
    </button>
  );
}

/** 连不上服务器时：重新加载当前资源，回到原来的位置 */
function RetryButton() {
  return (
    <button type="button" onClick={retry} className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line-strong px-3 text-sm text-ink transition hover:bg-sunken">
      {t("重试")}
    </button>
  );
}

function DownloadLink({ asset }: { asset: Asset | undefined }) {
  if (!asset) return null;
  return (
    <a href={asset.downloadUrl} className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line-strong px-3 text-sm text-ink transition hover:bg-sunken">
      <IconDownload size={16} />
      {t("下载")}
    </a>
  );
}

// ───────────── 键盘、恢复 ─────────────

/** 空格播放 / 暂停，← → 后退 / 前进，Shift + ← → 上 / 下一章，[ ] 调倍速，F 视频全屏。焦点在输入框、按钮上时不抢 */
function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!getPlayer().asset || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=true]")) return;
      // 焦点在按钮、链接上时空格是「点它」
      if (e.key === " " && target?.closest("button, a, [role=button], [role=radio], [role=tab]")) return;
      // 正在看的不是播放器里那本：空格留给翻页，不能让别的书响起来
      const reading = target?.closest<HTMLElement>("[data-reading]")?.dataset.reading;
      if (e.key === " " && reading && reading !== getPlayer().work?.id) return;
      let handled = true;
      if (e.key === " " || e.key === "k") toggle();
      else if (e.key === "ArrowLeft") e.shiftKey ? stepChapter(-1) : skip(-SKIP_BACK);
      else if (e.key === "ArrowRight") e.shiftKey ? stepChapter(1) : skip(SKIP_FORWARD);
      else if (e.key === "[") stepRate(-1);
      else if (e.key === "]") stepRate(1);
      else if ((e.key === "f" || e.key === "F") && !e.shiftKey && getPlayer().asset?.mediaType === "video" && !isLocked()) {
        // 播放页收着时先展开（全屏的是播放页里的画面）
        if (getPlayer().expanded) void toggleFullscreen({ landscape: videoIsLandscape() });
        else void setExpanded(true).then(() => toggleFullscreen({ landscape: videoIsLandscape() }));
      }
      else handled = false;
      if (handled) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** 正在放的作品跟着服务端更新：正在转的每 30 秒看一次有没有新转好的章；逐句时间先取好，换算、撤销、换音频都靠它 */
function useFreshWork(work: WorkDetail | null) {
  const qc = useQueryClient();
  const fresh = useWork(work?.id).data;
  const asset = usePlayer((s) => s.asset);
  useEffect(() => setWorkRefresher((id) => qc.fetchQuery({ ...workQuery(id), staleTime: 0 }).catch(() => null)), [qc]);
  useEffect(() => {
    if (fresh) syncWork(fresh);
  }, [fresh, work?.id]);
  useEffect(() => {
    if (asset) void loadTimeline(asset).catch(() => {});
  }, [asset?.id]);
}

/** 刷新页面后把上次听的那部装回播放条（暂停着，不自动出声） */
function useRestoreLast() {
  useEffect(() => {
    let cancelled = false;
    const wanted = resumeTicket();
    void progressReady.then(async () => {
      const last = listProgress().find((p) => !p.finished && Date.now() - p.updatedAt < RESTORE_WITHIN_MS);
      if (cancelled || !last || getPlayer().work) return;
      const work = await api<WorkDetail>(`/works/${encodeURIComponent(last.workId)}`).catch(() => null);
      if (cancelled || !work || getPlayer().work || !work.episodes.some((e) => e.id === last.episodeId)) return;
      await resumeWork(work, { autoplay: false, wanted });
    });
    return () => {
      cancelled = true;
    };
  }, []);
}

/**
 * 手机上按住播放页顶部（小横条、顶栏、书封）往下拖：播放页跟着手指走，松手时拖得够远或甩得够快就落下去收起，否则弹回原位。
 * 只认触摸和触控笔；播放页已经往下滚过时不接手（让它正常滚动）
 */
function useDragToDismiss(sheet: RefObject<HTMLDivElement | null>) {
  const drag = useRef<{ id: number; y0: number; dy: number; t: number; v: number } | null>(null);
  const onPointerDown = (e: ReactPointerEvent) => {
    const el = sheet.current;
    if (e.pointerType === "mouse" || !el || el.scrollTop > 0) return;
    if ((e.target as Element).closest("button, a, input")) return;
    drag.current = { id: e.pointerId, y0: e.clientY, dy: 0, t: e.timeStamp, v: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
    el.style.transition = "none";
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    const el = sheet.current;
    if (!d || !el || e.pointerId !== d.id) return;
    const dy = Math.max(0, e.clientY - d.y0);
    d.v = (dy - d.dy) / Math.max(1, e.timeStamp - d.t);
    d.dy = dy;
    d.t = e.timeStamp;
    el.style.transform = `translateY(${dy}px)`;
  };
  const end = (e: ReactPointerEvent) => {
    const d = drag.current;
    const el = sheet.current;
    if (!d || !el || e.pointerId !== d.id) return;
    drag.current = null;
    const dismiss = d.dy > Math.min(160, el.clientHeight * 0.22) || (d.dy > 24 && d.v > 0.6);
    el.style.transition = dismiss ? "transform 280ms cubic-bezier(0.22, 1, 0.36, 1)" : "transform 460ms cubic-bezier(0.34, 1.4, 0.64, 1)";
    el.style.transform = dismiss ? "translateY(100%)" : "";
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.removeEventListener("transitionend", onEnd);
      if (dismiss) void setExpanded(false, { animate: false });
      el.style.transition = "";
      el.style.transform = "";
    };
    // 里面的按钮、滑块也会冒出 transitionend，只认播放页自己的
    const onEnd = (ev: TransitionEvent) => ev.target === el && finish();
    el.addEventListener("transitionend", onEnd);
    setTimeout(finish, 520);
  };
  return { onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end };
}

function useMediaQuery(query: string) {
  const [match, setMatch] = useState(() => typeof matchMedia !== "undefined" && matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setMatch(mq.matches);
    mq.addEventListener("change", on);
    on();
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}
