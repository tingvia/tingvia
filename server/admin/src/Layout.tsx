// 外壳：左侧导航（手机上变成顶部一行可横向滑动的导航）+ 内容区
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { t } from "./i18n";
import { keys, useLibraries, useServerInfo, useSettings, useTtsJobs, useWorks } from "./queries";
import { Art, hasArt } from "./ui/Art";
import { IconBooks, IconDevices, IconFolder, IconLogout, IconMegaphone, IconSliders, IconSpark, IconWave } from "./ui/icons";
import { cx } from "./ui/kit";
import { Pill } from "./ui/Pill";

const NAV = [
  { href: "/works", label: "作品", icon: IconBooks },
  { href: "/home", label: "首页运营", icon: IconMegaphone },
  { href: "/libraries", label: "媒体库", icon: IconFolder },
  { href: "/tts", label: "有声版", icon: IconWave },
  { href: "/agents", label: "Agent", icon: IconSpark },
  { href: "/access", label: "设备与邀请", icon: IconDevices },
  { href: "/settings", label: "设置", icon: IconSliders },
] as const;

export function Layout({ children, onLogout }: { children: ReactNode; onLogout: () => void }) {
  const [location] = useLocation();
  const settings = useSettings().data;
  const info = useServerInfo().data;
  const works = useWorks().data;
  const libraries = useLibraries().data;
  const scanning = libraries?.some((l) => l.status === "scanning");
  const generating = useTtsJobs().data?.items.some((j) => j.status === "running");
  // 媒体库扫完一次（上次扫描时间变了），作品列表和打开过的作品详情跟着刷新；第一次拿到媒体库不算
  const qc = useQueryClient();
  const scannedAt = libraries?.map((l) => l.lastScanAt).join();
  const lastScannedAt = useRef(scannedAt);
  useEffect(() => {
    const prev = lastScannedAt.current;
    lastScannedAt.current = scannedAt;
    if (prev === undefined || prev === scannedAt) return;
    qc.invalidateQueries({ queryKey: keys.works });
    qc.invalidateQueries({ queryKey: keys.workDetails });
  }, [qc, scannedAt]);

  // 手机上导航是横着滑的一行：当前这一项滑进来
  const nav = useRef<HTMLElement>(null);
  const page = location.split("/")[1];
  useEffect(() => {
    const el = nav.current;
    const link = el?.querySelector<HTMLElement>("[aria-current=page]");
    if (el && link && el.scrollWidth > el.clientWidth) el.scrollLeft = link.offsetLeft - (el.clientWidth - link.offsetWidth) / 2;
  }, [page]);

  return (
    <div className="flex min-h-screen flex-col bg-bg md:flex-row">
      <aside style={{ viewTransitionName: "site-chrome" }} className="bg-linen flex shrink-0 flex-col gap-3 border-b border-line px-3 pt-4 pb-2 md:sticky md:top-0 md:h-screen md:w-[248px] md:gap-6 md:border-r md:border-b-0 md:border-r-gilt/45 md:px-4 md:py-7">
        {/* 书名页式的品牌：大号 Tingvia 字样、服务器名，下面一道烫金细线；手机上缩成一行 */}
        <div className="flex items-baseline gap-3 px-2.5 md:flex-col md:items-center md:gap-1.5 md:px-0 md:pt-1">
          <span className="font-display text-[24px] leading-none font-semibold tracking-[0.04em] md:text-[34px]">Tingvia</span>
          <span className="min-w-0 truncate font-serif text-xs tracking-[0.18em] text-ink-2 md:max-w-full md:text-[13px]" data-testid="server-name">
            {settings?.name ?? " "}
          </span>
          {info?.version && <span className="hidden text-[11px] tracking-[0.12em] text-faint md:block">{info.version}</span>}
        </div>
        <div aria-hidden className="mx-6 -mt-2 hidden border-t border-gilt/40 md:block" />
        <nav ref={nav} aria-label={t("主导航")} className="relative -mx-1 flex gap-0.5 overflow-x-auto px-1 md:mx-0 md:flex-col md:overflow-visible md:px-0">
          {/* 描金选中底：切换页面时滑到新的一项 */}
          <Pill className="rounded-[10px] border border-gilt/45 bg-amber-soft shadow-[inset_0_1px_0_rgb(255_255_255/0.06)]" />
          {NAV.map(({ href, label, icon: Icon }) => {
            const active = location === href || location.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "relative flex min-h-11 shrink-0 items-center gap-3.5 rounded-[10px] border border-transparent px-3.5 text-[15px] tracking-[0.04em] whitespace-nowrap transition md:min-h-12",
                  active ? "font-semibold text-amber-text" : "text-ink-2 hover:bg-sunken/60 hover:text-ink",
                )}
              >
                <Icon />
                <span className="md:flex-1">{t(label)}</span>
                {href === "/works" && works && <span className={cx("text-xs", !active && "text-muted")}>{works.length}</span>}
                {href === "/libraries" && scanning && <span role="img" aria-label={t("正在扫描")} className="size-2 rounded-full bg-scan" />}
                {href === "/tts" && generating && <span role="img" aria-label={t("正在生成")} className="size-2 rounded-full bg-scan" />}
              </Link>
            );
          })}
        </nav>
        {hasArt("exlibris") && (
          // 藏书票：图下方留了一条空白，代码在那里写服务器名（像票主的名字）；矮屏幕上让给导航
          <div aria-hidden className="relative mx-auto mt-auto hidden w-[128px] [@media(min-height:640px)]:md:block">
            <Art name="exlibris" className="h-auto w-full drop-shadow-[0_6px_10px_rgb(26_25_22/0.18)]" />
            <span className="absolute inset-x-3 bottom-[9%] truncate text-center font-serif text-[10px] tracking-[0.2em] text-ink-2/80">
              {settings?.name}
            </span>
          </div>
        )}
        <div aria-hidden className={cx("mx-2.5 -mb-4 hidden border-t border-gilt/35 md:block", !hasArt("exlibris") && "md:mt-auto")} />
        <button
          type="button"
          onClick={onLogout}
          className="hidden min-h-11 items-center gap-3 rounded-[10px] px-3 text-sm text-muted transition hover:text-ink md:flex"
        >
          <IconLogout />
          {t("退出登录")}
        </button>
      </aside>
      <main className="min-w-0 flex-1 px-4 pt-8 pb-20 sm:px-8 lg:px-14 lg:pt-10">
        <div className="mx-auto flex max-w-[1120px] flex-col gap-6">{children}</div>
        <button type="button" onClick={onLogout} className="mx-auto mt-12 flex min-h-11 items-center gap-2 text-sm text-muted md:hidden">
          <IconLogout />
          {t("退出登录")}
        </button>
      </main>
    </div>
  );
}
