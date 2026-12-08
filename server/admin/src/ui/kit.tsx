// 基础组件：按钮、输入框、卡片、徽标、分段选择。样式只用 app.css 里的语义颜色
import { Art, type ThemedArt } from "./Art";
import { Pill } from "./Pill";
import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

type Variant = "primary" | "dark" | "outline" | "danger" | "ghost";
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "md" | "sm"; icon?: ReactNode };

const VARIANT: Record<Variant, string> = {
  primary: "bg-amber text-on-amber font-semibold border border-transparent hover:brightness-105",
  dark: "bg-invert text-on-invert border border-invert hover:opacity-90",
  outline: "bg-transparent text-ink border border-line-strong hover:bg-sunken",
  danger: "bg-transparent text-danger border border-danger/70 hover:bg-danger-soft",
  ghost: "bg-transparent text-muted border border-transparent hover:bg-sunken hover:text-ink",
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = "outline", size = "md", icon, className, children, type = "button", ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        "press inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[10px] disabled:opacity-50 disabled:cursor-default",
        size === "md" ? "h-11 px-[18px] text-[15px]" : "h-9 px-3 text-sm",
        VARIANT[variant],
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
});

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { label: string; tone?: "muted" | "danger" }>(function IconButton(
  { label, tone = "muted", className, children, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={cx(
        "press inline-grid size-9 shrink-0 place-items-center rounded-lg hover:bg-sunken disabled:opacity-40",
        tone === "danger" ? "text-danger" : "text-muted hover:text-ink",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

export const inputClass =
  "w-full min-w-0 rounded-[10px] border border-line bg-sunken px-3 text-[15px] text-ink placeholder:text-faint outline-none transition focus:border-amber focus:bg-surface focus:ring-3 focus:ring-amber/20 disabled:opacity-70";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cx(inputClass, "h-[42px]", className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cx(inputClass, "resize-y py-2.5 leading-relaxed", className)} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, ...rest }, ref) {
  return <select ref={ref} className={cx(inputClass, "h-[42px] pr-8", className)} {...rest} />;
});

/** 标签在上、控件在下；hint 是控件下面的小字 */
export function Field({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx("flex min-w-0 flex-col gap-1.5 text-[13px] text-muted", className)}>
      <span>{label}</span>
      {children}
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Card({ as: Tag = "section", className, children, ...rest }: React.HTMLAttributes<HTMLElement> & { as?: "section" | "div" | "article" }) {
  return (
    <Tag className={cx("rounded-[14px] border border-line bg-surface shadow-[0_10px_30px_-24px_rgb(26_25_22/0.35)]", className)} {...rest}>
      {children}
    </Tag>
  );
}

/** 页头：宋体大标题 + 说明，右边是操作；ornament 是标题右侧一枚很淡的小装饰（藏书室插画），手机上不显示 */
export function PageHeader({ title, subtitle, actions, ornament }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; ornament?: PageArt }) {
  return (
    <header className="relative flex flex-wrap items-center justify-between gap-5 border-b border-line pb-5">
      {/* 宽屏上标题和说明排一行，中间一道竖线（像书的扉页）；窄屏上说明换到标题下面 */}
      <div className="flex max-w-3xl min-w-0 flex-col gap-1 lg:flex-row lg:items-center lg:gap-5">
        <h1 className="ink-title shrink-0 font-serif text-[42px] leading-none tracking-[0.06em] whitespace-nowrap">{title}</h1>
        {subtitle && (
          <>
            <span aria-hidden className="hidden h-8 w-px shrink-0 bg-line-strong lg:block" />
            <p className="text-sm leading-relaxed text-muted lg:max-w-xl">{subtitle}</p>
          </>
        )}
      </div>
      {ornament && (
        <div aria-hidden className="pointer-events-none ml-auto hidden h-[60px] w-[140px] shrink opacity-60 lg:block">
          <Art name={`head-${ornament}`} className="h-full w-full object-contain object-right-bottom" />
        </div>
      )}
      {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
    </header>
  );
}

type PageArt = "works" | "home" | "libraries" | "access" | "settings";

export type Tone = "ok" | "soon" | "off" | "bad" | "scan";
const TONE: Record<Tone, string> = {
  ok: "bg-ok-soft text-ok",
  soon: "bg-amber-soft text-amber-text",
  off: "bg-chip text-muted",
  bad: "bg-danger-soft text-danger-text",
  scan: "bg-amber-soft text-amber-text",
};
const DOT: Partial<Record<Tone, string>> = { ok: "bg-ok", scan: "bg-scan", bad: "bg-danger" };

export function Badge({ tone = "off", dot, children, className, ...rest }: React.HTMLAttributes<HTMLSpanElement> & { tone?: Tone; dot?: boolean }) {
  return (
    <span className={cx("inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full px-2 text-xs font-medium whitespace-nowrap", TONE[tone], className)} {...rest}>
      {dot && <span aria-hidden className={cx("size-1.5 rounded-full", DOT[tone] ?? "bg-current")} />}
      {children}
    </span>
  );
}

/** 一组互斥按钮（单选）：小块胶囊或填满宽度的分段 */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  style = "pills",
}: {
  label: string;
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  style?: "pills" | "track";
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cx("relative flex flex-wrap gap-1.5", style === "track" && "self-start rounded-xl bg-track p-1 gap-1")}>
      {/* 选中底单独一块，切换时滑过去 */}
      <Pill className={style === "pills" ? "rounded-[10px] border border-amber bg-amber-soft" : "rounded-[10px] bg-surface shadow-sm"} />
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cx(
              "press relative h-[38px] rounded-[10px] px-4 text-sm",
              style === "pills"
                ? on
                  ? "border border-transparent font-semibold text-amber-text"
                  : "border border-line-strong text-ink hover:bg-sunken"
                : on
                  ? "font-semibold text-ink"
                  : "text-muted hover:text-ink",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** 细进度条（0–1） */
export function Progress({ value, className, label }: { value: number; className?: string; label?: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      className={cx("h-1.5 overflow-hidden rounded-full bg-chip", className)}
    >
      <div className="h-full rounded-full bg-amber transition-[width] duration-300" style={{ width: `${Math.max(2, value * 100)}%` }} />
    </div>
  );
}

export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <code className={cx("font-mono text-[13px] break-all", className)}>{children}</code>;
}

/** 视觉上隐藏、读屏能读到 */
export function SrOnly({ children }: { children: ReactNode }) {
  return <span className="sr-only">{children}</span>;
}

/** 空状态：有插画时画在文字上面（每个页面一张），没有就是一个虚线框 */
export function Empty({ children, art }: { children: ReactNode; art?: Extract<ThemedArt, `empty-${string}`> }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-line-strong px-6 py-10 text-center text-sm text-muted">
      {art && <Art name={art} className="h-auto w-[200px] max-w-[60%]" />}
      <p className="max-w-md">{children}</p>
    </div>
  );
}
