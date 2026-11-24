import { useState } from "react";
import { api } from "../api";
import { t, tr } from "../i18n";
import { Art, hasArt } from "../ui/Art";
import { Seal } from "../ui/Cover";
import { Button, cx, Input } from "../ui/kit";

export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const art = hasArt("login");
  return (
    <div className="relative grid min-h-screen place-items-center overflow-hidden px-4 py-12">
      {art && (
        // 书房主视觉：画自带的底色和页面纸纹对不上，四边用蒙版淡出（.login-art）；手机宽度放不下，不显示
        <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 hidden w-[68%] items-center md:flex">
          <Art
            name="login"
            className="login-art h-auto max-h-full w-full object-contain"
          />
        </div>
      )}
      <div className={cx("relative flex w-full max-w-[400px] flex-col items-center gap-8", art && "md:mr-[6%] md:ml-auto")}>
        <form
          className="gilt-frame flex w-full flex-col gap-4 rounded-[6px] bg-surface/95 px-8 pt-9 pb-7 shadow-pop"
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            setError("");
            setBusy(true);
            try {
              await api("/login", { method: "POST", body: { password: (form.elements.namedItem("password") as HTMLInputElement).value } });
              onLogin();
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="mb-3 flex flex-col items-center gap-2">
            <Seal className="size-11 rounded-[10px] text-[24px] shadow-[0_10px_30px_-12px_rgb(184_67_47/0.6)]" />
            <h1 className="font-display text-[40px] leading-none font-medium tracking-wide">Tingvia</h1>
            <p className="font-serif text-[15px] tracking-[0.2em] text-ink-2">{t("为家中的藏书，留一盏灯")}</p>
            <p className="text-xs text-muted">{t("管理后台")}</p>
          </div>
          <label className="flex flex-col gap-2 text-[13px] text-muted">
            {t("管理员密码")}
            <Input name="password" type="password" autoComplete="current-password" required autoFocus className="h-12 text-base" />
          </label>
          {error && (
            <p role="alert" className="text-[13px] text-danger">
              {error}
            </p>
          )}
          <Button type="submit" variant="primary" className="h-12 text-base" disabled={busy}>
            {t("登录")}
          </Button>
          <p className="text-center text-xs leading-relaxed text-muted">
            {tr("第一次登录？密码是环境变量 {env}，没设的话在服务器第一次启动的日志里", { env: <code className="font-mono text-ink-2">TINGVIA_ADMIN_PASSWORD</code> })}
          </p>
        </form>
      </div>
    </div>
  );
}
