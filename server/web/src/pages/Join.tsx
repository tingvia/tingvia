// 加入页：用已加入的 App 扫码登录，或输入邀请码 / 打开带 ?code= 的链接直接加入。令牌由服务端放进 HttpOnly Cookie，页面拿不到
import { useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { Art, hasArt } from "../../../admin/src/ui/Art";
import { Button, cx, Input, Segmented } from "../../../admin/src/ui/kit";
import { api, ApiError } from "../api";
import { t } from "../i18n";
import { keys, useServerInfo } from "../queries";
import { APP_STORE_URL } from "../appStore";

type Mode = "scan" | "code";

export function JoinPage() {
  const qc = useQueryClient();
  const info = useServerInfo().data;
  const [, navigate] = useLocation();
  const params = new URLSearchParams(useSearch());
  const linkCode = params.get("code") ?? "";
  const [mode, setMode] = useState<Mode>(linkCode ? "code" : "scan");
  // 服务器不允许扫码登录（private 模式默认、后台关了配对）时只剩邀请码
  const [scanAvailable, setScanAvailable] = useState(true);
  const art = hasArt("login");

  const joined = async () => {
    await qc.invalidateQueries({ queryKey: keys.me });
    navigate("/", { replace: true });
  };

  const showScan = scanAvailable && mode === "scan";

  return (
    <div className="relative grid min-h-screen place-items-center overflow-hidden px-4 py-12">
      {art && (
        <div aria-hidden className="pointer-events-none absolute inset-0 hidden md:block">
          <Art name="login" className="login-art size-full object-cover object-left" />
        </div>
      )}
      <div className={cx("relative flex w-full max-w-[420px] flex-col items-center gap-8", art && "md:mr-[6%] md:ml-auto lg:mr-[8%]")}>
        <div className="gilt-frame gilt-corners flex w-full flex-col gap-4 rounded-[3px] bg-surface/95 px-8 pt-11 pb-8 shadow-pop backdrop-blur-sm sm:px-10">
          <div className="mb-3 flex flex-col items-center gap-3 text-center">
            <h1 className="font-display text-[56px] leading-none font-medium tracking-[0.04em]">Tingvia</h1>
            {info?.name && info.name !== "Tingvia" && <p className="font-serif text-[17px] tracking-[0.2em] text-ink-2">{info.name}</p>}
            <p className="text-[13px] text-muted">{t("在浏览器里收听这台服务器上的有声书、课程和剧集")}</p>
          </div>
          {scanAvailable && (
            <div className="flex justify-center">
              <Segmented
                label={t("加入方式")}
                style="track"
                value={mode}
                onChange={setMode}
                options={[
                  { value: "scan", label: t("扫码登录") },
                  { value: "code", label: t("邀请码") },
                ]}
              />
            </div>
          )}
          {showScan ? (
            <ScanLogin onJoined={joined} onUnavailable={() => setScanAvailable(false)} />
          ) : (
            <CodeJoin linkCode={linkCode} onJoined={joined} />
          )}
        </div>
      </div>
    </div>
  );
}

function CodeJoin({ linkCode, onJoined }: { linkCode: string; onJoined: () => Promise<void> }) {
  const [code, setCode] = useState(linkCode);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const join = async (value: string) => {
    setError("");
    setBusy(true);
    try {
      await api("/auth/join", { method: "POST", body: { code: value, cookie: true } });
      await onJoined();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // 扫码链接带着邀请码：直接加入一次（失败了留在页面上，可以改了再试）
  const tried = useRef(false);
  useEffect(() => {
    if (linkCode && !tried.current) {
      tried.current = true;
      void join(linkCode);
    }
  }, [linkCode]);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void join(code);
      }}
    >
      <label className="flex flex-col gap-2 text-[13px] text-muted">
        {t("邀请码")}
        <Input
          name="code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          required
          autoFocus={!linkCode}
          placeholder="K7Q2-9XZM-4HTP"
          className="h-12 text-center font-mono text-lg tracking-[0.12em] uppercase"
        />
      </label>
      {error && (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" className="h-12 text-base" disabled={busy || !code.trim()}>
        {busy ? t("正在加入…") : t("加入")}
      </Button>
      <p className="text-center text-[12px] leading-relaxed text-faint">{t("邀请码由服务器管理员提供。加入后这个浏览器会出现在后台的设备列表里，管理员随时可以移除。")}</p>
    </form>
  );
}

type WebLogin = { id: string; secret: string; link: string; expiresAt: string };
type PollResult = { status: "pending" | "approved" | "denied" | "expired" };
type ScanState = { kind: "loading" } | { kind: "ready"; svg: string } | { kind: "ended"; svg: string; reason: "expired" | "denied" } | { kind: "error"; message: string };

const POLL_MS = 2000;

/**
 * 扫码登录（spec/openapi.yaml「网页扫码登录」）：要一个二维码，每 2 秒问一次结果。
 * 手机确认后服务端把这个浏览器自己的令牌放进 Cookie；过期或被拒绝时换一个新的。
 */
function ScanLogin({ onJoined, onUnavailable }: { onJoined: () => Promise<void>; onUnavailable: () => void }) {
  const [state, setState] = useState<ScanState>({ kind: "loading" });
  const [round, setRound] = useState(0);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setState({ kind: "loading" });

    (async () => {
      let req: WebLogin;
      let svg: string;
      try {
        req = await api<WebLogin>("/auth/web-login", { method: "POST" });
        svg = await QRCode.toString(req.link, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#1b1a17", light: "#ffffff" } });
      } catch (err) {
        if (!alive) return;
        // 不允许扫码（403 pairing_disabled）或 public 模式（400）：只剩邀请码
        if (err instanceof ApiError && (err.code === "pairing_disabled" || err.status === 400)) onUnavailable();
        else setState({ kind: "error", message: (err as Error).message });
        return;
      }
      if (!alive) return;
      setState({ kind: "ready", svg });

      const tick = async () => {
        if (!alive) return;
        try {
          const r = await api<PollResult>("/auth/web-login/poll", { method: "POST", body: { id: req.id, secret: req.secret } });
          if (!alive) return;
          if (r.status === "approved") return void (await onJoined());
          if (r.status === "denied" || r.status === "expired") return setState({ kind: "ended", svg, reason: r.status });
        } catch {
          // 网络抖一下不要紧，接着问；过期由服务端告诉我们
        }
        if (alive) timer = setTimeout(tick, POLL_MS);
      };
      timer = setTimeout(tick, POLL_MS);
    })();

    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [round]);

  const refresh = () => setRound((n) => n + 1);
  const svg = state.kind === "ready" || state.kind === "ended" ? state.svg : null;

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="relative grid size-[212px] place-items-center rounded-[6px] border border-line bg-white p-3 shadow-sm">
        {svg ? (
          // 二维码由 qrcode 库在本页生成，不含外部内容
          <div aria-label={t("登录二维码")} role="img" className={cx("size-full transition-opacity [&>svg]:size-full", state.kind === "ended" && "opacity-15")} dangerouslySetInnerHTML={{ __html: svg }} />
        ) : state.kind === "error" ? (
          <p className="px-2 text-center text-[13px] text-danger">{state.message}</p>
        ) : (
          <div className="size-full animate-pulse rounded-[3px] bg-sunken" />
        )}
        {state.kind === "ended" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 text-center">
            <p className="text-[14px] font-medium text-[#1b1a17]">{state.reason === "denied" ? t("已在手机上拒绝") : t("二维码已过期")}</p>
            <Button variant="primary" onClick={refresh}>
              {t("刷新二维码")}
            </Button>
          </div>
        )}
        {state.kind === "error" && (
          <Button className="absolute bottom-3" onClick={refresh}>
            {t("重试")}
          </Button>
        )}
      </div>
      <div className="flex flex-col items-center gap-1.5 text-center">
        <p className="text-[15px] font-medium">{t("用 Tingvia App 扫一扫")}</p>
        <p className="text-[13px] text-muted">{t("用手机相机扫，或在 App 首页右上角「+」里选「扫描二维码」。在手机上确认后，这里会自动进入。")}</p>
      </div>
      <p className="text-center text-[12px] leading-relaxed text-faint">
        {t("手机需要已经加入这台服务器。确认后这个浏览器会单独出现在后台的设备列表里，管理员随时可以移除。")}
      </p>
      <p className="text-center text-[12px] text-faint">
        {APP_STORE_URL ? (
          <a href={APP_STORE_URL} target="_blank" rel="noopener" className="text-amber-text hover:underline">
            {t("还没装 Tingvia App？去 App Store 下载")}
          </a>
        ) : (
          t("Tingvia App 即将上架 App Store。没有 App 的话，请向管理员要邀请码。")
        )}
      </p>
    </div>
  );
}
