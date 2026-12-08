// 动画：后台和网页收听共用。页面切换、书封飞到详情页、播放页展开收起都用浏览器的视图过渡（View Transitions）：
// 先截一张旧画面，同步换好新 DOM，再在两张画面之间做动画。浏览器不支持、或系统开了「减少动态效果」时直接换，不出错。
// 动画曲线、各种过渡的样子在 app.css 的「动画」一节
import { flushSync } from "react-dom";
import type { AroundNavHandler } from "wouter";

/** forward：进下一层（从右推进来）；back：回上一层；fade：同级切换（淡入、轻微上浮）；sheet-up / sheet-down：播放页从底部展开、收回 */
export type MotionKind = "forward" | "back" | "fade" | "sheet-up" | "sheet-down";

type Shared = {
  /** 过渡名，同一时刻页面上只能有一个元素用 */
  name: string;
  /** 旧画面里的元素（截图前取） */
  from: () => Element | null | undefined;
  /** 新画面里的元素（DOM 换好之后取） */
  to: () => Element | null | undefined;
};

const reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
export const supportsViewTransition = () => typeof document !== "undefined" && typeof document.startViewTransition === "function";
/** 这次能不能做视图过渡 */
export const canAnimate = () => supportsViewTransition() && !reducedMotion();

let running: ViewTransition | null = null;
const named = new Set<HTMLElement>();

function setName(el: Element | null | undefined, name: string) {
  if (!(el instanceof HTMLElement)) return;
  el.style.viewTransitionName = name;
  named.add(el);
}
function clearNames() {
  for (const el of named) el.style.viewTransitionName = "";
  named.clear();
}

/**
 * 用视图过渡包住一次界面更新（update 里改的状态会被同步渲染出来）。
 * prepare：截完旧画面之后、换新画面之前先等它（比如等详情数据），最多等 450ms，超时照样换，新页面自己显示加载状态。
 * shared：在新旧画面之间「飞过去」的元素（书封）
 */
export function animate(update: () => void, opts: { kind?: MotionKind; prepare?: () => Promise<unknown> | undefined; shared?: Shared[]; after?: () => void } = {}): Promise<void> {
  if (!canAnimate()) {
    update();
    opts.after?.();
    return Promise.resolve();
  }
  running?.skipTransition();
  clearNames();
  const root = document.documentElement;
  root.dataset.motion = opts.kind ?? "fade";
  for (const s of opts.shared ?? []) setName(s.from(), s.name);
  const vt = document.startViewTransition(async () => {
    const wait = opts.prepare?.();
    if (wait) await Promise.race([wait.catch(() => {}), new Promise((r) => setTimeout(r, 450))]);
    // 旧画面已经截好：去掉旧元素上的名字，免得和新元素重名（旧元素没被卸载时，比如同系列里点另一本）
    clearNames();
    flushSync(update);
    opts.after?.();
    for (const s of opts.shared ?? []) setName(s.to(), s.name);
  });
  running = vt;
  // 被下一次过渡打断（skipTransition）时这两个 promise 会 reject，不算错误
  vt.ready.catch(() => {});
  vt.updateCallbackDone.catch(() => {});
  return vt.finished
    .catch(() => {})
    .finally(() => {
      if (running !== vt) return;
      running = null;
      delete root.dataset.motion;
      clearNames();
    });
}

// ───────────── 路由 ─────────────

/** 最近一次点到的元素：Link 的 onClick 拿不到事件来源，书封从哪张卡片飞出去要靠它 */
let lastClicked: Element | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("click", (e) => (lastClicked = e.target instanceof Element ? e.target : null), { capture: true });
  // 键盘回车点链接也会触发 click；按 Esc、浏览器后退等不会，清掉免得用到很久以前的
  document.addEventListener("keydown", (e) => e.key !== "Enter" && (lastClicked = null), { capture: true });
}

const depth = (path: string) => path.split(/[?#]/)[0]!.split("/").filter(Boolean).length;
const pathOf = (to: string) => to.split(/[?#]/)[0]!;

/** 回到上一层时恢复离开时的滚动位置（应用内的「返回」链接；浏览器后退由浏览器自己恢复） */
const scrollMemory = new Map<string, number>();

/**
 * 给 wouter 的 <Router aroundNav> 用：按路径层级判断方向，进下一层从右推入、回上一层反过来、同级淡入；
 * 换页后滚到顶部（回上一层时回到离开时的位置）。
 * current：当前路径；prepare：进某个页面前要等的数据；shared：书封等共享元素
 */
export function routeMotion({
  current,
  prepare,
  shared,
}: {
  current: () => string;
  prepare?: (to: string) => Promise<unknown> | undefined;
  shared?: (from: string, to: string, clicked: Element | null) => Shared[];
}): AroundNavHandler {
  return (navigate, to, options) => {
    const from = current();
    if (pathOf(to) === pathOf(from)) return navigate(to, options);
    const d = depth(to) - depth(from);
    const kind: MotionKind = d > 0 ? "forward" : d < 0 ? "back" : "fade";
    scrollMemory.set(pathOf(from), window.scrollY);
    const clicked = lastClicked;
    lastClicked = null;
    animate(() => navigate(to, options), {
      kind,
      prepare: prepare ? () => prepare(to) : undefined,
      shared: shared?.(from, to, clicked),
      after: () => window.scrollTo({ top: kind === "back" ? (scrollMemory.get(pathOf(to)) ?? 0) : 0, behavior: "instant" }),
    });
  };
}

/** 找第一个在可视区域里的元素（同一部作品的书封可能在页面上出现好几次） */
export function firstVisible(selector: string): Element | null {
  const all = document.querySelectorAll(selector);
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.bottom > 0 && r.top < window.innerHeight) return el;
  }
  return null;
}

const WORK_PAGE = /^\/works\/([^/?#]+)$/;
/**
 * 作品列表 ⇄ 作品详情：书封从点到的卡片飞到详情页的大书封（详情页的书封外面包一层 data-cover-hero），返回时飞回列表里同一本书。
 * 卡片里的书封是 Cover 的 .book；没有书封（比如点的是文字链接）就只做页面切换
 */
export function bookShared(from: string, to: string, clicked: Element | null): Shared[] {
  const into = WORK_PAGE.exec(pathOf(to));
  if (into) {
    const link = clicked?.closest("a");
    return [{ name: "work-cover", from: () => link?.querySelector(".book") ?? clicked?.closest("[data-cover-id]")?.querySelector(".book"), to: () => document.querySelector("[data-cover-hero] .book") }];
  }
  const out = WORK_PAGE.exec(pathOf(from));
  if (out) {
    const id = CSS.escape(decodeURIComponent(out[1]!));
    return [{ name: "work-cover", from: () => document.querySelector("[data-cover-hero] .book"), to: () => firstVisible(`[data-cover-id="${id}"] .book`) }];
  }
  return [];
}
