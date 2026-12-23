/**
 * 播放器状态（整个页面一个）：一个常驻的 <video> 元素（音频也用它放，切到视频不用换元素），由 Player 组件挂上来。
 * 直接播 /assets/:id/stream，不转码；Cookie 鉴权，链接里不带令牌。
 * 一集有多个资源时按 timelineGroup 在音频、视频之间切换，从同一秒继续；播完自动下一集。
 * 进度每几秒写一次本地（progress.ts），暂停、切集、关页面时也写；没真正播放、跳转过就不写（刷新后恢复的播放条、空闲的标签页）。
 *
 * 会话：每次装上一个资源、停止播放都换一个编号（session）。异步回来的东西（play() 失败、问服务端为什么放不了、收起动画结束）
 * 编号对不上就丢掉，不会改到后来的那个；停止播放后 live = false，媒体元素卸载时冒出来的事件一概不理。
 */
import { useSyncExternalStore } from "react";
import type { Asset, Chapter, Episode, WorkDetail } from "../types";
import { notifyUnauthorized } from "../api";
import { getProgress, onRemoteProgress, saveProgress } from "./progress";
import { animate } from "../../../admin/src/ui/motion";
import { exitFullscreen, setLocked } from "./screen";

export const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;
export const SKIP_BACK = 15;
export const SKIP_FORWARD = 30;
const SAVE_EVERY_MS = 5_000;
/** 上次停在离这一集结尾不到这么多秒的地方：再放这一集时从头开始，不接着放最后几秒（真正播完会自动接下一集） */
const DONE_TAIL = 5;
const RATE_KEY = "tingvia-web-rate";

export type PlayerState = {
  work: WorkDetail | null;
  episode: Episode | null;
  asset: Asset | null;
  playing: boolean;
  /** 正在缓冲（等数据） */
  waiting: boolean;
  time: number;
  duration: number;
  rate: number;
  /** 全屏播放页展开 */
  expanded: boolean;
  /** 睡眠定时到点的时间（ms），null = 没开 */
  sleepAt: number | null;
  /** 放不了：unsupported = 浏览器不支持格式或解码失败；network = 连不上服务器（可以重试）；missing = 文件已经从服务器上移除 */
  failed: false | "unsupported" | "network" | "missing";
};

const loadRate = () => {
  try {
    const r = Number(localStorage.getItem(RATE_KEY));
    return (RATES as readonly number[]).includes(r) ? r : 1;
  } catch {
    return 1;
  }
};

let state: PlayerState = { work: null, episode: null, asset: null, playing: false, waiting: false, time: 0, duration: 0, rate: loadRate(), expanded: false, sleepAt: null, failed: false };
const listeners = new Set<() => void>();
function set(patch: Partial<PlayerState>) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const getPlayer = () => state;
/** 取播放器状态的一部分；返回值要是原始值或 state 里现成的对象，不能每次新建 */
export const usePlayer = <T,>(pick: (s: PlayerState) => T): T => useSyncExternalStore(subscribe, () => pick(state));

// ───────────── 能不能放 ─────────────

const PLAYABLE_TYPES = new Set(["audio", "video"]);
/** 服务端按扩展名给的类型，有些浏览器不认这个写法但其实能放 */
const MIME_ALIAS: Record<string, string> = { "video/x-m4v": "video/mp4", "video/quicktime": "video/mp4", "audio/x-m4a": "audio/mp4" };
let probe: HTMLVideoElement | null = null;
/** 浏览器大概能放这个格式（canPlayType 不是空串）。mkv、ape、wma 之类返回 false；编码不支持（如 Windows 上的 HEVC）要等播放出错才知道 */
export function canPlay(a: Asset) {
  if (!PLAYABLE_TYPES.has(a.mediaType)) return false;
  probe ??= document.createElement("video");
  return probe.canPlayType(a.mimeType) !== "" || (MIME_ALIAS[a.mimeType] != null && probe.canPlayType(MIME_ALIAS[a.mimeType]!) !== "");
}

/** 一集里能放的音视频（不含附件） */
export const mediaAssets = (e: Episode) => e.assets.filter((a) => a.role !== "attachment" && PLAYABLE_TYPES.has(a.mediaType));

/** 默认放哪个：指定的 → 主资源 → 第一个能放的变体；都放不了返回 null */
export function pickAsset(e: Episode, preferId?: string): Asset | null {
  const playable = mediaAssets(e).filter(canPlay);
  return playable.find((a) => a.id === preferId) ?? playable.find((a) => a.role === "primary") ?? playable[0] ?? null;
}

/** 同一条时间轴上的其他资源（音频版 ↔ 视频版） */
export const timelineSiblings = (e: Episode, a: Asset) =>
  a.timelineGroup ? mediaAssets(e).filter((x) => x.id !== a.id && x.timelineGroup === a.timelineGroup && canPlay(x)) : [];

/** 有音视频的集（自动下一集跳过纯文档） */
const hasMedia = (e: Episode) => mediaAssets(e).length > 0;

// ───────────── 媒体元素 ─────────────

let el: HTMLVideoElement | null = null;
/** 会话编号，见文件开头 */
let session = 0;
/** 媒体元素里装着当前资源；停止播放、放不了（没有资源）时是 false */
let live = false;
/**
 * 等着跳过去的位置：元数据还没读到，或者别的标签页听到了更后面（暂停着的标签页先记下，按播放时再真的跳，
 * 免得对方每存一次进度这边就去拉一段媒体）
 */
let pendingSeek: number | null = null;
/** 还没存的收听位置是什么时候听到的（ms）；null = 上次存完之后没播放、也没跳转过，不用存 */
let touchedAt: number | null = null;
let lastSave = 0;
const touch = () => (touchedAt = Date.now());

/** 有元数据了就跳到等着的位置 */
function applyPendingSeek() {
  if (!el || pendingSeek == null || el.readyState < HTMLMediaElement.HAVE_METADATA) return;
  const at = pendingSeek;
  pendingSeek = null;
  if (Number.isFinite(at)) el.currentTime = Number.isFinite(el.duration) ? Math.min(at, Math.max(0, el.duration - 1)) : at;
}

/** 开始播放。被浏览器拒绝、被换集打断时会失败：只有还是这一次装上的资源才改状态 */
function start() {
  if (!el || !live) return;
  const mine = session;
  applyPendingSeek();
  el.play().catch(() => mine === session && set({ playing: !el!.paused }));
}

export function attach(video: HTMLVideoElement) {
  el = video;
  el.preload = "metadata";
  el.defaultPlaybackRate = state.rate;
  el.playbackRate = state.rate;
  const on = (type: string, fn: () => void) => video.addEventListener(type, () => live && fn());
  on("loadedmetadata", () => {
    applyPendingSeek();
    video.playbackRate = state.rate;
    set({ duration: video.duration || state.asset?.duration || 0, failed: false });
  });
  on("durationchange", () => set({ duration: video.duration || state.asset?.duration || 0 }));
  on("timeupdate", () => {
    // 暂停着也会来（装上、跳转之后）：真的在放才算听到了这里
    if (!video.paused) touch();
    set({ time: position() });
    if (Date.now() - lastSave > SAVE_EVERY_MS) save();
  });
  on("play", () => {
    // 画中画窗口、系统控件上的播放键不经过 start()
    applyPendingSeek();
    set({ playing: true });
  });
  on("playing", () => {
    set({ waiting: false });
    // 刚出声就先记一笔：哪怕马上关页面，继续收听里也有这部
    touch();
    if (lastSave === 0) save();
  });
  on("waiting", () => set({ waiting: true }));
  // 暂停着拖动、跳转时也会触发 waiting，但之后不会有 playing：数据够了就清掉
  on("canplay", () => set({ waiting: false }));
  on("seeked", () => set({ waiting: false }));
  on("pause", () => {
    set({ playing: false, waiting: false });
    save();
  });
  on("ended", () => {
    set({ playing: false });
    // 自动接下一集时保持锁定；没有下一集才解锁，不然人看完了还得先解锁
    if (!next(true)) setLocked(false);
  });
  on("error", () => void onMediaError(video));
  on("ratechange", () => {
    // 切换资源后浏览器会把速率重置成 defaultPlaybackRate；这里只同步用户在系统控件上改的速率
    // 长按画面临时加速（boost）不算用户改速率
    if (boosting == null && video.playbackRate !== state.rate && video.readyState > 0) setRate(video.playbackRate);
  });
  // 关页面、切到后台：把最新进度写下去
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && save());
  // 别的标签页听到了更后面：这边没在放，就跟过去（不算这边听过，不写进度）
  onRemoteProgress((p) => {
    const { work, episode, asset } = state;
    if (!live || !work || work.id !== p.workId || !video.paused || scrub || state.failed) return;
    if (touchedAt != null && touchedAt > p.updatedAt) return;
    touchedAt = null;
    const at = p.finished ? 0 : p.position;
    if (p.episodeId === episode?.id && p.assetId === asset?.id) {
      pendingSeek = at;
      set({ time: at });
    } else playEpisode(work, p.episodeId, { assetId: p.assetId, at, autoplay: false });
  });
}

/** 当前位置：有等着跳过去的位置就是它（元数据没读到、出错了时 el.currentTime 还是 0） */
const position = () => pendingSeek ?? el?.currentTime ?? 0;

/**
 * 放不了：先问一下服务端是怎么回事再告诉用户。媒体元素只会说「格式不支持」，401、404、连不上也都是这一句。
 * 问的时候显示缓冲；全屏里看不到原因和重试，所以退出全屏
 */
async function onMediaError(video: HTMLVideoElement) {
  const mine = session;
  const code = video.error?.code;
  save();
  set({ playing: false, waiting: true });
  const why = await diagnose(video.currentSrc || video.src);
  if (mine !== session) return;
  if (why === "unauthorized") return notifyUnauthorized();
  set({ waiting: false, failed: why ?? (code === MediaError.MEDIA_ERR_NETWORK ? "network" : "unsupported") });
  void exitFullscreen();
}

/** 服务端那边的原因；null = 服务端正常，是浏览器放不了 */
async function diagnose(src: string): Promise<"network" | "missing" | "unauthorized" | null> {
  try {
    const res = await fetch(src, { method: "HEAD", credentials: "same-origin", signal: AbortSignal.timeout(8_000) });
    if (res.status === 401) return "unauthorized";
    if (res.status === 404 || res.status === 410) return "missing";
    return res.ok ? null : "network";
  } catch {
    return "network";
  }
}

function save() {
  // 正在拖着预览：画面停在哪不算听到了哪，松手后再存
  if (scrub) return;
  const { work, episode, asset } = state;
  if (!live || touchedAt == null || !work || !episode || !asset || !el) return;
  lastSave = Date.now();
  saveProgress({ workId: work.id, episodeId: episode.id, assetId: asset.id, position: position(), duration: el.duration || asset.duration || 0, updatedAt: touchedAt });
  touchedAt = null;
}

/** 换一个会话：之前的异步结果全部作废，拖动预览也停掉 */
function newSession() {
  session++;
  touchedAt = null;
  pendingSeek = null;
  lastSave = 0;
  clearTimeout(scrub?.timer);
  scrub = null;
}

// ───────────── 操作 ─────────────

type PlayOptions = { assetId?: string; at?: number; autoplay?: boolean; reveal?: boolean; reload?: boolean };

/**
 * 播放某部作品的某一集。不给 at 时，如果这集就是上次听到的那集，从上次的位置继续。
 * 正装着的就是这一集（同一个资源）时不重新加载，只接着放、需要时跳过去；reload=true 强制重新加载（出错后重试）。
 * autoplay=false 只装好不播（刷新页面后恢复上次的播放条），也不算听过。
 * 视频要看得见：点了播放视频就展开播放页（reveal=false 不展开：迷你条上自动接着放下一集时）。
 */
export function playEpisode(work: WorkDetail, episodeId: string, opts: PlayOptions = {}) {
  const episode = work.episodes.find((e) => e.id === episodeId);
  if (!episode || !el) return;
  const autoplay = opts.autoplay !== false;
  if (isCurrent(work.id, episodeId) && !opts.reload && (opts.assetId ?? state.asset?.id) === state.asset?.id) {
    // 作品详情可能重新拉过（加了集、改了名），换成新的
    set({ work, episode, asset: episode.assets.find((a) => a.id === state.asset!.id) ?? state.asset });
    if (opts.at != null) seek(opts.at);
    if (autoplay) start();
    revealVideo(autoplay, opts);
    return;
  }
  save();
  const prev = getProgress(work.id);
  const resume = prev && !prev.finished && prev.episodeId === episode.id ? prev : undefined;
  const asset = pickAsset(episode, opts.assetId ?? resume?.assetId);
  let at = opts.at ?? resume?.position ?? 0;
  if (resume && resume.duration > 0 && at > resume.duration - DONE_TAIL) at = 0;
  newSession();
  live = asset != null;
  set({ work, episode, asset, time: at, duration: asset?.duration ?? 0, failed: asset == null ? "unsupported" : false, waiting: false, playing: live && autoplay });
  updateMediaSession();
  // 接下来不是视频（或者放不了）：全屏里就剩黑屏了，退出来，顺带解锁、恢复滚动
  if (asset?.mediaType !== "video") void exitFullscreen();
  if (!asset) {
    el.removeAttribute("src");
    el.load();
    return;
  }
  pendingSeek = at;
  el.src = asset.streamUrl;
  el.load();
  if (autoplay) start();
  revealVideo(autoplay, opts);
}

/** 播放器里装着的（能放的）就是这一集 */
const isCurrent = (workId: string, episodeId: string) => live && !state.failed && state.work?.id === workId && state.episode?.id === episodeId;

function revealVideo(autoplay: boolean, opts: PlayOptions) {
  if (state.asset?.mediaType === "video" && autoplay && opts.reveal !== false && !state.expanded) void setExpanded(true);
}

/** 选集列表里点一集：正在放的那集是暂停 / 继续（点完焦点留在这一行，再按空格也是它），其他的开始播放 */
export function toggleEpisode(work: WorkDetail, episodeId: string) {
  const hiddenVideo = state.asset?.mediaType === "video" && !state.expanded;
  if (isCurrent(work.id, episodeId) && !hiddenVideo) toggle();
  else playEpisode(work, episodeId);
}

/** 换成同一集的另一个资源（音频 ↔ 视频），从同一秒继续 */
export function switchAsset(assetId: string) {
  const { work, episode, playing } = state;
  if (!work || !episode || !el) return;
  playEpisode(work, episode.id, { assetId, at: position(), autoplay: playing });
  // 是用户自己选的：暂停着换也要记住
  touch();
}

/** 连不上服务器之后重试：重新加载这个资源，回到原来的位置接着放 */
export function retry() {
  const { work, episode, asset } = state;
  if (!work || !episode || !asset || !el) return;
  playEpisode(work, episode.id, { assetId: asset.id, at: position(), reveal: false, reload: true });
}

export function toggle() {
  if (!el || !live) return;
  if (state.failed === "network") retry();
  else if (el.paused) start();
  else el.pause();
}
export const pause = () => el?.pause();

export function seek(t: number) {
  if (!el || !live) return;
  touch();
  // 元数据还没读到：记下来，loadedmetadata 时再跳（不然会被 pendingSeek 盖回去）
  if (el.readyState < HTMLMediaElement.HAVE_METADATA) {
    pendingSeek = Math.max(0, t);
    set({ time: pendingSeek });
    return;
  }
  pendingSeek = null;
  const d = el.duration || state.duration;
  el.currentTime = Math.max(0, Math.min(t, d ? d - 0.1 : t));
  set({ time: el.currentTime });
}
export const skip = (delta: number) => el && seek(position() + delta);

export function setRate(rate: number) {
  set({ rate });
  if (el) {
    el.defaultPlaybackRate = rate;
    el.playbackRate = rate;
  }
  try {
    localStorage.setItem(RATE_KEY, String(rate));
  } catch {}
}
/** [ ] 键：调到上一档 / 下一档 */
export function stepRate(dir: 1 | -1) {
  const i = RATES.findIndex((r) => r >= state.rate);
  const next = RATES[Math.max(0, Math.min(RATES.length - 1, (i < 0 ? RATES.length - 1 : i) + dir))]!;
  setRate(next);
}

/** 下一集（auto：自动播完接着放）。没有下一集时，auto 记作听完。返回有没有下一集 */
export function next(auto = false): boolean {
  const { work, episode, asset } = state;
  if (!work || !episode) return false;
  const i = work.episodes.findIndex((e) => e.id === episode.id);
  const nextEp = work.episodes.slice(i + 1).find(hasMedia);
  if (nextEp) {
    // 自动接下一集：播放页收着就继续收着（视频在后台出声，点迷你条再看）
    playEpisode(work, nextEp.id, { at: 0, reveal: !auto });
    // 上一集确实听完了：马上记到下一集开头，不等它出声
    if (auto && live) {
      touch();
      save();
    }
    return true;
  }
  if (auto && asset) {
    saveProgress({ workId: work.id, episodeId: episode.id, assetId: asset.id, position: 0, duration: state.duration, updatedAt: Date.now(), finished: true });
    touchedAt = null;
  }
  return false;
}

export function previous() {
  const { work, episode } = state;
  if (!work || !episode || !el) return;
  // 这一集已经听了几秒：先回到开头
  if (position() > 5) return seek(0);
  const i = work.episodes.findIndex((e) => e.id === episode.id);
  const prevEp = work.episodes.slice(0, i).reverse().find(hasMedia);
  if (prevEp) playEpisode(work, prevEp.id, { at: 0 });
  else seek(0);
}

/** 当前章节的下标（没有章节时 -1） */
export const chapterIndex = (chapters: Chapter[] | null | undefined, t: number) => {
  if (!chapters?.length) return -1;
  let i = 0;
  while (i + 1 < chapters.length && chapters[i + 1]!.start <= t + 0.25) i++;
  return i;
};

/** 上 / 下一章；资源没有章节时按集切 */
export function stepChapter(dir: 1 | -1) {
  const chapters = state.asset?.chapters;
  if (!el || !chapters?.length) return dir > 0 ? next() : previous();
  const i = chapterIndex(chapters, position());
  if (dir > 0) {
    if (i + 1 < chapters.length) seek(chapters[i + 1]!.start);
    else next();
  } else {
    // 本章已经听了几秒：回本章开头；刚开头再按：去上一章（第一章就去上一集）
    const start = chapters[i]!.start;
    if (position() - start > 3) seek(start);
    else if (i > 0) seek(chapters[i - 1]!.start);
    else previous();
  }
}

/** 迷你播放条的书封 ⇄ 播放页的大书封：展开、收起时同一本书飞过去（视频没有大书封，只有播放页升起落下） */
const sheetCover = (expanded: boolean) => [
  {
    name: "np-cover",
    from: () => document.querySelector(`[data-np-cover="${expanded ? "mini" : "full"}"] .book`),
    to: () => document.querySelector(`[data-np-cover="${expanded ? "full" : "mini"}"] .book`),
  },
];

/** 展开播放页之前焦点在哪：收起后还回去（Player.tsx） */
let returnFocus: HTMLElement | null = null;
export const focusBeforeExpand = () => returnFocus;

/** 展开 / 收起播放页。animate: false 用在手指拖下去关掉的时候（播放页已经跟着手指落下去了） */
export function setExpanded(expanded: boolean, opts: { animate?: boolean } = {}): Promise<void> {
  if (state.expanded === expanded) return Promise.resolve();
  if (expanded) returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (!expanded) void exitFullscreen();
  if (opts.animate === false) {
    set({ expanded });
    return Promise.resolve();
  }
  return animate(() => set({ expanded }), { kind: expanded ? "sheet-up" : "sheet-down", shared: sheetCover(expanded) });
}

/** 停止并收起播放条 */
export function close() {
  void exitFullscreen();
  save();
  // 先作废这个会话再卸载媒体：卸载时冒出来的 pause、timeupdate（位置变 0）不能再写进度，盖掉刚记的「听完」。
  // 界面状态等收起动画截完旧画面再清
  newSession();
  live = false;
  const mine = session;
  el?.pause();
  el?.removeAttribute("src");
  el?.load();
  clearSleep();
  const reset = () => {
    // 动画还没开始就又点了播放：别把新的清掉
    if (mine === session) set({ work: null, episode: null, asset: null, playing: false, waiting: false, time: 0, duration: 0, expanded: false, failed: false });
  };
  if (state.expanded) void animate(reset, { kind: "sheet-down" });
  else reset();
  if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
}

// ───────────── 睡眠定时 ─────────────

let sleepTimer: ReturnType<typeof setTimeout> | undefined;
function clearSleep() {
  clearTimeout(sleepTimer);
  set({ sleepAt: null });
}
/** minutes = null 关闭 */
export function setSleep(minutes: number | null) {
  clearTimeout(sleepTimer);
  if (minutes == null) return set({ sleepAt: null });
  const at = Date.now() + minutes * 60_000;
  set({ sleepAt: at });
  sleepTimer = setTimeout(() => {
    el?.pause();
    set({ sleepAt: null });
  }, minutes * 60_000);
}

// ───────────── Media Session（键盘媒体键、系统控制中心、安卓通知栏） ─────────────

function updateMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const { work, episode } = state;
  if (!work || !episode) return;
  const artwork = work.coverUrl ? [{ src: new URL(work.coverUrl, location.href).href }] : [];
  navigator.mediaSession.metadata = new MediaMetadata({ title: episode.title, artist: work.author ?? work.narrator ?? "", album: work.title, artwork });
}

export function installMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const ms = navigator.mediaSession;
  const handle = (action: MediaSessionAction, fn: MediaSessionActionHandler) => {
    try {
      ms.setActionHandler(action, fn);
    } catch {}
  };
  handle("play", start);
  handle("pause", () => el?.pause());
  handle("seekbackward", (d) => skip(-(d.seekOffset ?? SKIP_BACK)));
  handle("seekforward", (d) => skip(d.seekOffset ?? SKIP_FORWARD));
  handle("seekto", (d) => d.seekTime != null && seek(d.seekTime));
  handle("previoustrack", () => stepChapter(-1));
  handle("nexttrack", () => stepChapter(1));
  // 系统控件上的进度条：位置变了就同步一次（timeupdate 一秒好几次，这里只在整秒变化时更新）
  let lastSec = -1;
  subscribe(() => {
    ms.playbackState = state.asset ? (state.playing ? "playing" : "paused") : "none";
    const sec = Math.floor(state.time);
    if (sec === lastSec || !state.duration || !Number.isFinite(state.duration)) return;
    lastSec = sec;
    try {
      ms.setPositionState({ duration: state.duration, position: Math.min(state.time, state.duration), playbackRate: state.rate });
    } catch {}
  });
}

/** 画中画（只有视频能用） */
export async function togglePictureInPicture() {
  if (!el) return;
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else await el.requestPictureInPicture();
  } catch {}
}
/** 视频是横的（还没读到尺寸时当横的） */
export const videoIsLandscape = () => !el || !el.videoWidth || el.videoWidth >= el.videoHeight;

// ───────────── 拖动预览 ─────────────
// 在画面上拖进度：开始时先暂停（边播边跳声音会一顿一顿的），拖动中隔一会儿跳一下让画面跟着变，松手再精确定位、恢复播放

let scrub: { start: number; resume: boolean; last: number; target: number | null; timer: ReturnType<typeof setTimeout> | undefined } | null = null;
const PREVIEW_EVERY_MS = 160;

export function beginScrub() {
  if (!el || !live || scrub) return;
  scrub = { start: position(), resume: !el.paused, last: 0, target: null, timer: undefined };
  if (!el.paused) el.pause();
}

function flushPreview() {
  if (!el || !scrub || scrub.target == null) return;
  scrub.last = Date.now();
  const t = scrub.target;
  scrub.target = null;
  if (el.readyState < HTMLMediaElement.HAVE_METADATA) return;
  pendingSeek = null;
  // fastSeek 跳到最近的关键帧，快很多；不支持就普通跳
  if (typeof el.fastSeek === "function") el.fastSeek(t);
  else el.currentTime = t;
}

/** 拖动中：低频预览 */
export function previewSeek(t: number) {
  if (!scrub) return;
  scrub.target = t;
  clearTimeout(scrub.timer);
  const wait = PREVIEW_EVERY_MS - (Date.now() - scrub.last);
  if (wait <= 0) flushPreview();
  else scrub.timer = setTimeout(flushPreview, wait);
}

/** 松手：t = null 表示取消（回到原处不动） */
export function endScrub(t: number | null) {
  if (!scrub) return;
  const { start: from, resume, timer } = scrub;
  clearTimeout(timer);
  scrub = null;
  if (t != null) seek(t);
  else if (el && pendingSeek == null && el.currentTime !== from) el.currentTime = from;
  if (resume) start();
}
export const pipSupported = () => typeof document !== "undefined" && document.pictureInPictureEnabled === true;

// ───────────── 长按加速、缓冲 ─────────────

/** 长按画面时的临时速率；null = 没在加速 */
let boosting: number | null = null;
/** 长按画面临时加速：平时 2×，已经 ≥ 2× 时 3×；不记成用户的倍速，松手（boost(false)）回到原来的速率。返回加速到多少 */
export function boost(on: boolean): number | null {
  if (!el) return null;
  if (on) {
    boosting = state.rate >= 2 ? 3 : 2;
    el.playbackRate = boosting;
    return boosting;
  }
  if (boosting == null) return null;
  el.playbackRate = state.rate;
  // ratechange 是异步派发的：等它过去再清标记
  setTimeout(() => (boosting = null), 0);
  return null;
}

/** 当前位置所在的已缓冲区间到哪（秒）；没有就 null */
export function bufferedEnd(): number | null {
  if (!el) return null;
  const t = position();
  for (let i = 0; i < el.buffered.length; i++) {
    if (el.buffered.start(i) <= t + 0.5 && t <= el.buffered.end(i) + 1) return el.buffered.end(i);
  }
  return null;
}
