// 邀请页 /invite#url=…&sid=…&code=…（参数放在 # 后面，不进服务器和反向代理的访问日志；老链接 /invite?… 也认）：后台邀请二维码、复制的邀请链接打开的就是这里（server/src/routes/admin.ts inviteUrl）。
// 和 tingvia://join 链接参数相同，但没装 App 的人用相机扫也能打开：
// - iPhone / iPad：「在 Tingvia App 中打开」跳 tingvia://join；没装的先去 App Store 下载，装好回来再点一次
// - 电脑、安卓：直接在浏览器里收听；想用手机的，扫页面上的码到手机上打开同一个页面
// 打开这个页面不会自动用掉邀请码（私密模式的码只能用一次，留给 App）；点了「在浏览器里收听」才加入
import QRCode from "qrcode";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { Art, hasArt } from "../../../admin/src/ui/Art";
import { Button, cx } from "../../../admin/src/ui/kit";
import { APP_STORE_URL, isAppleMobile } from "../appStore";
import { inviteParams, trustedAddresses } from "../inviteLink";
import { t } from "../i18n";
import { useMe, useServerInfo } from "../queries";

export function InvitePage() {
  const info = useServerInfo().data;
  const me = useMe();
  const [, navigate] = useLocation();
  const search = useSearch();
  // 参数在 # 后面：地址栏只改了 # 时页面不刷新，要跟着 hashchange 更新
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const update = () => setHash(location.hash);
    addEventListener("hashchange", update);
    return () => removeEventListener("hashchange", update);
  }, []);
  const params = useMemo(() => inviteParams(search, hash), [search, hash]);
  const code = params.get("code") ?? "";
  const apple = useMemo(isAppleMobile, []);
  const art = hasArt("login");

  // App 的加入链接。链接里的参数谁都能改：地址只保留这台服务器自己报的（或这个页面自己的地址），
  // 免得有人借这台服务器的域名做一个让 App 加入别的服务器的链接。sid 用服务器自己的；/server/info 还没回来时先用链接里的
  // （地址已经限定在这台服务器，sid 被改过的话 App 核对时对不上，加入不了，不会连到别处）
  const appLink = useMemo(() => {
    const p = new URLSearchParams();
    for (const u of trustedAddresses(params.getAll("url"), info?.addresses?.map((a) => a.url) ?? [], location.origin)) p.append("url", u);
    const sid = info?.serverId ?? params.get("sid");
    if (sid) p.set("sid", sid);
    if (code) p.set("code", code);
    return `tingvia://join?${p}`;
  }, [params, info, code]);

  // 已经加入、或公开模式：直接进首页；否则去加入页（带着邀请码，会直接加入这个浏览器）
  const listenInBrowser = () => {
    if (me.data) navigate("/", { replace: true });
    else navigate(code ? `/join?code=${encodeURIComponent(code)}` : "/join", { replace: true });
  };

  return (
    <div className="relative grid min-h-screen place-items-center overflow-hidden px-4 py-12">
      {art && (
        <div aria-hidden className="pointer-events-none absolute inset-0 hidden md:block">
          <Art name="login" className="login-art size-full object-cover object-left" />
        </div>
      )}
      <div className={cx("relative flex w-full max-w-[440px] flex-col items-center gap-8", art && "md:mr-[6%] md:ml-auto lg:mr-[8%]")}>
        <div className="gilt-frame gilt-corners flex w-full flex-col gap-6 rounded-[3px] bg-surface/95 px-8 pt-11 pb-8 shadow-pop backdrop-blur-sm sm:px-10" data-testid="invite-page">
          <div className="flex flex-col items-center gap-3 text-center">
            <h1 className="font-display text-[56px] leading-none font-medium tracking-[0.04em]">Tingvia</h1>
            {info?.name && info.name !== "Tingvia" && <p className="font-serif text-[17px] tracking-[0.2em] text-ink-2">{info.name}</p>}
            <p className="text-[14px] text-muted">{code ? t("你收到了加入这台服务器的邀请") : t("用 Tingvia App 或浏览器收听这台服务器上的有声书、课程和剧集")}</p>
          </div>

          {apple ? (
            <>
              <div className="flex flex-col gap-3">
                <a href={appLink} className="press inline-flex h-12 items-center justify-center rounded-[10px] bg-amber px-[18px] text-base font-semibold text-on-amber hover:brightness-105" data-testid="open-app">
                  {t("在 Tingvia App 中打开")}
                </a>
                <Download />
                {APP_STORE_URL && <p className="text-center text-[12px] leading-relaxed text-faint">{t("装好后回到这个页面，再点一次「在 Tingvia App 中打开」。")}</p>}
              </div>
              <Manual code={code} />
              <Button variant="ghost" onClick={listenInBrowser} data-testid="listen-in-browser">
                {t("先在浏览器里收听")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="primary" className="h-12 text-base" onClick={listenInBrowser} data-testid="listen-in-browser">
                {t("在浏览器里收听")}
              </Button>
              <PhoneHandoff />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** 下载 App：上架前没有地址，说明一句 */
function Download() {
  if (!APP_STORE_URL) return <p className="text-center text-[13px] text-muted">{t("还没装 App？Tingvia App 即将上架 App Store，现在可以先在浏览器里收听。")}</p>;
  return (
    <a href={APP_STORE_URL} target="_blank" rel="noopener" className="press inline-flex h-11 items-center justify-center rounded-[10px] border border-line-strong px-[18px] text-[15px] text-ink hover:bg-sunken" data-testid="app-store">
      {t("还没装？去 App Store 下载")}
    </a>
  );
}

/** App 里手动添加时要填的：服务器地址、邀请码（扫码跳转失败、或装完 App 不想回来时用） */
function Manual({ code }: { code: string }) {
  return (
    <div className="flex flex-col gap-2 rounded-[6px] border border-line-soft bg-sunken/60 px-4 py-3 text-[13px]">
      <p className="text-muted">{t("也可以在 App 里手动添加这台服务器：")}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted">{t("服务器地址")}</dt>
        <dd className="font-mono break-all select-all">{location.origin}</dd>
        {code && (
          <>
            <dt className="text-muted">{t("邀请码")}</dt>
            <dd className="font-mono tracking-[0.08em] select-all" data-testid="invite-code">
              {code}
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}

/** 电脑上打开的：想用 iPhone / iPad 听，用手机相机扫这个码，在手机上打开同一个邀请页 */
function PhoneHandoff() {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let alive = true;
    void QRCode.toString(location.href, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#1b1a17", light: "#ffffff" } }).then((s) => alive && setSvg(s));
    return () => {
      alive = false;
    };
  }, []);
  return (
    <div className="flex items-center gap-4 border-t border-line-soft pt-6">
      <div className="size-[112px] shrink-0 rounded-[6px] border border-line bg-white p-2">
        {/* 二维码由 qrcode 库在本页生成，不含外部内容 */}
        {svg && <div role="img" aria-label={t("在手机上打开这个邀请的二维码")} className="size-full [&>svg]:size-full" dangerouslySetInnerHTML={{ __html: svg }} />}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="text-[14px] font-medium">{t("用 iPhone 或 iPad 收听")}</p>
        <p className="text-[13px] text-muted">{t("用手机相机扫这个码，按提示打开或下载 Tingvia App。")}</p>
        {APP_STORE_URL && (
          <a href={APP_STORE_URL} target="_blank" rel="noopener" className="text-[13px] text-amber-text hover:underline">
            {t("在 App Store 查看")}
          </a>
        )}
      </div>
    </div>
  );
}

