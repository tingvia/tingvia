import { useEffect, useState } from "react";
import { api } from "../api";
import { t, tr } from "../i18n";
import { Art, hasArt } from "../ui/Art";
import { Button, cx, Input } from "../ui/kit";

export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const art = hasArt("login");
  const [hint, setHint] = useState<Hint>();
  useEffect(() => {
    api<Hint>("/login-hint").then(setHint, () => setHint({ nas: null }));
  }, []);
  return (
    <div className="relative grid min-h-screen place-items-center overflow-hidden px-4 py-12">
      {art && (
        // 书房主视觉铺满整屏：画面右边三分之一本来就是留给登录卡的暗处（浅色版是纸面），窄一点的屏幕先裁掉右边。
        // 四边用蒙版轻轻淡出（.login-art）融进底色；手机宽度放不下，不显示
        <div aria-hidden className="pointer-events-none absolute inset-0 hidden md:block">
          <Art name="login" className="login-art size-full object-cover object-left" />
        </div>
      )}
      <div className={cx("relative flex w-full max-w-[420px] flex-col items-center gap-8", art && "md:mr-[6%] md:ml-auto lg:mr-[8%]")}>
        <form
          className="gilt-frame gilt-corners flex w-full flex-col gap-4 rounded-[3px] bg-surface/95 px-10 pt-11 pb-8 shadow-pop backdrop-blur-sm"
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
          <div className="mb-4 flex flex-col items-center gap-3">
            <h1 className="font-display text-[56px] leading-none font-medium tracking-[0.04em]">Tingvia</h1>
            <p className="font-serif text-[16px] tracking-[0.28em] text-ink-2">{t("为家中的藏书，留一盏灯")}</p>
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
          <p className="mt-1 text-center font-serif text-[13px] tracking-[0.3em] text-ink-2">{t("私人藏书 · 自托管服务")}</p>
          {hint && <PasswordHelp {...hint} />}
        </form>
      </div>
    </div>
  );
}

const code = (text: string) => <code className="font-mono break-all text-ink-2">{text}</code>;

/** 服务端跑在哪里：NAS 套件，或者 Windows 小程序（managed） */
type Hint = { nas: "synology" | "fnos" | null; managed?: boolean };

/** 第一次登录用什么密码、忘记了怎么重设（服务端看到数据目录里的 reset-admin-password 就重设，15 秒内生效） */
function PasswordHelp({ nas, managed }: Hint) {
  return (
    <div className="flex flex-col gap-1.5 text-center text-[11px] leading-relaxed text-faint">
      <p>
        {nas
          ? t("第一次登录用安装向导里填的密码")
          : managed
            ? t("用第一次打开 Tingvia Server 时设的密码；接着用以前数据的，还是原来的密码")
            : tr("第一次登录？密码是环境变量 {env}，没设的话在服务器第一次启动的日志里", { env: code("TINGVIA_ADMIN_PASSWORD") })}
      </p>
      <details className="group">
        <summary className="cursor-pointer list-none text-muted underline decoration-dotted underline-offset-2 hover:text-ink-2">{t("忘记密码？")}</summary>
        <div className="mt-2 flex flex-col gap-1.5 text-left">
          {nas === "fnos" && <p>{t("在飞牛「应用中心 → Tingvia → 应用设置」里填新密码并确定，15 秒内生效。以前在那里重设过的，要填一个和上次不同的密码。")}</p>}
          {nas === "synology" && (
            <>
              <p>{t("在 DSM「控制面板 → 任务计划 → 新增 → 触发的任务 → 用户定义的脚本」，用户选 root，脚本填下面这行（换成新密码），保存后选中它点「运行」，15 秒内生效，然后删掉这个任务：")}</p>
              <p>{code("printf '%s' '" + t("新密码|重设命令里的占位") + "' > /var/packages/tingvia/var/data/reset-admin-password")}</p>
              <p>{t("升级套件时，升级向导里也可以直接填新密码。")}</p>
            </>
          )}
          {managed && <p>{t("在运行服务的那台电脑上打开 Tingvia Server，点「更多 → 重设管理员密码」。")}</p>}
          {!nas && !managed && (
            <p>
              {tr("把新密码写进数据目录里的 {file} 文件（只放密码），15 秒内生效；或者设 {env} 再重启。", {
                file: code("reset-admin-password"),
                env: code("TINGVIA_RESET_ADMIN_PASSWORD=1"),
              })}
            </p>
          )}
          <p>
            {t("重设后所有后台登录都会失效。")} {t("已经接上的设备、AI 助手和帮忙转有声书的电脑照样能用。怀疑有别人进过后台时，还要在后台里断开不认识的。")}
          </p>
        </div>
      </details>
    </div>
  );
}
