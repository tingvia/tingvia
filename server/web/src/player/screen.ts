/**
 * 视频全屏：把整个视频舞台（画面 + 我们自己的控件）放进浏览器全屏；浏览器不让（iPhone 的 Safari 只能全屏 <video> 本身、
 * 或者自动全屏时已经过了用户手势的有效期）就退回「影院模式」：页面内用 CSS 铺满窗口，控件照样是我们的。
 * 手机上横向视频顺带试着锁横屏，不支持就算了。
 */
import { useSyncExternalStore } from "react";

export type ScreenMode = "off" | "native" | "theater";

let mode: ScreenMode = "off";
let stage: HTMLElement | null = null;
const listeners = new Set<() => void>();
function setMode(m: ScreenMode) {
  if (m === mode) return;
  mode = m;
  for (const fn of listeners) fn();
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const getScreenMode = () => mode;

// ── 锁定（全屏时防误触）：键盘 F / Esc（影院模式）也不响应 ──
let locked = false;
/** 进全屏时为横向视频锁过横屏：解锁屏幕后保持横屏 */
let landscapeLocked = false;
export const isLocked = () => locked;
export function setLocked(on: boolean) {
  if (on === locked) return;
  locked = on;
  if (on) {
    // 钉住当前方向（只有安卓 Chrome 全屏时支持，其他浏览器静默失败）
    const o = screen.orientation as (ScreenOrientation & { lock?: (o: string) => Promise<void> }) | undefined;
    if (o?.lock) o.lock(o.type.startsWith("landscape") ? "landscape" : "portrait").catch(() => {});
  } else if (mode !== "off" && !landscapeLocked) unlockOrientation();
  for (const fn of listeners) fn();
}
export const useLocked = () => useSyncExternalStore(subscribe, () => locked);
export const useScreenMode = () => useSyncExternalStore(subscribe, () => mode);

/** 视频舞台挂上来时登记（只有一个） */
export function registerStage(el: HTMLElement) {
  stage = el;
  const onChange = () => {
    if (document.fullscreenElement === stage) setMode("native");
    else if (mode === "native") {
      setLocked(false);
      setMode("off");
      unlockOrientation();
    }
  };
  document.addEventListener("fullscreenchange", onChange);
  return () => {
    document.removeEventListener("fullscreenchange", onChange);
    if (stage === el) stage = null;
  };
}

/** 每次进、退全屏加一：进全屏要等浏览器答复，等的时候又退出了（接下来是音频、停止播放），答复回来就作废 */
let request = 0;

/** landscape：视频是横的，手机上顺带锁横屏 */
export async function enterFullscreen(opts: { landscape?: boolean } = {}) {
  if (!stage || mode !== "off") return;
  const mine = ++request;
  let native = false;
  if (typeof stage.requestFullscreen === "function" && document.fullscreenEnabled !== false) {
    try {
      await stage.requestFullscreen({ navigationUI: "hide" });
      native = true;
    } catch {}
  }
  if (mine !== request) {
    if (native && document.fullscreenElement === stage) await document.exitFullscreen().catch(() => {});
    return;
  }
  if (!native) setMode("theater");
  if (opts.landscape && matchMedia("(pointer: coarse)").matches) {
    // 只有全屏状态下才允许锁方向（Chrome 安卓）；iOS 没有这个接口
    try {
      await (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.("landscape");
      landscapeLocked = true;
    } catch {}
  }
}

export async function exitFullscreen() {
  request++;
  if (mode === "off") return;
  setLocked(false);
  unlockOrientation();
  if (document.fullscreenElement) {
    try {
      await document.exitFullscreen();
    } catch {}
  }
  setMode("off");
}

export const toggleFullscreen = (opts: { landscape?: boolean } = {}) => (mode === "off" ? enterFullscreen(opts) : exitFullscreen());

function unlockOrientation() {
  landscapeLocked = false;
  try {
    screen.orientation?.unlock?.();
  } catch {}
}
