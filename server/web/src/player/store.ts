/**
 * 播放器状态（整个页面一个）：一个常驻的 <video> 元素（音频也用它放，切到视频不用换元素），由 Player 组件挂上来。
 * 直接播 /assets/:id/stream，不转码；Cookie 鉴权，链接里不带令牌。
 * 一集有多个资源时按 timelineGroup 在音频、视频之间切换，从同一秒继续；播完自动下一集。
 * 进度每几秒写一次本地（progress.ts），暂停、切集、关页面时也写。
 */
import { useSyncExternalStore } from "react";
import type { Asset, Chapter, Episode, WorkDetail } from "../types";
import { getProgress, saveProgress } from "./progress";
import { animate } from "../../../admin/src/ui/motion";
import { exitFullscreen } from "./screen";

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
  /** 放不了：unsupported = 浏览器不支持格式或解码失败；network = 连不上服务器（可以重试） */
  failed: false | "unsupported" | "network";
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
let pendingSeek: number | null = null;
let lastSave = 0;

export function attach(video: HTMLVideoElement) {
  el = video;
  el.preload = "metadata";
  el.defaultPlaybackRate = state.rate;
  el.playbackRate = state.rate;
  const on = (type: string, fn: () => void) => video.addEventListener(type, fn);
  on("loadedmetadata", () => {
    if (pendingSeek != null && Number.isFinite(pendingSeek)) video.currentTime = Math.min(pendingSeek, Math.max(0, video.duration - 1));
    pendingSeek = null;
    video.playbackRate = state.rate;
    set({ duration: video.duration || state.asset?.duration || 0, failed: false });
  });
  on("durationchange", () => set({ duration: video.duration || state.asset?.duration || 0 }));
  on("timeupdate", () => {
    set({ time: video.currentTime });
    if (Date.now() - lastSave > SAVE_EVERY_MS) save();
  });
  on("play", () => set({ playing: true }));
  on("playing", () => set({ waiting: false }));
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
    next(true);
  });
  on("error", () => {
    if (!video.getAttribute("src")) return;
    set({ playing: false, waiting: false, failed: video.error?.code === MediaError.MEDIA_ERR_NETWORK ? "network" : "unsupported" });
    // 浏览器把 HTTP 失败、连接失败也常报成「格式不支持」：问一下服务端，连不上或 5xx 就当网络问题
    if (video.error?.code !== MediaError.MEDIA_ERR_NETWORK) void checkReachable(video.currentSrc || video.src);
  });
  on("ratechange", () => {
    // 切换资源后浏览器会把速率重置成 defaultPlaybackRate；这里只同步用户在系统控件上改的速率
    // 长按画面临时加速（boost）不算用户改速率
    if (boosting == null && video.playbackRate !== state.rate && video.readyState > 0) setRate(video.playbackRate);
  });
  // 关页面、切到后台：把最新进度写下去
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && save());
}

/** 当前位置：元数据还没读到时（刚换集、刷新后、出错了）el.currentTime 还是 0，要用等着跳过去的位置 */
const position = () => pendingSeek ?? el?.currentTime ?? 0;

/** 浏览器说「格式不支持」时再问一下服务端：连不上或服务端出错（5xx）改成网络问题，能重试 */
async function checkReachable(src: string) {
  if (!src) return;
  let network = false;
  try {
    const res = await fetch(src, { method: "HEAD", credentials: "same-origin" });
    network = res.status >= 500;
  } catch {
    network = true;
  }
  if (network && state.failed === "unsupported" && state.asset && src.endsWith(state.asset.streamUrl)) set({ failed: "network" });
}

function save() {
  const { work, episode, asset } = state;
  if (!work || !episode || !asset || !el || !el.currentSrc) return;
  // 最后一集播完已经记成「听完」（next）：播完停在结尾时关页面、切后台不能再用没带 finished 的记录盖掉
  if (el.ended && getProgress(work.id)?.finished && getProgress(work.id)?.episodeId === episode.id) return;
  lastSave = Date.now();
  const duration = el.duration || asset.duration || 0;
  saveProgress({ workId: work.id, episodeId: episode.id, assetId: asset.id, position: position(), duration, updatedAt: Date.now() });
}

// ───────────── 操作 ─────────────

/**
 * 播放某部作品的某一集。不给 at 时，如果这集就是上次听到的那集，从上次的位置继续。
 * autoplay=false 只装好不播（刷新页面后恢复上次的播放条）。
 * 视频要看得见：点了播放视频就展开播放页（reveal=false 不展开：迷你条上自动接着放下一集时）。
 */
export function playEpisode(work: WorkDetail, episodeId: string, opts: { assetId?: string; at?: number; autoplay?: boolean; reveal?: boolean } = {}) {
  const episode = work.episodes.find((e) => e.id === episodeId);
  if (!episode || !el) return;
  if (state.episode && state.asset && state.episode.id !== episode.id) save();
  const prev = getProgress(work.id);
  const resume = prev && !prev.finished && prev.episodeId === episode.id ? prev : undefined;
  const asset = pickAsset(episode, opts.assetId ?? resume?.assetId);
  let at = opts.at ?? resume?.position ?? 0;
  if (resume && resume.duration > 0 && at > resume.duration - DONE_TAIL) at = 0;
  set({ work, episode, asset, time: at, duration: asset?.duration ?? 0, failed: asset == null ? "unsupported" : false, waiting: false });
  updateMediaSession();
  if (!asset) {
    pendingSeek = null;
    el.removeAttribute("src");
    el.load();
    return;
  }
  pendingSeek = at;
  el.src = asset.streamUrl;
  el.load();
  if (opts.autoplay !== false) void el.play().catch(() => set({ playing: false }));
  if (asset.mediaType === "video" && opts.autoplay !== false && opts.reveal !== false && !state.expanded) void setExpanded(true);
  // 先记一笔：哪怕马上关页面，继续收听里也有这部
  saveProgress({ workId: work.id, episodeId: episode.id, assetId: asset.id, position: at, duration: asset.duration ?? 0, updatedAt: Date.now() });
}

/** 换成同一集的另一个资源（音频 ↔ 视频），从同一秒继续 */
export function switchAsset(assetId: string) {
  const { work, episode, playing } = state;
  if (!work || !episode || !el) return;
  playEpisode(work, episode.id, { assetId, at: position(), autoplay: playing });
}

/** 连不上服务器之后重试：重新加载这个资源，回到原来的位置接着放 */
export function retry() {
  const { work, episode, asset } = state;
  if (!work || !episode || !asset || !el) return;
  playEpisode(work, episode.id, { assetId: asset.id, at: position(), reveal: false });
}

export function toggle() {
  if (!el || !state.asset) return;
  if (el.paused) void el.play().catch(() => {});
  else el.pause();
}
export const pause = () => el?.pause();

export function seek(t: number) {
  if (!el || !state.asset) return;
  // 元数据还没读到：记下来，loadedmetadata 时再跳（不然会被 pendingSeek 盖回去）
  if (el.readyState < HTMLMediaElement.HAVE_METADATA) {
    pendingSeek = Math.max(0, t);
    set({ time: pendingSeek });
    return;
  }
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

/** 下一集（auto：自动播完接着放）。没有下一集时，auto 记作听完 */
export function next(auto = false) {
  const { work, episode } = state;
  if (!work || !episode) return;
  const i = work.episodes.findIndex((e) => e.id === episode.id);
  const nextEp = work.episodes.slice(i + 1).find(hasMedia);
  // 自动接下一集：播放页收着就继续收着（视频在后台出声，点迷你条再看）
  if (nextEp) playEpisode(work, nextEp.id, { at: 0, reveal: !auto }); else if (auto && state.asset) {
    saveProgress({ workId: work.id, episodeId: episode.id, assetId: state.asset.id, position: 0, duration: state.duration, updatedAt: Date.now(), finished: true });
  }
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

/** 展开 / 收起播放页。animate: false 用在手指拖下去关掉的时候（播放页已经跟着手指落下去了） */
export function setExpanded(expanded: boolean, opts: { animate?: boolean } = {}): Promise<void> {
  if (state.expanded === expanded) return Promise.resolve();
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
  el?.pause();
  el?.removeAttribute("src");
  el?.load();
  clearSleep();
  const reset = () => set({ work: null, episode: null, asset: null, playing: false, time: 0, duration: 0, expanded: false, failed: false });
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
  handle("play", () => void el?.play().catch(() => {}));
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
  if (!el || !state.asset || scrub) return;
  scrub = { start: el.currentTime, resume: !el.paused, last: 0, target: null, timer: undefined };
  if (!el.paused) el.pause();
}

function flushPreview() {
  if (!el || !scrub || scrub.target == null) return;
  scrub.last = Date.now();
  const t = scrub.target;
  scrub.target = null;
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
  const { start, resume, timer } = scrub;
  clearTimeout(timer);
  scrub = null;
  seek(t ?? start);
  if (resume) void el?.play().catch(() => {});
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
  const t = el.currentTime;
  for (let i = 0; i < el.buffered.length; i++) {
    if (el.buffered.start(i) <= t + 0.5 && t <= el.buffered.end(i) + 1) return el.buffered.end(i);
  }
  return null;
}
