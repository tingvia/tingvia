// 平时的画面：运行状态、地址、打开后台、邀请；「更多」里是不常用的
import { useEffect, useRef, useState } from "react";
import { IconCheck, IconChevron } from "../../../../server/admin/src/ui/icons";
import { Button, Input } from "../../../../server/admin/src/ui/kit";
import { call, type State, type Status } from "./bridge";
import { errorText, t } from "./i18n";
import { ErrorLine, Face, PasswordInput, Switch, TextButton, PathBox } from "./parts";

export function Home({ state }: { state: State }) {
  const [more, setMore] = useState(false);
  const { status } = state;
  if (more) return <More state={state} onBack={() => setMore(false)} />;

  const footer = (
    <div className="flex flex-col gap-4 border-t border-line pt-4">
      <Switch label={t("开机自动启动")} on={state.autostart} onChange={(on) => void call("set_autostart", { on })} />
      <div className="flex justify-between">
        {status.kind === "running" ? <TextButton onClick={() => call("stop")}>{t("停止")}</TextButton> : <span />}
        <TextButton onClick={() => setMore(true)}>{t("更多")}</TextButton>
      </div>
    </div>
  );

  switch (status.kind) {
    case "running":
      return (
        <Face key="running" title={t("运行中")} dot="on">
          <Addresses list={state.addresses} />
          {state.networkDeclined && (
            <p className="flex items-center justify-between gap-3 rounded-[10px] bg-amber-soft px-3 py-2 text-[13px] text-amber-text">
              {t("其他设备可能连不上这台电脑。")}
              <button type="button" className="shrink-0 font-semibold underline underline-offset-4" onClick={() => call("allow_network")}>
                {t("允许连接")}
              </button>
            </p>
          )}
          {state.dataAtRisk && state.dataHint && (
            <div className="flex flex-col items-start gap-1.5 rounded-[10px] bg-amber-soft px-3 py-2 text-[13px] leading-relaxed text-amber-text">
              <p className="wrap-anywhere">{t("书库数据在 {path}，清理文件时别删这个文件夹。", { path: state.dataAtRisk })}</p>
              <button type="button" className="font-semibold underline underline-offset-4" onClick={() => call("acknowledge_data")}>
                {t("知道了")}
              </button>
            </div>
          )}
          <div className="flex flex-col gap-2.5">
            <Button variant="primary" className="h-11 text-base" onClick={() => call("open", { what: "admin" })}>
              {t("打开管理后台")}
            </Button>
            <Button className="h-11 text-base" onClick={() => call("open", { what: "invite" })}>
              {t("邀请家人")}
            </Button>
          </div>
          {footer}
        </Face>
      );
    case "starting":
      return <Face key="busy" title={t("正在启动")} dot="busy" note={status.asking ? t("请在 Windows 的提示里点「是」，家里的手机、电视才连得上。") : t("第一次要多等几秒。")} />;
    case "stopping":
      return <Face key="busy" title={t("正在停止")} dot="busy" />;
    case "stopped":
      return (
        <Face key="stopped" title={t("已停止")} dot="off" note={t("手机、电视现在连不上这台电脑。")}>
          <Button variant="primary" className="h-11 text-base" onClick={() => call("start")}>
            {t("启动")}
          </Button>
          {footer}
        </Face>
      );
    case "failed":
      return <Failed status={status} port={state.port} />;
  }
}

function Addresses({ list }: { list: string[] }) {
  const [copied, setCopied] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!list.length) return <p className="text-[13.5px] leading-relaxed text-muted">{t("还没连上网络，连上后这里会显示地址。")}</p>;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[13px] text-muted">{t("手机、电视用这个地址连接，电脑睡眠时连不上")}</p>
      {list.slice(0, 2).map((a) => (
        <button
          key={a}
          type="button"
          title={t("复制地址")}
          aria-label={`${t("复制地址")} ${a}`}
          onClick={async () => {
            await navigator.clipboard.writeText(a);
            setCopied(a);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(""), 1600);
          }}
          className="group flex h-11 items-center justify-between gap-2 rounded-[10px] border border-line bg-sunken pr-3 pl-3.5 text-left transition hover:border-gilt"
        >
          <span className="truncate font-mono text-[14.5px]">{a}</span>
          <span aria-live="polite" className="flex shrink-0 items-center gap-1 text-[12.5px] text-muted group-hover:text-ink">
            {copied === a ? (
              <span className="flex items-center gap-1 text-ok">
                <IconCheck size={14} />
                {t("已复制")}
              </span>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden>
                <rect x="8" y="8" width="12" height="12" rx="2.5" />
                <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
              </svg>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}

/** 没能启动：一句人话，加上能点的办法 */
function Failed({ status, port }: { status: Extract<Status, { kind: "failed" }>; port: number }) {
  const { reason, detail } = status;
  const note = {
    port: t("端口 {port} 被别的程序占用了。", { port }),
    another: detail
      ? t("已经有一个 Tingvia Server 在运行，可能是这台电脑上另一个账户开的。换个端口就能一起用。")
      : t("已经有一个 Tingvia Server 在运行，可能是以前那个黑色窗口。把它关掉再试。"),
    data: t("找不到数据文件夹。如果它在移动硬盘上，接好硬盘就会自动启动。"),
    program: t("服务端程序不见了或打不开，可能被杀毒软件拦下了。请重新安装一次。"),
    crashed: t("服务意外停了。"),
    other: t("启动时出错了，日志里有详细原因。"),
  }[reason];
  const otherPort = (reason === "port" || reason === "another") && detail;
  const retry = (
    <Button variant={otherPort ? "outline" : "primary"} className="h-11 text-base" onClick={() => call("start")}>
      {t("再试一次")}
    </Button>
  );
  return (
    <Face key="failed" title={t("没能启动")} dot="off" note={note}>
      {reason === "data" && <PathBox path={detail} />}
      <div className="flex flex-col gap-2.5">
        {otherPort && (
          <Button variant="primary" className="h-11 text-base" onClick={() => call("set_port", { port: Number(detail) })}>
            {t("换成端口 {port}", { port: detail })}
          </Button>
        )}
        {retry}
        {reason === "data" && (
          <Button className="h-11 text-base" onClick={() => call("restart_setup")}>
            {t("重新设置")}
          </Button>
        )}
      </div>
      {(reason === "crashed" || reason === "other") && (
        <TextButton className="self-center" onClick={() => call("open", { what: "logs" })}>
          {t("查看日志")}
        </TextButton>
      )}
    </Face>
  );
}

function More({ state, onBack }: { state: State; onBack: () => void }) {
  const [port, setPort] = useState(String(state.port));
  const [resetting, setResetting] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const changed = port !== String(state.port);
  const row = "flex min-h-[52px] items-center justify-between gap-4 border-t border-line first:border-t-0 text-[14px]";
  return (
    <Face key="more" title={t("更多")} onBack={onBack}>
      <div className="-mt-1 flex flex-col">
        <form
          className="flex flex-col"
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            const n = Number(port);
            if (!Number.isInteger(n) || n < 1 || n > 65535) return setError(errorText("bad_port"));
            await call("set_port", { port: n }).then(onBack, (err) => setError(errorText(err)));
          }}
        >
          <label className={row}>
            {t("端口")}
            <span className="flex items-center gap-2">
              <Input inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.trim())} className="h-9! w-[88px]! text-right font-mono" />
              {changed && (
                <Button type="submit" size="sm" variant="primary">
                  {t("保存")}
                </Button>
              )}
            </span>
          </label>
          {changed && <p className="-mt-1 pb-3 text-[12.5px] leading-relaxed text-muted">{t("换端口后，已加入的设备要改用新地址。")}</p>}
        </form>
        {resetting ? (
          <form
            className="flex flex-col gap-2.5 border-t border-line py-3"
            onSubmit={async (e) => {
              e.preventDefault();
              setError("");
              await call("reset_password", { password }).then(
                () => (setResetting(false), setPassword(""), setDone(true)),
                (err) => setError(errorText(err)),
              );
            }}
          >
            <PasswordInput aria-label={t("新密码，至少 8 位")} placeholder={t("新密码，至少 8 位")} autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
            <Button type="submit" variant="primary" disabled={password.length < 8}>
              {t("重设管理员密码")}
            </Button>
          </form>
        ) : (
          <button type="button" className={`${row} text-left hover:text-amber-text`} onClick={() => (setResetting(true), setDone(false), setError(""))}>
            {t("重设管理员密码")}
            <IconChevron size={16} className="text-faint" />
          </button>
        )}
        {done && <p role="status" className="-mt-1 pb-3 text-[12.5px] leading-relaxed text-ok">{t("已重设，用新密码重新登录后台。")}</p>}
        {(resetting || done) && <p className="pb-3 text-[12.5px] leading-relaxed text-muted">{t("已经接上的设备、AI 助手和帮忙转有声书的电脑照样能用。怀疑有别人进过后台时，还要在后台里断开不认识的。")}</p>}
        {(["data", "logs"] as const).map((what) => (
          <div key={what} className={row}>
            {what === "data" && state.dataAtRisk ? (
              <span className="py-2">
                {t("数据文件夹")}
                <span className="block text-[12px] leading-snug wrap-anywhere text-muted">{t("在 {path}，清理文件时别删", { path: state.dataAtRisk })}</span>
              </span>
            ) : what === "data" ? (
              t("数据文件夹")
            ) : (
              t("日志")
            )}
            <Button size="sm" onClick={() => call("open", { what })} aria-label={`${t("打开")} ${what === "data" ? t("数据文件夹") : t("日志")}`}>
              {t("打开")}
            </Button>
          </div>
        ))}
      </div>
      <ErrorLine>{error}</ErrorLine>
      <p className="text-[12px] text-faint">{t("版本 {version}", { version: state.version })}</p>
    </Face>
  );
}
