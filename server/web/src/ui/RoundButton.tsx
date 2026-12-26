import type { ReactNode } from "react";
import { cx } from "../../../admin/src/ui/kit";

export function RoundButton({ label, onClick, children, className, size = "md", pressed }: { label: string; onClick: () => void; children: ReactNode; className?: string; size?: "md" | "lg"; pressed?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      onClick={onClick}
      className={cx("press grid shrink-0 place-items-center rounded-full hover:bg-sunken hover:text-ink", pressed ? "text-amber-text" : "text-ink-2", size === "lg" ? "size-12" : "size-10", className)}
    >
      {children}
    </button>
  );
}
