// 滑动选中底：一组按钮 / 导航链接里，选中项的底色是一块单独的元素，切换时从旧位置滑到新位置（像 iOS 的分段控件）。
// 放在容器的第一个子元素，容器要 relative；按钮、链接要 relative（盖在底色上面）。
// 选中项按 aria-checked / aria-current / aria-selected 找，不用调用处传位置
import { useLayoutEffect, useRef, useState } from "react";
import { cx } from "./kit";

const SELECTED = ':scope > [aria-checked="true"], :scope > [aria-current="page"], :scope > [aria-selected="true"]';

type Box = { x: number; y: number; w: number; h: number };

export function Pill({ className, watch }: { className?: string; watch?: unknown }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  // 第一次定位不做动画（不然会从左上角滑过来）
  const [ready, setReady] = useState(false);

  useLayoutEffect(() => {
    const parent = ref.current?.parentElement;
    if (!parent) return;
    const measure = () => {
      const el = parent.querySelector<HTMLElement>(SELECTED);
      setBox((prev) => {
        if (!el) return null;
        const next = { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
        return prev && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h ? prev : next;
      });
    };
    measure();
    // 选中项变了（属性）、尺寸变了（换语言、窗口变宽）都重新量
    const mo = new MutationObserver(measure);
    mo.observe(parent, { subtree: true, attributes: true, attributeFilter: ["aria-checked", "aria-current", "aria-selected"], childList: true });
    const ro = new ResizeObserver(measure);
    ro.observe(parent);
    for (const child of parent.children) ro.observe(child);
    return () => {
      mo.disconnect();
      ro.disconnect();
    };
  }, [watch]);

  useLayoutEffect(() => {
    if (!box || ready) return;
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, [box, ready]);

  return (
    <span
      ref={ref}
      aria-hidden
      className={cx("pointer-events-none absolute top-0 left-0", ready && "pill-slide", !box && "opacity-0", className)}
      style={box ? { width: box.w, height: box.h, translate: `${box.x}px ${box.y}px` } : undefined}
    />
  );
}
