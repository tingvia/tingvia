// 视频舞台：画面 + 我们自己的控件（不用浏览器自带的 controls，网页全屏、影院模式、内嵌时都是同一套）。
// 设计和 iOS 的 VideoControls 一致（2026-12-07 重设计）：
// - 内嵌（播放页里）：下面的面板已经有整套控制，画面上只留画中画、全屏两个角钮，播放键只在暂停 / 缓冲时出现。
// - 全屏：顶栏（退出全屏、标题、画中画 + 隔空播放）、左边竖向居中的锁（触屏才有）、中间白色玻璃三键、
//   底部一条玻璃控制条（时间 · 进度 · 剩余 · 倍速 · 选集 · 下一集）。按画面实际位置摆：上下黑边够高就放进黑边，
//   压在画面上时才加渐变、玻璃垫黑。进度条保不住 360px 时控制条分两行。
// 手势：点一下显示 / 隐藏控件（鼠标点一下是播放 / 暂停），双击左右半边快退快进（连着点会累加），
// 任何地方横着拖都是拖进度：按每次移动的距离累加，手指离屏幕下边越远越精细（4 档）；全屏时往下滑退出全屏；
// 长按临时 2×（已经 ≥ 2× 时 3×），松手恢复；全屏双指捏合在铺满 / 完整画面之间切换。
// 锁定：触摸、拖动、长按、F 键、影院模式的 Esc 都不响应，点画面只露出琥珀色的锁，按住 0.5 秒解锁。
// 开始播放 2.5 秒后自动全屏（每个视频一次，和 App 一样）；浏览器不让就退回影院模式（页面内铺满）。
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { cx } from "../../../admin/src/ui/kit";
import { fmtDur } from "../format";
import { t } from "../i18n";
import type { Chapter, WorkDetail } from "../types";
import { IconAirPlay, IconChevronDown, IconClose, IconExitFullscreen, IconFullscreen, IconList, IconLock, IconLockOpen, IconNextTrack, IconPause, IconPip, IconPlay, IconSkip } from "../ui/icons";
import { enterFullscreen, exitFullscreen, getScreenMode, isLocked, registerStage, setLocked, toggleFullscreen, useLocked, useScreenMode } from "./screen";
import {
  beginScrub,
  boost,
  bufferedEnd,
  chapterIndex,
  endScrub,
  getPlayer,
  mediaAssets,
  next,
  pipSupported,
  playEpisode,
  previewSeek,
  RATES,
  seek,
  setRate,
  skip,
  SKIP_BACK,
  SKIP_FORWARD,
  toggle,
  togglePictureInPicture,
  usePlayer,
  videoIsLandscape,
} from "./store";

/** 播放着不动这么久，控件自己隐藏 */
const HIDE_AFTER_MS = 3000;
/** 开始播放后多久自动全屏 */
const AUTO_FULLSCREEN_MS = 2500;
/** 按住多久算长按（临时加速）、按住锁多久解锁 */
const LONG_PRESS_MS = 500;
/** 手指离视口底部的距离（占视口高度的比例）到这几条线换一档 */
const TIER_LINES = [0.3, 0.5, 0.7];
/** 每档的灵敏度：整宽 = 整段时长 × 这个倍数 */
const TIER_SCALE = [1, 1 / 4, 1 / 16, 1 / 64];
/** 再精细也不低于这个（秒 / 像素），否则短视频拖半天不动 */
const MIN_SECONDS_PER_PX = 0.05;

/** 焦点在进度条上时，方向键、翻页键一次走多少秒 */
const KEY_STEP = 5;
const KEY_PAGE = 60;

const tierAt = (clientY: number) => {
  const r = (window.innerHeight - clientY) / Math.max(1, window.innerHeight);
  return TIER_LINES.filter((line) => r >= line).length;
};

/** 精细拖动时显示到 0.1 秒 */
const fmtFine = (s: number, fine: boolean) => {
  if (!fine) return fmtDur(s);
  const whole = Math.floor(s);
  return `${fmtDur(whole)}.${Math.floor((s - whole) * 10)}`;
};

/** 左边锁按钮的 x：黑边够宽就整个放在黑边里，否则整个落在画面上，不骑在黑边交界 */
const lockLeft = (rect: Rect, safe: Insets, roomy: boolean, size: number) => {
  const inset = safe.l + (roomy ? 20 : 32);
  return rect.x >= inset + size + 8 ? inset : Math.max(inset, rect.x + 16);
};

/** 有触屏（锁定防误触只对触屏有意义；鼠标、键盘用不着） */
const hasTouch = () => typeof matchMedia !== "undefined" && matchMedia("(any-pointer: coarse)").matches;

type Gesture = {
  id: number;
  type: string;
  x0: number;
  y0: number;
  x: number;
  dy: number;
  kind: "pending" | "scrub" | "swipe" | "boost" | "none";
  value: number;
  start: number;
  /** 秒 / 像素（整宽 = 整段时长），按开始拖时舞台的宽度算 */
  base: number;
  tier: number;
};

type Rect = { x: number; y: number; w: number; h: number };
type Insets = { t: number; r: number; b: number; l: number };
type Toast = { key: number; text: string; icon: "lock" | "fill" };

/** 元素的大小（ResizeObserver） */
function useSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/** 刘海、圆角、手势条的安全区（env(safe-area-inset-*) 只能在 CSS 里拿到：放一个看不见的元素量） */
function useSafeArea(active: boolean): Insets {
  const [insets, setInsets] = useState<Insets>({ t: 0, r: 0, b: 0, l: 0 });
  useEffect(() => {
    if (!active) return;
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;inset:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
    document.body.appendChild(probe);
    const measure = () => {
      const s = getComputedStyle(probe);
      setInsets({ t: parseFloat(s.paddingTop) || 0, r: parseFloat(s.paddingRight) || 0, b: parseFloat(s.paddingBottom) || 0, l: parseFloat(s.paddingLeft) || 0 });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
      probe.remove();
    };
  }, [active]);
  return insets;
}

export function VideoStage({ video, work, visible, autoFullscreen }: { video: RefObject<HTMLVideoElement | null>; work: WorkDetail | null; visible: boolean; autoFullscreen: boolean }) {
  const stage = useRef<HTMLDivElement>(null);
  const mode = useScreenMode();
  const full = mode !== "off";
  const locked = useLocked();
  const playing = usePlayer((s) => s.playing);
  const waiting = usePlayer((s) => s.waiting);
  const expanded = usePlayer((s) => s.expanded);
  const asset = usePlayer((s) => s.asset);
  const episode = usePlayer((s) => s.episode);
  const failed = usePlayer((s) => s.failed);
  const size = useSize(stage);
  const safe = useSafeArea(full);

  useEffect(() => registerStage(stage.current!), []);

  // 画面原始尺寸：算画面在舞台里实际占的区域（适应时的黑边）
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const read = () => setNatural({ w: v.videoWidth, h: v.videoHeight });
    v.addEventListener("loadedmetadata", read);
    v.addEventListener("resize", read);
    read();
    return () => {
      v.removeEventListener("loadedmetadata", read);
      v.removeEventListener("resize", read);
    };
  }, [video]);

  // ── 控件显示 / 隐藏 ──
  const [shown, setShown] = useState(true);
  const [pokes, setPokes] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [hud, setHud] = useState<{ value: number; start: number; tier: number } | null>(null);
  const [barDrag, setBarDrag] = useState<number | null>(null);
  const lastPoke = useRef(0);
  const poke = () => {
    lastPoke.current = performance.now();
    setShown(true);
    setPokes((n) => n + 1);
  };
  useEffect(() => {
    if (!shown || !playing || waiting || menuOpen || listOpen || hud || barDrag != null) return;
    const id = setTimeout(() => setShown(false), HIDE_AFTER_MS);
    return () => clearTimeout(id);
  }, [shown, playing, waiting, menuOpen, listOpen, hud, barDrag, pokes]);
  // 暂停了、换了集：控件出来
  useEffect(() => {
    if (!playing) setShown(true);
  }, [playing, asset?.id]);

  // ── 铺满 / 完整画面（只在全屏）、提示小胶囊 ──
  const [fill, setFill] = useState(false);
  useEffect(() => {
    if (!full) {
      setFill(false);
      setListOpen(false);
    }
  }, [full]);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const showToast = (text: string, icon: Toast["icon"]) => {
    setToast((old) => ({ key: (old?.key ?? 0) + 1, text, icon }));
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 1600);
  };

  // ── 锁定 ──
  const [lockHint, setLockHint] = useState(false);
  const [lockPokes, setLockPokes] = useState(0);
  useEffect(() => {
    if (!lockHint) return;
    const id = setTimeout(() => setLockHint(false), HIDE_AFTER_MS);
    return () => clearTimeout(id);
  }, [lockHint, lockPokes]);
  // 按住解锁、抬手时浏览器补发的 click 会落到同一位置刚出现的「锁定」按钮上：刚解锁的一会儿不接受上锁
  const unlockedAt = useRef(0);
  const lock = () => {
    if (performance.now() - unlockedAt.current < 700) return;
    setListOpen(false);
    setMenuOpen(false);
    setLockHint(false);
    setLocked(true);
    showToast(t("屏幕已锁定"), "lock");
    navigator.vibrate?.(10);
  };
  const unlock = () => {
    unlockedAt.current = performance.now();
    setLocked(false);
    setLockHint(false);
    setToast(null);
    navigator.vibrate?.(10);
    poke();
  };
  // 进画中画：自动解锁（退出全屏时 screen.ts 自己解锁；放完且没有下一集由 store 的 ended 解锁）
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const onPip = () => setLocked(false);
    v.addEventListener("enterpictureinpicture", onPip);
    return () => v.removeEventListener("enterpictureinpicture", onPip);
  }, [video]);

  // ── 长按临时加速 ──
  const [boostRate, setBoostRate] = useState<number | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const endBoost = () => {
    clearTimeout(pressTimer.current);
    if (boost(false) === null) setBoostRate(null);
  };
  useEffect(() => () => void boost(false), []);

  // ── 自动全屏：每个视频一次；用户自己进过全屏（又退出了）也算 ──
  const autoDone = useRef<string | null>(null);
  useEffect(() => {
    if (full && asset) autoDone.current = asset.id;
  }, [full, asset]);
  useEffect(() => {
    if (!autoFullscreen || !visible || !asset || !playing || waiting || failed || !expanded || full || menuOpen || autoDone.current === asset.id) return;
    const id = setTimeout(() => {
      if (document.visibilityState !== "visible" || document.pictureInPictureElement) return;
      autoDone.current = asset.id;
      void enterFullscreen({ landscape: videoIsLandscape() });
    }, AUTO_FULLSCREEN_MS);
    return () => clearTimeout(id);
  }, [autoFullscreen, visible, asset, playing, waiting, failed, expanded, full, menuOpen]);

  // 全屏时按键也让控件出来（锁定时只露出锁）；Esc 先关选集，影院模式下再退影院（捕获阶段拿到，不让它收起播放页）
  const keyState = useRef({ listOpen });
  keyState.current = { listOpen };
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (keyState.current.listOpen) {
          e.stopImmediatePropagation();
          e.preventDefault();
          setListOpen(false);
          return;
        }
        if (getScreenMode() === "theater") {
          e.stopImmediatePropagation();
          e.preventDefault();
          if (!isLocked()) void exitFullscreen();
          else setLockHint(true);
          return;
        }
      }
      if (isLocked()) {
        setLockHint(true);
        setLockPokes((n) => n + 1);
      } else poke();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [full]);

  // ── 双击快退快进 ──
  const tap = useRef<{ t: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const streak = useRef<{ side: -1 | 1; until: number } | null>(null);
  const [ripple, setRipple] = useState<{ side: -1 | 1; n: number; key: number } | null>(null);
  const rippleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const skipSide = (side: -1 | 1) => {
    skip(side < 0 ? -SKIP_BACK : SKIP_FORWARD);
    streak.current = { side, until: performance.now() + 700 };
    setRipple((r) => ({ side, n: r && r.side === side ? r.n + 1 : 1, key: (r?.key ?? 0) + 1 }));
    clearTimeout(rippleTimer.current);
    rippleTimer.current = setTimeout(() => setRipple(null), 750);
  };
  const onTap = (clientX: number, pointerType: string) => {
    if (isLocked()) {
      setLockHint((h) => !h);
      setLockPokes((n) => n + 1);
      return;
    }
    const rect = stage.current!.getBoundingClientRect();
    const side: -1 | 1 = clientX < rect.left + rect.width / 2 ? -1 : 1;
    const now = performance.now();
    if (streak.current && now < streak.current.until && streak.current.side === side) return skipSide(side);
    if (tap.current && now - tap.current.t < 300) {
      clearTimeout(tap.current.timer);
      tap.current = null;
      return skipSide(side);
    }
    const timer = setTimeout(() => {
      tap.current = null;
      if (pointerType === "mouse") {
        toggle();
        poke();
      } else if (shown) setShown(false);
      else poke();
    }, 260);
    tap.current = { t: now, timer };
  };

  // ── 拖动、长按、捏合 ──
  const g = useRef<Gesture | null>(null);
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d0: number; d: number } | null>(null);
  const pinchDistance = () => {
    const [a, b] = [...touches.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const resetSwipe = (animated: boolean) => {
    const el = stage.current;
    if (!el) return;
    el.style.transition = animated ? "transform 380ms cubic-bezier(0.34, 1.3, 0.64, 1), opacity 380ms" : "";
    el.style.transform = "";
    el.style.opacity = "";
  };
  /** 第二根手指按下：前面那根的拖动、下滑、长按都作废，改成捏合 */
  const cancelSingle = () => {
    const d = g.current;
    g.current = null;
    clearTimeout(pressTimer.current);
    if (!d) return;
    if (d.kind === "scrub") {
      endScrub(null);
      setHud(null);
    } else if (d.kind === "swipe") resetSwipe(true);
    else if (d.kind === "boost") endBoost();
  };
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0 || failed) return;
    if (e.pointerType === "touch") touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.current.size >= 2) {
      if (full && !isLocked() && !pinch.current) {
        cancelSingle();
        const d = pinchDistance();
        pinch.current = { d0: d, d };
      }
      return;
    }
    const p = getPlayer();
    const duration = p.duration || 0;
    const width = stage.current!.getBoundingClientRect().width;
    const gesture: Gesture = { id: e.pointerId, type: e.pointerType, x0: e.clientX, y0: e.clientY, x: e.clientX, dy: 0, kind: "pending", value: p.time, start: p.time, base: duration / Math.max(1, width), tier: tierAt(e.clientY) };
    g.current = gesture;
    if (isLocked()) return;
    clearTimeout(pressTimer.current);
    pressTimer.current = setTimeout(() => {
      if (g.current !== gesture || gesture.kind !== "pending" || !getPlayer().playing) return;
      gesture.kind = "boost";
      setBoostRate(boost(true));
      setShown(false);
      navigator.vibrate?.(8);
    }, LONG_PRESS_MS);
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    if (touches.current.has(e.pointerId)) touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current) {
      pinch.current.d = pinchDistance();
      return;
    }
    const d = g.current;
    if (!d || d.id !== e.pointerId) return;
    if (d.kind === "pending") {
      const dx = e.clientX - d.x0;
      const dy = e.clientY - d.y0;
      if (Math.hypot(dx, dy) < 8) return;
      clearTimeout(pressTimer.current);
      if (isLocked()) d.kind = "none";
      else if (Math.abs(dx) > Math.abs(dy) && getPlayer().duration > 0) {
        d.kind = "scrub";
        d.x = e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
        beginScrub();
        setHud({ value: d.value, start: d.start, tier: d.tier });
      } else if (full && dy > 0) {
        d.kind = "swipe";
        e.currentTarget.setPointerCapture(e.pointerId);
        if (stage.current) stage.current.style.transition = "none";
      } else d.kind = "none";
      return;
    }
    if (d.kind === "scrub") {
      const tier = tierAt(e.clientY);
      if (tier !== d.tier) {
        d.tier = tier;
        navigator.vibrate?.(6);
      }
      const perPx = Math.max(d.base * TIER_SCALE[tier]!, MIN_SECONDS_PER_PX);
      const duration = getPlayer().duration;
      d.value = Math.max(0, Math.min(duration, d.value + (e.clientX - d.x) * perPx));
      d.x = e.clientX;
      previewSeek(d.value);
      setHud({ value: d.value, start: d.start, tier });
    } else if (d.kind === "swipe" && stage.current) {
      d.dy = Math.max(0, e.clientY - d.y0);
      stage.current.style.transform = `translateY(${d.dy * 0.6}px) scale(${1 - Math.min(d.dy, 400) / 2400})`;
      stage.current.style.opacity = String(1 - Math.min(d.dy, 400) / 1000);
    }
  };
  const finish = (e: ReactPointerEvent, cancelled: boolean) => {
    touches.current.delete(e.pointerId);
    const p = pinch.current;
    if (p) {
      // 两根手指都抬起来才结束；张开铺满、捏拢回完整画面
      if (touches.current.size > 0) return;
      pinch.current = null;
      const ratio = p.d0 > 0 ? p.d / p.d0 : 1;
      const want = ratio > 1.15 ? true : ratio < 0.87 ? false : null;
      if (!cancelled && want != null && want !== fill) {
        setFill(want);
        showToast(want ? t("铺满屏幕") : t("完整画面"), "fill");
      }
      return;
    }
    const d = g.current;
    if (!d || d.id !== e.pointerId) return;
    g.current = null;
    clearTimeout(pressTimer.current);
    if (d.kind === "boost") endBoost();
    else if (d.kind === "scrub") {
      endScrub(d.value);
      setHud(null);
      poke();
    } else if (d.kind === "swipe") {
      if (!cancelled && d.dy > 100) {
        resetSwipe(false);
        void exitFullscreen();
      } else resetSwipe(true);
    } else if (d.kind === "pending" && !cancelled) onTap(e.clientX, d.type);
  };

  // ── 画面在舞台里实际占的区域（适应时有黑边；铺满时就是整个舞台） ──
  const W = size.w;
  const H = size.h;
  const videoRect: Rect = (() => {
    const whole = { x: 0, y: 0, w: W, h: H };
    if (fill || !natural.w || !natural.h || !W || !H) return whole;
    const aspect = natural.w / natural.h;
    if (W / H > aspect) {
      const w = H * aspect;
      return { x: (W - w) / 2, y: 0, w, h: H };
    }
    const h = W / aspect;
    return { x: 0, y: (H - h) / 2, w: W, h };
  })();

  const hasNext = work && episode ? work.episodes.slice(work.episodes.findIndex((x) => x.id === episode.id) + 1).some((x) => mediaAssets(x).length > 0) : false;
  const roomy = Math.min(W, H) >= 600;
  const chrome = (shown || !playing || menuOpen) && !hud && boostRate == null;
  const fullChromeShown = full && chrome && !locked && !(listOpen && !roomy);
  const pillTop = full ? Math.max(safe.t + 12, videoRect.y + 16) : 12;

  return (
    <div
      ref={stage}
      data-screen={mode}
      data-locked={locked || undefined}
      className={cx(
        "group/stage relative overflow-hidden bg-black select-none",
        !visible ? "hidden" : mode === "theater" ? "fixed inset-0 z-[70]" : mode === "native" ? "size-full" : "aspect-video rounded-[14px] shadow-pop",
        full && !fullChromeShown && !lockHint && "cursor-none",
      )}
      onPointerMove={(e) => {
        // 鼠标、触控板指针一动就显示控件（隔 200ms 才算一次，不每个像素都重绘）
        if (e.pointerType === "mouse" && !g.current && !isLocked() && performance.now() - lastPoke.current > 200) poke();
      }}
      onMouseLeave={() => playing && !menuOpen && !listOpen && setShown(false)}
    >
      {/* 音频也用这个元素放（换资源不用换元素），所以一直挂着，不是视频时整个舞台隐藏 */}
      <video ref={video} playsInline className={cx("size-full", full && fill ? "object-cover" : "object-contain")} />
      {visible && (
        <>
          {/* 手势层：在控件底下，铺满画面。内嵌时竖着划交给页面滚动 */}
          <div
            aria-hidden
            className="absolute inset-0"
            style={{ touchAction: full ? "none" : "pan-y" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(e) => finish(e, false)}
            onPointerCancel={(e) => finish(e, true)}
            onContextMenu={(e) => e.preventDefault()}
          />

          {/* 双击快退快进的波纹 */}
          {ripple && (
            <div key={ripple.key} aria-hidden className={cx("pointer-events-none absolute inset-y-0 grid w-1/2 place-items-center", ripple.side < 0 ? "left-0" : "right-0")}>
              <div className={cx("absolute inset-y-[-20%] w-[130%] bg-white/10 skip-ripple", ripple.side < 0 ? "right-0 rounded-r-[50%]" : "left-0 rounded-l-[50%]")} />
              <div className="relative flex flex-col items-center gap-1 text-white">
                <IconSkip dir={ripple.side} seconds={ripple.side < 0 ? SKIP_BACK : SKIP_FORWARD} size={34} />
                <span className="text-sm font-semibold tabular-nums">{t(ripple.side < 0 ? "后退 {n} 秒" : "前进 {n} 秒", { n: ripple.n * (ripple.side < 0 ? SKIP_BACK : SKIP_FORWARD) })}</span>
              </div>
            </div>
          )}

          {/* 控件藏着时还在缓冲：只露一个转圈 */}
          {waiting && !hud && !(full ? fullChromeShown : chrome) && (
            <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center">
              <span className="size-12 animate-spin rounded-full border-[3px] border-white/25 border-t-white" />
            </div>
          )}

          {hud && <ScrubHud {...hud} duration={getPlayer().duration} chapters={asset?.chapters ?? null} big={full} />}

          {full ? (
            <FullChrome
              shown={fullChromeShown}
              size={{ w: W, h: H }}
              rect={videoRect}
              safe={safe}
              work={work}
              hasNext={hasNext}
              listOpen={listOpen}
              setListOpen={(o) => {
                setListOpen(o);
                poke();
              }}
              onMenu={(o) => {
                setMenuOpen(o);
                poke();
              }}
              barDrag={barDrag}
              setBarDrag={setBarDrag}
              poke={poke}
              onLock={hasTouch() ? lock : undefined}
              video={video}
            />
          ) : (
            <InlineChrome shown={chrome} small={W < 360} poke={poke} />
          )}

          {/* 全屏控件藏起来时：画面底边一道细进度 */}
          {full && !fullChromeShown && !hud && <ProgressLine rect={videoRect} />}

          {/* 锁定：点画面只露出左边的锁（按住解锁）；暂停着的话顺便说一声 */}
          {full && locked && lockHint && (
            <HoldToUnlock
              size={roomy ? 52 : 48}
              style={{ left: lockLeft(videoRect, safe, roomy, roomy ? 52 : 48), top: videoRect.y + videoRect.h / 2 - (roomy ? 26 : 24) }}
              touched={() => setLockPokes((n) => n + 1)}
              unlock={unlock}
            />
          )}

          {/* 提示小胶囊：屏幕已锁定 / 铺满 / 长按加速 / 锁定时暂停着 */}
          <div className="pointer-events-none absolute inset-x-0 flex justify-center" style={{ top: pillTop }} role="status" aria-live="polite">
            {boostRate != null ? (
              <Pill key="boost">
                <IconFastForward />
                {t("{rate} 倍速中", { rate: `${boostRate}×` })}
              </Pill>
            ) : toast ? (
              <Pill key={toast.key}>
                {toast.icon === "lock" ? <IconLock size={16} /> : <IconFullscreen size={16} />}
                {toast.text}
              </Pill>
            ) : full && locked && lockHint && !playing ? (
              <Pill key="paused">
                <IconPause size={15} />
                {t("已暂停")}
              </Pill>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

// ───────────── 内嵌 ─────────────

/** 内嵌：画面上只有画中画、全屏两个角钮；播放键只在暂停 / 缓冲时出现（画面上一眼看出停着），不和下面面板的琥珀播放键重复 */
function InlineChrome({ shown, small, poke }: { shown: boolean; small: boolean; poke: () => void }) {
  const playing = usePlayer((s) => s.playing);
  const waiting = usePlayer((s) => s.waiting);
  return (
    <div className={cx("pointer-events-none absolute inset-0 text-white transition-opacity duration-300", shown ? "opacity-100 [&_button]:pointer-events-auto" : "opacity-0")}>
      {pipSupported() && (
        <GlassButton label={t("画中画")} onClick={() => void togglePictureInPicture()} size={36} className="absolute top-2.5 right-2.5">
          <IconPip size={16} />
        </GlassButton>
      )}
      <GlassButton label={t("全屏")} onClick={() => void toggleFullscreen({ landscape: videoIsLandscape() })} size={36} className="absolute right-2.5 bottom-2.5">
        <IconFullscreen size={16} />
      </GlassButton>
      {(!playing || waiting) && (
        <div className="absolute inset-0 m-auto size-fit">
          <PlayPauseButton size={small ? 54 : 62} poke={poke} />
        </div>
      )}
    </div>
  );
}

// ───────────── 全屏 ─────────────

function FullChrome({
  shown,
  size,
  rect,
  safe,
  work,
  hasNext,
  listOpen,
  setListOpen,
  onMenu,
  barDrag,
  setBarDrag,
  poke,
  onLock,
  video,
}: {
  shown: boolean;
  size: { w: number; h: number };
  rect: Rect;
  safe: Insets;
  work: WorkDetail | null;
  hasNext: boolean;
  listOpen: boolean;
  setListOpen: (open: boolean) => void;
  onMenu: (open: boolean) => void;
  barDrag: number | null;
  setBarDrag: (v: number | null) => void;
  poke: () => void;
  onLock?: () => void;
  video: RefObject<HTMLVideoElement | null>;
}) {
  const episode = usePlayer((s) => s.episode);
  const time = usePlayer((s) => s.time);
  const duration = usePlayer((s) => s.duration);
  const chapters = usePlayer((s) => s.asset?.chapters ?? null);
  const { w: W, h: H } = size;
  const roomy = Math.min(W, H) >= 600;
  const short = H < 400;
  const sideInset = safe.l + (roomy ? 20 : 32);

  // 底栏：进度条能保住 360px 时一行（胶囊），否则两行
  const barMax = Math.min(W - safe.l - safe.r - 32, 1040);
  const oneRow = barMax - (roomy ? 340 : 300) >= 360;
  const barH = oneRow ? (roomy ? 58 : 52) : 100;
  const topH = 52;
  const topBand = rect.y;
  const bottomBand = H - (rect.y + rect.h);
  const topInBand = topBand >= Math.max(safe.t, 8) + topH + 12;
  const bottomInBand = bottomBand >= safe.b + barH + 20;
  // 黑边很高（竖着的平板）：顶栏、底栏都贴着画面，不跑到屏幕两头
  const topY = topInBand ? (topBand > 160 ? rect.y - 24 - topH : Math.max(safe.t, (topBand - topH) / 2)) : Math.max(safe.t, 10) + 4;
  const bottomY = bottomInBand ? (bottomBand > 160 ? rect.y + rect.h + 24 : rect.y + rect.h + (bottomBand - barH) / 2) : H - Math.max(safe.b, 12) - 8 - barH;
  const midY = rect.y + rect.h / 2;
  const play = roomy ? 88 : short ? 64 : 72;
  const skipSize = roomy ? 64 : short ? 48 : 52;
  const lockSize = roomy ? 52 : 48;
  const lockX = lockLeft(rect, safe, roomy, lockSize);
  // 三键之间的距离：窄屏（竖着的手机）收紧，不压到左边的锁
  const room = W - 2 * (lockX + lockSize + 12);
  const gap = Math.max(14, Math.min(roomy ? 80 : 48, (room - 2 * skipSize - play) / 2));
  const value = barDrag ?? time;
  const ci = chapterIndex(chapters, value);
  const sub = [work?.title, ci >= 0 && chapters && chapters.length > 1 ? chapters[ci]!.title : null].filter(Boolean).join(" · ");

  const airplay = useAirPlay(video);
  const live = shown ? "[&_button]:pointer-events-auto [&_[role=slider]]:pointer-events-auto" : "";
  const elapsed = <span className="text-[13px] font-semibold tabular-nums">{fmtDur(value)}</span>;
  const remaining = <span className="text-[13px] font-semibold text-white/70 tabular-nums">-{fmtDur(Math.max(0, duration - value))}</span>;
  const scrubber = (
    <VideoScrubber
      onVideo
      onDrag={(v) => {
        setBarDrag(v);
        poke();
      }}
    />
  );
  const tools = (
    <div className="flex shrink-0 items-center gap-0.5">
      <StageRate onOpen={onMenu} />
      {work && (
        <div className="relative">
          <BarButton label={t("选集")} pressed={listOpen} onClick={() => setListOpen(!listOpen)}>
            <IconList size={20} />
          </BarButton>
          {/* 平板、电脑：锚在按钮上的小弹窗；手机见下面的侧边面板 */}
          {listOpen && roomy && (
            <ListPopover onClose={() => setListOpen(false)} maxHeight={Math.min(560, bottomY - Math.max(safe.t, 12) - 16)}>
              <StageList work={work} onPicked={() => setListOpen(false)} />
            </ListPopover>
          )}
        </div>
      )}
      {hasNext && (
        <BarButton label={t("下一集")} onClick={() => next()}>
          <IconNextTrack size={20} />
        </BarButton>
      )}
      {/* 退出全屏：和内嵌时全屏按钮同一个位置（右下角），进出都在这里 */}
      <BarButton label={t("退出全屏")} onClick={() => void exitFullscreen()}>
        <IconExitFullscreen size={19} />
      </BarButton>
    </div>
  );

  return (
    <>
      <div className={cx("pointer-events-none absolute inset-0 text-white transition-opacity duration-300", shown ? "opacity-100" : "opacity-0", live)} aria-hidden={!shown}>
        {/* 渐变只压在画面上（黑边上压暗没有意义） */}
        {!topInBand && (
          <div
            className="absolute"
            style={{ left: rect.x, top: rect.y, width: rect.w, height: roomy ? 180 : 130, background: "linear-gradient(to bottom, rgb(0 0 0 / 0.75), rgb(0 0 0 / 0.35) 50%, transparent)" }}
          />
        )}
        {!bottomInBand && (
          <div
            className="absolute"
            style={{ left: rect.x, top: rect.y + rect.h - (roomy ? 260 : 180), width: rect.w, height: roomy ? 260 : 180, background: "linear-gradient(to top, rgb(0 0 0 / 0.68), rgb(0 0 0 / 0.3) 50%, transparent)" }}
          />
        )}

        {/* 顶栏：退出全屏、标题；右边画中画 + 隔空播放合成一个胶囊 */}
        <div
          className={cx("absolute flex items-center gap-3.5 transition-transform duration-300", !shown && "-translate-y-2")}
          style={{ top: topY, left: sideInset, right: safe.r + 20, height: topH }}
        >
          <GlassButton label={t("退出全屏")} onClick={() => void exitFullscreen()} size={44} onPicture={!topInBand}>
            <IconChevronDown size={22} />
          </GlassButton>
          <div className="min-w-0 [text-shadow:0_1px_8px_rgb(0_0_0/0.5)]" style={{ maxWidth: W * 0.5 }}>
            <p className={cx("truncate font-semibold", roomy ? "text-[19px]" : "text-[16px]")}>{episode?.title}</p>
            {!short && sub && <p className={cx("truncate text-white/70", roomy ? "text-[14px]" : "text-xs")}>{sub}</p>}
          </div>
          <span className="flex-1" />
          {(pipSupported() || airplay.available) && (
            <div className={cx("flex items-center", !topInBand && "vshadow")}>
              {pipSupported() && (
                <BarButton label={t("画中画")} onClick={() => void togglePictureInPicture()}>
                  <IconPip size={19} />
                </BarButton>
              )}
              {airplay.available && (
                <BarButton label={t("隔空播放")} onClick={airplay.pick}>
                  <IconAirPlay size={19} />
                </BarButton>
              )}
            </div>
          )}
        </div>
        {/* 中间三键：画面中心（不垫径向暗晕：框边上淡不到透明，亮画面上会成一块灰方块） */}
        <div
          className={cx("absolute flex -translate-x-1/2 -translate-y-1/2 items-center transition-transform duration-300", !shown && "scale-[0.92]")}
          style={{ left: W / 2, top: midY, gap }}
        >
          <GlassButton label={t("后退 {n} 秒", { n: SKIP_BACK })} onClick={() => { skip(-SKIP_BACK); poke(); }} size={skipSize} onPicture>
            <span className="opacity-85">
              <IconSkip dir={-1} seconds={SKIP_BACK} size={Math.round(skipSize * 0.5)} />
            </span>
          </GlassButton>
          <PlayPauseButton size={play} poke={poke} />
          <GlassButton label={t("前进 {n} 秒", { n: SKIP_FORWARD })} onClick={() => { skip(SKIP_FORWARD); poke(); }} size={skipSize} onPicture>
            <span className="opacity-85">
              <IconSkip dir={1} seconds={SKIP_FORWARD} size={Math.round(skipSize * 0.5)} />
            </span>
          </GlassButton>
        </div>

        {/* 左边竖向居中：锁（触屏才有） */}
        {onLock && (
          <GlassButton
            label={t("锁定屏幕")}
            title={t("锁定后触摸不起作用，按住锁按钮解锁")}
            onClick={onLock}
            size={lockSize}
            onPicture={rect.x < lockX + lockSize}
            className="absolute"
            style={{ left: lockX, top: midY - lockSize / 2 }}
          >
            <IconLockOpen size={roomy ? 21 : 19} />
          </GlassButton>
        )}

        {/* 底部玻璃控制条：一行 = 时间 · 进度 · 剩余 · 倍速 · 选集 · 下一集；放不下时进度单独一行 */}
        <div
          className={cx("absolute flex justify-center px-4 transition-transform duration-300", !shown && "translate-y-2")}
          style={{ top: bottomY, left: safe.l, right: safe.r }}
        >
          {oneRow ? (
            <div className={cx("flex w-full items-center gap-3.5 pl-2", !bottomInBand && "vshadow")} style={{ maxWidth: barMax, height: barH }}>
              <span className="min-w-11 text-right">{elapsed}</span>
              <div className="min-w-0 flex-1">{scrubber}</div>
              <span className="min-w-[50px]">{remaining}</span>
              <div className="ml-1.5">{tools}</div>
            </div>
          ) : (
            <div className={cx("flex w-full flex-col justify-center gap-0.5 px-1 pt-1", !bottomInBand && "vshadow")} style={{ maxWidth: barMax, height: barH }}>
              <div className="px-1">{scrubber}</div>
              <div className="flex items-center gap-2.5">
                {elapsed}
                <span className="text-[13px] text-white/40">/</span>
                {remaining}
                <span className="flex-1" />
                {tools}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 手机：选集从右边滑出来（不离开全屏），点外面关掉 */}
      {listOpen && !roomy && work && (
        <div className="absolute inset-0 text-white">
          <div aria-hidden className="absolute inset-0 bg-black/25" onClick={() => setListOpen(false)} />
          <div
            role="dialog"
            aria-label={t("选集")}
            className="vglass menu-in absolute flex flex-col overflow-hidden rounded-[30px] bg-black/70"
            style={{ right: safe.r + 12, top: Math.max(safe.t, 12), bottom: Math.max(safe.b, 12), width: Math.min(420, W * 0.5) }}
          >
            <div className="flex items-center justify-between pt-2 pr-2 pl-5">
              <h3 className="text-[17px] font-semibold">{t("选集")}</h3>
              <BarButton label={t("关闭")} onClick={() => setListOpen(false)}>
                <IconClose size={18} />
              </BarButton>
            </div>
            <StageList work={work} onPicked={() => setListOpen(false)} />
          </div>
        </div>
      )}
    </>
  );
}

/** Safari 的隔空播放：有可用设备时才显示按钮 */
function useAirPlay(video: RefObject<HTMLVideoElement | null>) {
  type WebKitVideo = HTMLVideoElement & { webkitShowPlaybackTargetPicker?: () => void };
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const v = video.current as WebKitVideo | null;
    if (!v || !("WebKitPlaybackTargetAvailabilityEvent" in window)) return;
    const on = (e: Event) => setAvailable((e as Event & { availability?: string }).availability === "available");
    v.addEventListener("webkitplaybacktargetavailabilitychanged", on);
    return () => v.removeEventListener("webkitplaybacktargetavailabilitychanged", on);
  }, [video]);
  return { available, pick: () => (video.current as WebKitVideo | null)?.webkitShowPlaybackTargetPicker?.() };
}

/** 平板、电脑上的选集小弹窗：锚在选集按钮上，往上弹；点外面、按 Esc 关掉 */
function ListPopover({ onClose, maxHeight, children }: { onClose: () => void; maxHeight: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      // 点选集按钮本身由按钮切换，不在这里关（否则关了又开）
      const target = e.target as Node;
      if (!box.current?.contains(target) && !box.current?.parentElement?.contains(target)) onClose();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  });
  return (
    <div
      ref={box}
      role="dialog"
      aria-label={t("选集")}
      className="vglass menu-in absolute right-[-10px] bottom-full mb-4 flex w-[380px] flex-col overflow-hidden rounded-[22px] bg-black/72 text-white"
      style={{ maxHeight: Math.max(200, maxHeight) }}
    >
      {children}
    </div>
  );
}

/** 选集：每一集一行；正在放的那集有章节时，章节缩进列在它下面 */
function StageList({ work, onPicked }: { work: WorkDetail; onPicked: () => void }) {
  const episode = usePlayer((s) => s.episode);
  const chapters = usePlayer((s) => s.asset?.chapters ?? null);
  const time = usePlayer((s) => s.time);
  const ci = chapterIndex(chapters, time);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <ol ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
      {work.episodes.map((e) => {
        const playable = mediaAssets(e).length > 0;
        const current = e.id === episode?.id;
        return (
          <li key={e.id}>
            <button
              type="button"
              aria-current={current}
              disabled={!playable}
              onClick={() => {
                if (!current) playEpisode(work, e.id);
                onPicked();
              }}
              className={cx("flex h-11 w-full items-center gap-3 rounded-[12px] px-3 text-left disabled:opacity-40", current ? "bg-white/12" : "hover:bg-white/8")}
            >
              <span className={cx("w-6 shrink-0 text-right text-[13px] tabular-nums", current ? "text-amber" : "text-white/45")}>{e.index}</span>
              <span className={cx("min-w-0 flex-1 truncate text-[15px]", current ? "font-semibold text-amber" : "text-white/90")}>{e.title}</span>
              <span className="shrink-0 text-xs text-white/55 tabular-nums">{playable ? fmtDur(e.duration) : t("文档")}</span>
            </button>
            {current && chapters && chapters.length > 1 && (
              <ol className="mb-1 ml-9 border-l border-white/12 pl-1">
                {chapters.map((c, i) => (
                  <li key={`${c.start}-${i}`}>
                    <button
                      type="button"
                      aria-current={i === ci}
                      onClick={() => {
                        seek(c.start);
                        onPicked();
                      }}
                      className={cx("flex h-9 w-full items-center gap-3 rounded-[10px] px-3 text-left text-[13px]", i === ci ? "font-semibold text-amber" : "text-white/75 hover:bg-white/8")}
                    >
                      <span className="min-w-0 flex-1 truncate">{c.title}</span>
                      <span className="shrink-0 text-white/45 tabular-nums">{fmtDur(c.start)}</span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** 全屏控件藏起来时，画面底边的一道细进度 */
function ProgressLine({ rect }: { rect: Rect }) {
  const time = usePlayer((s) => s.time);
  const duration = usePlayer((s) => s.duration);
  const pct = duration ? Math.min(100, (time / duration) * 100) : 0;
  return (
    <div aria-hidden className="pointer-events-none absolute h-[3px] bg-white/20" style={{ left: rect.x, width: rect.w, top: rect.y + rect.h - 3 }}>
      <div className="h-full bg-amber" style={{ width: `${pct}%` }} />
    </div>
  );
}

// ───────────── 锁定 ─────────────

/** 锁定时左边的锁：琥珀色，按住 0.5 秒解锁（外圈走一圈）；只点一下提示「按住解锁」。键盘回车 / 空格直接解锁 */
function HoldToUnlock({ size, style, touched, unlock }: { size: number; style: CSSProperties; touched: () => void; unlock: () => void }) {
  const [holding, setHolding] = useState(false);
  const [hint, setHint] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hintTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      clearTimeout(hintTimer.current);
    },
    [],
  );
  const release = () => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
    // 没按够：提示要按住
    setHint(true);
    clearTimeout(hintTimer.current);
    hintTimer.current = setTimeout(() => setHint(false), 2000);
    touched();
  };
  const r = size / 2 - 1.5;
  const c = 2 * Math.PI * r;
  return (
    <div className="absolute flex items-center gap-2.5 text-white" style={style}>
      <button
        type="button"
        aria-label={t("解锁屏幕")}
        title={t("按住解锁")}
        className={cx("vglass vglass-pic relative grid touch-none place-items-center rounded-full text-amber transition-transform duration-200", holding && "scale-[1.08]")}
        style={{ width: size, height: size }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setHolding(true);
          touched();
          navigator.vibrate?.(6);
          timer.current = setTimeout(() => {
            timer.current = undefined;
            setHolding(false);
            unlock();
          }, LONG_PRESS_MS);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            unlock();
          }
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <IconLock size={Math.round(size * 0.4)} />
        <svg aria-hidden className="vhold pointer-events-none absolute inset-0 -rotate-90" data-holding={holding || undefined} viewBox={`0 0 ${size} ${size}`}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--c-amber)" strokeWidth={3} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c} />
        </svg>
      </button>
      <span className={cx("vglass vglass-pic flex h-8 items-center rounded-full px-3 text-[13px] font-semibold transition-opacity duration-200", hint || holding ? "opacity-100" : "opacity-0")}>
        {t("按住解锁")}
      </span>
    </div>
  );
}

// ───────────── 提示 ─────────────

function Pill({ children }: { children: ReactNode }) {
  return <span className="vglass vglass-pic menu-in flex h-[38px] items-center gap-2 rounded-full px-4 text-[14px] font-semibold text-white">{children}</span>;
}

function IconFastForward() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M3 6.2v11.6a.7.7 0 0 0 1.1.6l7.9-5.8a.7.7 0 0 0 0-1.2L4.1 5.6a.7.7 0 0 0-1.1.6zM12 6.2v11.6a.7.7 0 0 0 1.1.6l7.9-5.8a.7.7 0 0 0 0-1.2l-7.9-5.8a.7.7 0 0 0-1.1.6z" />
    </svg>
  );
}

/** 拖动时画面中间的提示：时间、增减了多少、所在章节、现在是哪一档 */
function ScrubHud({ value, start, tier, duration, chapters, big }: { value: number; start: number; tier: number; duration: number; chapters: Chapter[] | null; big: boolean }) {
  const delta = value - start;
  const fine = tier >= 3;
  const ci = chapters && chapters.length > 1 ? chapterIndex(chapters, value + 0.5) : -1;
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center bg-black/25" role="status" aria-live="polite" data-scrub-tier={tier}>
      <div className="flex max-w-[320px] min-w-[220px] flex-col items-center gap-1.5 rounded-[22px] bg-black/60 px-6 py-4 text-white shadow-pop backdrop-blur-md">
        <p className={cx("font-bold leading-none tabular-nums", big ? "text-[30px]" : "text-[22px]")}>
          {fmtFine(value, fine)}
          <span className="text-base font-semibold text-white/55"> / {fmtDur(duration)}</span>
        </p>
        <p className="text-sm font-semibold text-amber tabular-nums">
          {delta >= 0 ? "+" : "−"}
          {fmtFine(Math.abs(delta), fine)}
        </p>
        {ci >= 0 && <p className="max-w-full truncate text-[13px] font-semibold text-white/85">{chapters![ci]!.title}</p>}
        {/* 四格：亮几格表示多精细 */}
        <span aria-hidden className="mt-1 flex gap-1.5">
          {TIER_SCALE.map((_, i) => (
            <span key={i} className={cx("h-1 w-3.5 rounded-full transition-colors", i <= tier ? "bg-white" : "bg-white/25")} />
          ))}
        </span>
      </div>
    </div>
  );
}

// ───────────── 部件 ─────────────

/**
 * 视频的进度条：细线，琥珀填充，章节处断开 2px，浅一层是已缓冲；按住变粗、出圆点。
 * 全屏控制条和播放页面板（视频时）共用；onVideo = false 时用页面上的颜色。
 * 按住、拖动直接定位（绝对位置；画面上拖是相对的）。onDrag：拖动中的位置，松手时 null。
 * 键盘：← → 5 秒，PageUp / PageDown 1 分钟，Home / End 开头、结尾（全局的 ← → 是 15 / 30 秒，焦点在进度条上时以这里为准）
 */
export function VideoScrubber({ onVideo, onDrag }: { onVideo: boolean; onDrag?: (value: number | null) => void }) {
  const time = usePlayer((s) => s.time);
  const duration = usePlayer((s) => s.duration);
  const chapters = usePlayer((s) => s.asset?.chapters ?? null);
  const bar = useRef<HTMLDivElement>(null);
  const { w } = useSize(bar);
  const [drag, setDrag] = useState<number | null>(null);
  const value = drag ?? time;
  const total = Math.max(duration, 1);
  const buffered = bufferedEnd();
  // 章节分界（0...1）；章节太密（平均不到 10px 一段）就不断开
  const cuts = chapters && chapters.length > 1 && chapters.length * 10 < w ? chapters.map((c) => c.start / total).filter((f) => f > 0.002 && f < 0.998) : [];
  const edges = [0, ...cuts, 1];
  const at = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * duration;
  };
  const move = (v: number) => {
    setDrag(v);
    previewSeek(v);
    onDrag?.(v);
  };
  /** cancelled：手指被系统收走（来电、手势）——回到拖之前的位置，不当成松手 */
  const end = (cancelled: boolean) => {
    if (drag == null) return;
    endScrub(cancelled ? null : drag);
    setDrag(null);
    onDrag?.(null);
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!duration || isLocked() || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const step: Record<string, number> = { ArrowLeft: -KEY_STEP, ArrowDown: -KEY_STEP, ArrowRight: KEY_STEP, ArrowUp: KEY_STEP, PageDown: -KEY_PAGE, PageUp: KEY_PAGE, Home: -Infinity, End: Infinity };
    const delta = step[e.key];
    if (delta === undefined) return;
    e.preventDefault();
    if (delta === -Infinity) seek(0);
    else if (delta === Infinity) seek(duration - 1);
    else skip(delta);
  };
  const part = (from: number, to: number, upTo: number) => `${Math.max(0, Math.min(1, (upTo - from) / Math.max(1e-6, to - from))) * 100}%`;
  const fraction = Math.min(1, value / total);
  return (
    <div
      ref={bar}
      role="slider"
      tabIndex={0}
      aria-label={t("播放进度")}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(value)}
      aria-valuetext={`${fmtDur(value)} / ${fmtDur(duration)}`}
      className={cx("group/bar relative flex h-8 cursor-pointer touch-none items-center rounded-lg outline-none focus-visible:ring-2", onVideo ? "focus-visible:ring-white/80" : "focus-visible:ring-amber/60")}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        if (e.button !== 0 || !duration) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        beginScrub();
        move(at(e.clientX));
      }}
      onPointerMove={(e) => drag != null && move(at(e.clientX))}
      onPointerUp={() => end(false)}
      onPointerCancel={() => end(true)}
    >
      <div className={cx("flex w-full gap-[2px] transition-[height] duration-150", drag != null ? "h-[9px]" : "h-[5px] group-hover/bar:h-[7px]")}>
        {edges.slice(0, -1).map((from, i) => {
          const to = edges[i + 1]!;
          return (
            <div key={i} className={cx("relative h-full overflow-hidden rounded-full", onVideo ? "bg-white/22" : "bg-track")} style={{ flexGrow: to - from, flexBasis: 0 }}>
              {buffered != null && buffered > value && (
                <div className={cx("absolute inset-y-0 left-0", onVideo ? "bg-white/30" : "bg-ink/12")} style={{ width: part(from, to, buffered / total) }} />
              )}
              <div className="absolute inset-y-0 left-0 bg-amber" style={{ width: part(from, to, fraction) }} />
            </div>
          );
        })}
      </div>
      <span
        aria-hidden
        className={cx(
          "pointer-events-none absolute top-1/2 size-[18px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_1px_4px_rgb(0_0_0/0.35)] transition-transform duration-150",
          drag != null ? "scale-100" : "scale-0 group-hover/bar:scale-[0.7]",
          !onVideo && "ring-1 ring-line",
        )}
        style={{ left: `${fraction * 100}%` }}
      />
    </div>
  );
}

/** 播放页面板里的视频进度：和全屏控制条同一款进度条，下面是时间和剩余 */
export function PanelVideoScrubber() {
  const time = usePlayer((s) => s.time);
  const duration = usePlayer((s) => s.duration);
  const [drag, setDrag] = useState<number | null>(null);
  const value = drag ?? time;
  return (
    <div className="flex flex-col gap-0.5">
      <VideoScrubber onVideo={false} onDrag={setDrag} />
      <div className="flex justify-between text-xs text-muted tabular-nums">
        <span>{fmtDur(value)}</span>
        <span>{duration ? `-${fmtDur(Math.max(0, duration - value))}` : ""}</span>
      </div>
    </div>
  );
}

/** 播放 / 暂停：白色玻璃大圆（画面颜色不可控，不用琥珀实心抢画面）。缓冲时外圈转一段弧 */
function PlayPauseButton({ size, poke }: { size: number; poke: () => void }) {
  const playing = usePlayer((s) => s.playing);
  const waiting = usePlayer((s) => s.waiting);
  const icon = Math.round(size * 0.38);
  return (
    <button
      type="button"
      aria-label={playing ? t("暂停") : t("播放")}
      title={playing ? t("暂停") : t("播放")}
      onClick={() => {
        toggle();
        poke();
      }}
      className="press vglass vglass-pic relative grid place-items-center rounded-full text-white transition-transform hover:scale-[1.04]"
      style={{ width: size, height: size }}
    >
      <span className="swap">
        <span data-off={playing ? undefined : ""}>
          <IconPause size={icon} />
        </span>
        <span data-off={playing ? "" : undefined}>
          <IconPlay size={icon} style={{ transform: `translateX(${icon * 0.06}px)` }} />
        </span>
      </span>
      {waiting && (
        <svg aria-hidden className="vspin pointer-events-none absolute -inset-1" viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="48" fill="none" stroke="rgb(255 255 255 / 0.9)" strokeWidth={100 / (size + 8) * 2.5} strokeLinecap="round" strokeDasharray={`${2 * Math.PI * 48 * 0.22} 400`} />
        </svg>
      )}
    </button>
  );
}

/** 画面上的圆形玻璃按钮（白色图标）；onPicture：压在画面上，玻璃垫黑 */
function GlassButton({
  label,
  title,
  onClick,
  children,
  size,
  onPicture = true,
  className,
  style,
}: {
  label: string;
  title?: string;
  onClick: () => void;
  children: ReactNode;
  size: number;
  onPicture?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title ?? label}
      onClick={onClick}
      className={cx("press vglass grid shrink-0 place-items-center rounded-full text-white", onPicture && "vglass-pic", className)}
      style={{ width: size, height: size, ...style }}
    >
      {children}
    </button>
  );
}

/** 控制条里的图标按钮（不单独加玻璃，整条是一块玻璃） */
function BarButton({ label, onClick, children, pressed }: { label: string; onClick: () => void; children: ReactNode; pressed?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cx("press grid size-11 shrink-0 place-items-center rounded-full hover:bg-white/15", pressed && "bg-white/15")}
    >
      {children}
    </button>
  );
}

function StageRate({ onOpen }: { onOpen: (open: boolean) => void }) {
  const rate = usePlayer((s) => s.rate);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const change = (o: boolean) => {
    setOpen(o);
    onOpen(o);
  };
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !box.current?.contains(e.target as Node) && change(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      change(false);
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  });
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={[t("倍速"), `${rate}×`].join(" ")}
        title={t("倍速")}
        onClick={() => change(!open)}
        className={cx("press h-11 min-w-11 rounded-full px-2.5 text-[15px] font-bold tabular-nums hover:bg-white/15", rate !== 1 && "text-amber")}
      >
        {rate}×
      </button>
      {open && (
        <div role="menu" aria-label={t("倍速")} className="vglass menu-in absolute bottom-full left-1/2 mb-4 flex -translate-x-1/2 flex-col rounded-[18px] bg-black/72 p-1.5">
          {[...RATES].reverse().map((r) => (
            <button
              key={r}
              type="button"
              role="menuitemradio"
              aria-checked={r === rate}
              onClick={() => {
                setRate(r);
                change(false);
              }}
              className={cx("h-9 rounded-[12px] px-6 text-sm tabular-nums", r === rate ? "bg-white font-semibold text-black" : "hover:bg-white/15")}
            >
              {r}×
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
