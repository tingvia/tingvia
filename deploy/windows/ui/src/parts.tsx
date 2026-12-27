// 卡片里反复用到的小块。按钮、输入框是管理后台的（ui/kit.tsx）
import { Fragment, useState, type ReactNode } from "react";
import { IconBack } from "../../../../server/admin/src/ui/icons";
import { cx, Input } from "../../../../server/admin/src/ui/kit";
import { t } from "./i18n";

/** 卡片的一面：标题、说明、内容 */
export function Face({ title, dot, note, onBack, children }: { title: string; dot?: "on" | "busy" | "off"; note?: ReactNode; onBack?: () => void; children?: ReactNode }) {
  return (
    <div className="face flex flex-col gap-4.5">
      <div className="flex flex-col gap-2.5">
        <h1 className="ink-title flex items-center font-serif text-[30px] leading-tight tracking-[0.05em]">
          {onBack && (
            <button type="button" onClick={onBack} aria-label={t("返回")} title={t("返回")} className="press mr-1.5 -ml-2.5 grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-sunken hover:text-ink">
              <IconBack size={20} />
            </button>
          )}
          {title}
          {dot && <span aria-hidden className={cx("ml-3 size-2.5 shrink-0 rounded-full", dot === "on" ? "bg-ok" : dot === "busy" ? "animate-pulse bg-scan" : "bg-line-strong")} />}
        </h1>
        {note && <p className="text-[13.5px] leading-relaxed text-muted">{note}</p>}
      </div>
      {children}
    </div>
  );
}

/** 路径在反斜杠后面折行；一段名字自己就放不下时才从中间断开 */
export function PathBox({ path }: { path: string }) {
  return (
    <p className="rounded-[10px] border border-line bg-sunken px-3 py-2.5 font-mono text-[12.5px] leading-relaxed wrap-anywhere text-ink-2">
      {path.split(/(?<=[\\/])/).map((s, i) => (
        <Fragment key={i}>
          {s}
          <wbr />
        </Fragment>
      ))}
    </p>
  );
}

export function TextButton({ className, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={cx("rounded-md px-1 text-[13px] text-muted underline decoration-line-strong decoration-1 underline-offset-4 transition hover:text-ink hover:decoration-current", className)} {...rest} />;
}

export function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex w-full items-center justify-between rounded-md py-0.5 text-[14px]">
      {label}
      <span aria-hidden className={cx("relative h-[22px] w-[40px] rounded-full border transition-colors duration-200", on ? "border-amber bg-amber" : "border-line-strong bg-track")}>
        <span className={cx("absolute top-[2px] left-[2px] size-4 rounded-full shadow-sm transition-transform duration-200", on ? "translate-x-[18px] bg-on-amber" : "bg-faint")} />
      </span>
    </button>
  );
}

export function PasswordInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  const label = shown ? t("隐藏密码") : t("显示密码");
  return (
    <span className="relative block">
      <Input {...props} type={shown ? "text" : "password"} autoComplete="new-password" spellCheck={false} className="h-11 pr-11" />
      <button type="button" aria-label={label} title={label} onClick={() => setShown(!shown)} className="absolute top-1.5 right-1.5 grid size-8 place-items-center rounded-md text-faint hover:text-ink">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
          <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
          <circle cx="12" cy="12" r="2.8" />
          {!shown && <path d="M4 20L20 4" />}
        </svg>
      </button>
    </span>
  );
}

export function ErrorLine({ children }: { children: ReactNode }) {
  return children ? (
    <p role="alert" className="text-[13px] leading-relaxed text-danger">
      {children}
    </p>
  ) : null;
}
