// 第一次打开的向导：选文件夹 → 设密码；以前用过的，直接接上原来的数据
import { useState } from "react";
import { IconClose, IconFolder, IconPlus } from "../../../../server/admin/src/ui/icons";
import { Button } from "../../../../server/admin/src/ui/kit";
import { call, type State } from "./bridge";
import { errorText, t } from "./i18n";
import { ErrorLine, Face, PasswordInput, Switch, TextButton, PathBox } from "./parts";

export function Setup({ folders, oldData, oldDataAtRisk, autostart: initial }: NonNullable<State["setup"]>) {
  const [step, setStep] = useState<"folders" | "password">("folders");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [autostart, setAutostart] = useState(initial);
  const run = async (cmd: string, args?: Record<string, unknown>) => {
    setError("");
    setBusy(true);
    await call(cmd, args).catch((e) => setError(errorText(e)));
    setBusy(false);
  };

  const go = (to: typeof step) => (setError(""), setStep(to));

  const autostartSwitch = <Switch label={t("开机自动启动")} on={autostart} onChange={setAutostart} />;

  if (oldData)
    return (
      <Face key="old" title={t("找到原来的数据了")} onBack={() => run("forget_old_data")} note={t("作品、设备和管理员密码都不变。数据留在原来的位置，请不要移动或删除这个文件夹。")}>
        <PathBox path={oldData} />
        {oldDataAtRisk && <p className="rounded-[10px] bg-amber-soft px-3 py-2 text-[13px] leading-relaxed text-amber-text">{t("这个位置容易被顺手清理。清理下载、桌面或临时文件时，别删上面这个文件夹。")}</p>}
        <p className="text-[13px] leading-relaxed text-muted">{t("如果以前那个黑色窗口还开着，先把它关掉。")}</p>
        {autostartSwitch}
        <ErrorLine>{error}</ErrorLine>
        <Button variant="primary" className="h-11 text-base" disabled={busy} onClick={() => run("finish_setup", { autostart })}>
          {t("启动")}
        </Button>
      </Face>
    );

  if (step === "password")
    return (
      <Face key="password" title={t("设一个管理员密码")} onBack={() => go("folders")} note={t("打开管理后台时要用，至少 8 位。")}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run("finish_setup", { password, autostart });
          }}
        >
          <PasswordInput aria-label={t("管理员密码")} autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          <ErrorLine>{error}</ErrorLine>
          {autostartSwitch}
          <p className="text-[13px] leading-relaxed text-muted">{t("接下来 Windows 会问一次是否允许更改，点「是」，家里的手机、电视才连得上。")}</p>
          <Button type="submit" variant="primary" className="h-11 text-base" disabled={busy || password.length < 8}>
            {t("启动")}
          </Button>
        </form>
      </Face>
    );

  const some = folders.length > 0;
  return (
    <Face key="folders" title={t("内容放在哪？")} note={t("选几个文件夹，里面的有声书、视频、电子书会出现在手机上。只读取，不会改动文件。")}>
      {some && (
        <ul className="-mr-2 flex max-h-[132px] flex-col gap-1.5 overflow-y-auto pr-2">
          {folders.map((f, i) => (
            <li key={f} className="flex items-center gap-2.5 rounded-[10px] border border-line bg-sunken py-1.5 pr-1.5 pl-3">
              <IconFolder className="shrink-0 text-amber-text" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] leading-snug">{f.split(/[\\/]/).filter(Boolean).at(-1) ?? f}</span>
                <span className="block truncate text-[11.5px] leading-snug text-faint" title={f}>{f}</span>
              </span>
              <button type="button" aria-label={t("移除 {path}", { path: f })} onClick={() => run("remove_folder", { index: i })} className="grid size-7 shrink-0 place-items-center rounded-md text-faint hover:bg-chip hover:text-ink">
                <IconClose size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <ErrorLine>{error}</ErrorLine>
      <Button variant={some ? "outline" : "primary"} className="h-11 text-base" icon={some ? <IconPlus size={16} /> : <IconFolder />} disabled={busy} onClick={() => run("add_folders")}>
        {some ? t("再加一个") : t("选择文件夹")}
      </Button>
      {some ? (
        <Button variant="primary" className="h-11 text-base" onClick={() => go("password")}>
          {t("下一步")}
        </Button>
      ) : (
        <Button className="h-11 text-base" onClick={() => go("password")}>
          {t("先跳过")}
        </Button>
      )}
      <TextButton className="self-center" disabled={busy} onClick={() => run("pick_old_data")}>
        {t("以前用过，接着用原来的数据")}
      </TextButton>
    </Face>
  );
}
