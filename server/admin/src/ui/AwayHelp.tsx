import { t, tr } from "../i18n";
import { Mono } from "./kit";

/** 跳到设置页前记一下，过去后自动展开（后台用 # 做路由，不能再用锚点） */
export const OPEN_AWAY = "tingvia-open-away";

const GUIDE = "https://github.com/tingvia/tingvia/blob/main/server/";

/** 后台直接用端口打开时就是服务端对外的端口（Docker 可能映射成别的）；走了反向代理就看不出来，用默认的 */
const port = () => location.port || "8080";

const link = "text-amber-text underline underline-offset-2";

/** 「设置 → 对外地址」下面的说明：不懂网络的人照着做，也能在外面连上自己的服务器 */
export function AwayHelp() {
  return (
    <details id="away" className="group rounded-xl border border-line bg-sunken/50 text-[13px] leading-relaxed text-ink-2" data-testid="away-help">
      <summary className="cursor-pointer px-4 py-3 font-medium text-ink">{t("出门在外也想听？")}</summary>
      <div className="flex flex-col gap-4 border-t border-line px-4 py-4">
        <p>{t("在家不用设置，连着家里的 Wi-Fi 就能听。要在外面听，选一种：")}</p>
        <section className="flex flex-col gap-1.5">
          <h3 className="font-semibold text-ink">{t("自己用：Tailscale（推荐）")}</h3>
          <p>{t("它把手机和服务器连成一个私人网络，不用公网 IP，也不用改路由器。")}</p>
          <ol className="flex list-decimal flex-col gap-1.5 pl-5">
            <li>
              {tr("在服务器和手机上都{install}，登录同一个账号。", {
                install: (
                  <a href="https://tailscale.com/download" target="_blank" rel="noreferrer" className={link}>
                    {t("装上 Tailscale")}
                  </a>
                ),
              })}
            </li>
            <li>
              {tr("在服务器的终端里运行 {cmd}。第一次会给出一个网址，打开后按提示同意。", {
                cmd: <Mono className="rounded bg-surface px-1.5 py-0.5 text-xs text-ink select-all">{`tailscale serve --bg ${port()}`}</Mono>,
              })}
            </li>
            <li>{tr("把它显示的 {url} 地址填到上面的「对外地址」，保存。", { url: <Mono className="text-xs">https://….ts.net</Mono> })}</li>
          </ol>
          <p className="text-xs text-muted">
            {t("在外面听的时候，手机上的 Tailscale 要开着。NAS 上要用 SSH 登录后运行，命令前加 sudo。中国大陆的 App Store 里没有 Tailscale，要用其他地区的 Apple 账户下载。")}
          </p>
        </section>
        <section className="flex flex-col gap-1.5">
          <h3 className="font-semibold text-ink">{t("给家人用：自己的域名")}</h3>
          <p>
            {tr("家人的手机什么都不用装。需要一个域名，再用 Cloudflare Tunnel 或反向代理配上 https，做法见{guide}。", {
              guide: (
                <a href={GUIDE + t("README.zh-CN.md#从外网访问")} target="_blank" rel="noreferrer" className={link}>
                  {t("从外网访问的说明")}
                </a>
              ),
            })}
          </p>
        </section>
      </div>
    </details>
  );
}
