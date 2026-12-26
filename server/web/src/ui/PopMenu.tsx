import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "../../../admin/src/ui/kit";

/** 圆角小按钮（倍速、睡眠定时、讲义、看书） */
export const chipClass = "press flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm";
export const chipOn = "border-gilt/50 bg-amber-soft text-amber-text";
export const chipOff = "border-line bg-surface/70 text-ink-2 hover:bg-sunken";

/** 小按钮上弹出的小菜单：点外面、按 Esc 关掉。side：往上弹，还是往下弹、右边对齐 */
export function PopMenu({ label, active, button, side = "up", children }: { label: string; active?: boolean; button: ReactNode; side?: "up" | "down"; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    // 捕获阶段先拿到 Esc：只关菜单，不收起播放页
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" aria-haspopup="menu" aria-expanded={open} title={label} onClick={() => setOpen((o) => !o)} className={cx(chipClass, active || open ? chipOn : chipOff)}>
        {button}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={label}
          className={cx("menu-in absolute z-10 flex min-w-[190px] flex-col rounded-[14px] border border-line bg-surface p-1.5 shadow-pop", side === "up" ? "bottom-full left-0 mb-2" : "top-full right-0 mt-2")}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
