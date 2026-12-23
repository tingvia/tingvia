// 外壳：顶栏（品牌、导航、搜索）+ 内容 + 页脚（语言、本设备、退出）。顶栏是半透明的琥珀纸面，滚动时内容从下面透过去
import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { IconBooks, IconLogout, IconSearch } from "../../admin/src/ui/icons";
import { cx } from "../../admin/src/ui/kit";
import { Pill } from "../../admin/src/ui/Pill";
import { Seal } from "../../admin/src/ui/Cover";
import { api, ApiError } from "./api";
import { getLangChoice, setLangChoice, t, useLang } from "./i18n";
import { keys } from "./queries";
import { IconHome } from "./ui/icons";
import { Player } from "./player/Player";
import { close as closePlayer, usePlayer } from "./player/store";

const NAV = [
  { href: "/", label: "首页", icon: IconHome },
  { href: "/works", label: "作品", icon: IconBooks },
] as const;

export function Layout({ children, serverName, device }: { children: ReactNode; serverName?: string; device: { name: string } | null }) {
  const [location, navigate] = useLocation();
  const qc = useQueryClient();
  useLang();
  const playing = usePlayer((s) => s.work != null);
  const expanded = usePlayer((s) => s.expanded);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const leave = async () => {
    setLeaving(true);
    setLeaveError(null);
    try {
      await api("/auth/leave", { method: "POST" });
    } catch (err) {
      // 401：令牌早就失效了，和退出成功一样。其他（断网、服务端出错）：Cookie 还在、设备还有效，
      // 不能装作已经退出——在公用电脑上，下一个人打开就又进来了
      if (!(err instanceof ApiError && err.status === 401)) {
        setLeaving(false);
        return setLeaveError((err as Error).message);
      }
    }
    closePlayer();
    qc.clear();
    qc.setQueryData(keys.me, null);
    navigate("/join", { replace: true });
  };
  return (
    <div className={cx("flex min-h-screen flex-col", playing && "pb-[72px]")}>
      {/* 播放页盖在上面时，背后这些都不能聚焦、读屏也读不到 */}
      <header inert={expanded} style={{ viewTransitionName: "site-chrome" }} className="sticky top-0 z-30 border-b border-line/80 bg-bg/80 backdrop-blur-xl backdrop-saturate-150">
        <div className="mx-auto flex h-16 max-w-[1180px] items-center gap-4 px-4 sm:px-8">
          <Link href="/" className="flex min-w-0 items-center gap-3">
            <Seal className="size-8 text-[17px]" />
            <span className="hidden flex-col leading-none sm:flex">
              <span className="font-display text-[22px] font-semibold tracking-[0.04em]">Tingvia</span>
              {serverName && serverName !== "Tingvia" && <span className="mt-1 max-w-[220px] truncate font-serif text-[11px] tracking-[0.18em] text-muted">{serverName}</span>}
            </span>
          </Link>
          <nav aria-label={t("主导航")} className="relative ml-2 flex gap-1">
            <Pill className="rounded-[10px] border border-gilt/45 bg-amber-soft" />
            {NAV.map(({ href, label, icon: Icon }) => {
              const active = href === "/" ? location === "/" : location === href || location.startsWith(`${href}/`);
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={cx(
                    "press relative flex h-10 items-center gap-2 rounded-[10px] px-3 text-[15px] tracking-[0.04em]",
                    active ? "font-semibold text-amber-text" : "text-ink-2 hover:bg-sunken/70 hover:text-ink",
                  )}
                >
                  <Icon />
                  {t(label)}
                </Link>
              );
            })}
          </nav>
          <Link href="/works?focus=search" aria-label={t("搜索")} title={t("搜索")} className="ml-auto grid size-10 place-items-center rounded-[10px] text-muted transition hover:bg-sunken hover:text-ink">
            <IconSearch size={20} />
          </Link>
        </div>
      </header>
      <main inert={expanded} className="mx-auto w-full max-w-[1180px] flex-1 px-4 pt-8 pb-16 sm:px-8">{children}</main>
      <footer inert={expanded} className="border-t border-line/70">
        <div className="mx-auto flex max-w-[1180px] flex-wrap items-center gap-x-5 gap-y-2 px-4 py-6 text-[13px] text-muted sm:px-8">
          <div role="radiogroup" aria-label={t("界面语言")} className="flex gap-1">
            {(
              [
                ["browser", t("跟随浏览器")],
                ["zh", "中文"], // i18n-ignore 语言名用各自的文字
                ["en", "English"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={getLangChoice() === v}
                onClick={() => setLangChoice(v)}
                className={cx("h-8 rounded-lg px-2.5 transition", getLangChoice() === v ? "bg-chip text-ink" : "hover:text-ink")}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="text-faint">{t("进度只保存在这个浏览器里，和 App 不互通")}</span>
          {device && (
            <span className="ml-auto flex items-center gap-3">
              <span className="truncate">{t("本设备：{name}", { name: device.name })}</span>
              <button type="button" onClick={leave} disabled={leaving} className="flex h-8 items-center gap-1.5 rounded-lg px-2 transition hover:bg-sunken hover:text-ink disabled:opacity-50">
                <IconLogout size={16} />
                {t("退出")}
              </button>
            </span>
          )}
          {leaveError && (
            <p role="alert" className="w-full text-right text-danger">
              {t("没能退出，这个浏览器还登录着，请重试：{error}", { error: leaveError })}
            </p>
          )}
        </div>
      </footer>
      <Player />
    </div>
  );
}
