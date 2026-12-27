import { useState } from "react";
import { Link } from "wouter";
import { api } from "../api";
import { fmtAgo, fmtDay } from "../format";
import { Art } from "../ui/Art";
import { t, tr, type Key } from "../i18n";
import { keys, useAct, useDevices, useInvites, useSettings } from "../queries";
import { OPEN_AWAY } from "../ui/AwayHelp";
import type { AccessMode, Device, Invite } from "../types";
import { Menu } from "../ui/controls";
import { useConfirm, useToast } from "../ui/feedback";
import { IconLaptop, IconPhone, IconTablet, IconTv } from "../ui/icons";
import { ART } from "../ui/artFiles";
import { QueryError, StaleNotice } from "../ui/LoadError";
import { useSubmit } from "../ui/submit";
import { Badge, Button, Card, cx, Empty, Field, Input, Mono, PageHeader, Segmented } from "../ui/kit";

const INVITE_STATUS: Record<Invite["status"], Key> = { active: "有效", expired: "已过期", used_up: "已用完", revoked: "已撤销" };
const MODE_TEXT: Record<AccessMode, Key> = {
  invite: "邀请码可以用几次、可以设有效期，加入时不用逐个确认设备。",
  private: "每个邀请码只能用一次，默认 24 小时内有效。",
  public: "不需要邀请，知道地址的人都能浏览和播放。",
};
const MODE_NAME: Record<AccessMode, Key> = { invite: "邀请模式", private: "私密模式", public: "公开模式" };

export function AccessPage() {
  const queries = [useSettings(), useInvites(), useDevices()] as const;
  const [settings, invites, devices] = [queries[0].data, queries[1].data, queries[2].data];
  const act = useAct();
  const [shownId, setShownId] = useState<string | null>(null);
  if (!settings || !invites || !devices) return <QueryError queries={[...queries]} />;
  // 撤销、过期、用完之后不再显示它的码和二维码
  const shown = invites.find((i) => i.id === shownId && i.status === "active");
  const codeOf = new Map(invites.map((i) => [i.id, i.code]));
  const active = devices.filter((d) => !d.revokedAt);
  const removed = devices.filter((d) => d.revokedAt);

  return (
    <>
      {/* 断网时三个会一起失败，提示一条就够 */}
      <StaleNotice query={queries.find((q) => q.error) ?? queries[0]} />
      <PageHeader
        ornament="access"
        title={t("设备与邀请")}
        subtitle={
          <>
            {tr("现在是{mode}：", {
              mode: (
                <Link href="/settings" className="font-medium text-amber-text">
                  {t(MODE_NAME[settings.accessMode])}
                </Link>
              ),
            })}
            {t(MODE_TEXT[settings.accessMode])}
          </>
        }
      />

      {settings.accessMode === "public" && (
        <Card className="flex flex-wrap items-center gap-6 p-6" data-testid="public-card">
          <img src="/admin/api/public-qr.svg" alt={t("加入这个服务器的二维码")} className="size-[184px] shrink-0 rounded-2xl bg-white p-3" data-testid="public-qr" />
          <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-2">
            <h2 className="ink-title font-serif text-[21px] tracking-[0.04em]">{t("公开模式")}</h2>
            <p className="text-sm text-muted">{t("任何人扫这个码或输入地址就能添加这个服务器，不需要邀请码。")}</p>
            <Mono>{settings.publicUrl}</Mono>
          </div>
        </Card>
      )}

      <div className="flex flex-wrap items-stretch gap-5">
        <InviteForm private={settings.accessMode === "private"} onCreated={(i) => setShownId(i.id)} />
        {shown ? <InviteCard invite={shown} homeOnly={settings.addresses.length > 0 && settings.addresses.every((a) => a.scope === "lan")} /> : <InviteHint />}
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="ink-title font-serif text-[21px] tracking-[0.04em]">
          {t("已加入的设备")} <span className="text-sm font-normal text-muted">· {active.length}</span>
        </h2>
        {devices.length === 0 ? (
          <Empty art="empty-access">{t("还没有设备加入。")}</Empty>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
            {[...active, ...removed].map((d) => (
              <DeviceCard key={d.id} device={d} via={d.inviteId ? codeOf.get(d.inviteId) : undefined} />
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="ink-title font-serif text-[21px] tracking-[0.04em]">{t("邀请记录")}</h2>
        {invites.length === 0 ? (
          <p className="text-sm text-muted">{t("还没有邀请。")}</p>
        ) : (
          <div className="relative overflow-x-auto rounded-2xl border border-line bg-surface">
            <table className="w-full min-w-[620px] border-collapse text-sm" data-testid="invites">
              <thead>
                <tr className="text-left text-xs text-muted">
                  {(["邀请码", "备注", "用了", "到期", "状态"] as const).map((h) => (
                    <th key={h} scope="col" className="border-b border-line-soft px-5 py-3 font-medium whitespace-nowrap">
                      {t(h)}
                    </th>
                  ))}
                  <th scope="col" className="border-b border-line-soft px-5 py-3"><span className="sr-only">{t("操作")}</span></th>
                </tr>
              </thead>
              <tbody>
                {invites.map((i) => (
                  <tr key={i.id} className="[&:not(:last-child)>td]:border-b [&>td]:border-line-soft">
                    <td className="px-5 py-3"><Mono className="tracking-wider">{i.code}</Mono></td>
                    <td className="px-5 py-3">{i.label ?? "—"}</td>
                    <td className="px-5 py-3 font-mono text-[13px]">{i.uses}{i.maxUses != null && ` / ${i.maxUses}`}</td>
                    <td className="px-5 py-3 whitespace-nowrap text-ink-2">{i.expiresAt ? fmtDay(i.expiresAt) : t("永久")}</td>
                    <td className="px-5 py-3"><Badge tone={i.status === "active" ? "ok" : "off"}>{t(INVITE_STATUS[i.status])}</Badge></td>
                    <td className="px-5 py-2 text-right whitespace-nowrap">
                      {i.status === "active" && (
                        <span className="inline-flex gap-1.5">
                          <Button size="sm" onClick={() => setShownId(i.id)} data-testid="show-qr">
                            {t("二维码")}
                          </Button>
                          <Button size="sm" variant="danger" data-testid="revoke" onClick={() => act(() => api(`/invites/${i.id}`, { method: "DELETE" }), { ok: t("已撤销"), invalidate: [keys.invites] })}>
                            {t("撤销")}
                          </Button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

const USES = () => [
  { value: "1", label: t("{n} 次", { n: 1 }) },
  { value: "5", label: t("{n} 次", { n: 5 }) },
  { value: "10", label: t("{n} 次", { n: 10 }) },
  { value: "none", label: t("不限") },
];
const HOURS = () => [
  { value: "24", label: t("{n} 天", { n: 1 }) },
  { value: "168", label: t("{n} 天", { n: 7 }) },
  { value: "720", label: t("{n} 天", { n: 30 }) },
  { value: "none", label: t("永久") },
];

function InviteForm({ private: isPrivate, onCreated }: { private: boolean; onCreated: (i: Invite) => void }) {
  const act = useAct();
  const [label, setLabel] = useState("");
  const [uses, setUses] = useState("5");
  const [hours, setHours] = useState(isPrivate ? "24" : "168");
  const [busy, submit] = useSubmit();
  const num = (v: string) => (v === "none" ? null : Number(v));
  return (
    <Card
      as="div"
      className="flex min-w-0 flex-[1_1_340px] flex-col gap-4 p-6"
    >
      <form
        className="flex flex-1 flex-col gap-4"
        data-testid="invite-form"
        onSubmit={async (e) => {
          e.preventDefault();
          const inv = await submit(() =>
            act(() => api<Invite>("/invites", { method: "POST", body: { label: label.trim() || undefined, maxUses: isPrivate ? 1 : num(uses), expiresInHours: num(hours) } }), {
              invalidate: [keys.invites],
            }),
          );
          if (inv) {
            setLabel("");
            onCreated(inv);
          }
        }}
      >
        <h2 className="ink-title font-serif text-[21px] tracking-[0.04em]">{t("生成邀请")}</h2>
        <Field label={t("备注")}>
          <Input name="label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("比如：妈妈的 iPad")} />
        </Field>
        {isPrivate ? (
          <p className="text-[13px] text-muted">{t("私密模式：每个邀请只能用一次。")}</p>
        ) : (
          <div className="flex flex-col gap-2 text-[13px] text-muted">
            {t("可以用几次")}
            <Segmented label={t("可以用几次")} value={uses} onChange={setUses} options={USES()} />
          </div>
        )}
        <div className="flex flex-col gap-2 text-[13px] text-muted">
          {t("有效期")}
          <Segmented label={t("有效期")} value={hours} onChange={setHours} options={HOURS()} />
        </div>
        <Button type="submit" variant="primary" className="mt-auto" disabled={busy}>
          {t("生成邀请")}
        </Button>
      </form>
    </Card>
  );
}

function InviteHint() {
  return (
    <Card as="div" className="flex min-w-0 flex-[1.4_1_420px] flex-col items-center justify-center gap-5 border-dashed p-6 text-center text-sm text-muted">
      {/* 信封和钥匙：还没生成邀请时，这块空着的地方先放一张小插画 */}
      <Art name="empty-access" className="h-auto w-[170px] max-w-[50%]" />
      <div className="flex max-w-md flex-col gap-2">
        <strong className="ink-title font-serif text-[19px] font-normal tracking-[0.06em] text-ink">{t("邀请怎么用")}</strong>
        <p>{t("生成后这里会显示二维码。家人用手机相机扫一下就会打开邀请页：装了 App 的直接在 App 里加入，没装的会引导去下载；在电脑上打开还能直接用浏览器收听。")}</p>
      </div>
    </Card>
  );
}

function InviteCard({ invite: i, homeOnly }: { invite: Invite; homeOnly: boolean }) {
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(i.inviteUrl);
      toast(t("已复制加入链接"));
    } catch {
      // 局域网 http 页面没有剪贴板接口：选中文字让人自己复制
      const el = document.getElementById(`join-${i.id}`);
      if (el) getSelection()?.selectAllChildren(el);
      toast(t("按 ⌘C / Ctrl+C 复制选中的链接"));
    }
  };
  return (
    <Card
      as="div"
      className={cx(
        "print-card relative flex min-w-0 flex-[1.4_1_420px] flex-wrap items-center gap-6 rounded-[6px] bg-cover",
        ART["invite-frame"] ? "border-transparent px-12 pt-[76px] pb-12" : "gilt-frame p-7",
        ART["invite-paper"] && "paper-card",
      )}
      style={ART["invite-paper"] ? { backgroundImage: `url("${ART["invite-paper"]}")` } : undefined}
      data-testid="invite-card"
    >
      {ART["invite-frame"] && (
        // 装帧边框按九宫格铺：原图（1200 宽）四角各 140px 是包角，缩到 48px 显示，直边拉伸
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 [border-image-repeat:stretch] [border-image-slice:140] [border-style:solid] [border-width:48px]"
          style={{ borderImageSource: `url("${ART["invite-frame"]}")` }}
        />
      )}
      {ART.ribbon && (
        // 丝带只露下半截（像夹在卡片上沿），高度不超过上边距，窄屏换行后也压不到二维码
        <span aria-hidden className="pointer-events-none absolute -top-1 left-12 h-[64px] w-6 overflow-hidden drop-shadow-sm">
          <img src={ART.ribbon} alt="" className="absolute bottom-0 left-0 h-auto w-full" />
        </span>
      )}
      <img src={`/admin/api/invites/${i.id}/qr.svg`} alt={t("邀请码 {code} 的二维码", { code: i.code })} className="size-[184px] shrink-0 rounded-2xl bg-white p-3" data-testid="invite-qr" />
      <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-2.5">
        <span className="font-serif text-[15px] tracking-[0.15em] text-amber-text">{i.label ? t("邀请 · {label}", { label: i.label }) : t("邀请")}</span>
        <span className="font-mono text-[28px] font-medium tracking-[0.08em] whitespace-nowrap" data-testid="invite-code">
          {i.code}
        </span>
        <p className="text-sm text-muted">
          {t("用手机相机扫码会打开邀请页：装了 App 的直接加入，没装的会引导去下载。也可以把加入链接发给对方，或在 App 里输入服务器地址和这个邀请码。")}{" "}
          {t("{uses}，{expires}。", {
            uses: i.maxUses != null ? t("可用 {n} 次", { n: i.maxUses }) : t("次数不限"),
            expires: i.expiresAt ? t("{date}到期", { date: fmtDay(i.expiresAt) }) : t("永久有效"),
          })}
        </p>
        {homeOnly && (
          <p className="text-[13px] text-muted print:hidden" data-testid="home-only">
            {tr("现在只能在家里的网络用。{link}", {
              link: (
                <Link href="/settings" onClick={() => sessionStorage.setItem(OPEN_AWAY, "1")} className="font-medium text-amber-text">
                  {t("在外面也想听？")}
                </Link>
              ),
            })}
          </p>
        )}
        <span id={`join-${i.id}`} className="sr-only">
          {i.inviteUrl}
        </span>
        <div className="mt-1 flex flex-wrap gap-2 print:hidden">
          <Button size="sm" onClick={copy}>
            {t("复制加入链接")}
          </Button>
          <Button size="sm" onClick={() => window.print()}>
            {t("打印卡片")}
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** 设备没有类型字段，按名字猜图标（App 加入时用的是系统里的设备名） */
function deviceIcon(name: string) {
  if (/tv|电视/i.test(name)) return IconTv; // i18n-ignore 认设备名，不是界面文字
  if (/ipad|pad|平板/i.test(name)) return IconTablet; // i18n-ignore
  if (/mac|book|电脑|pc/i.test(name)) return IconLaptop; // i18n-ignore
  return IconPhone;
}

function DeviceCard({ device: d, via }: { device: Device; via?: string }) {
  const act = useAct();
  const confirm = useConfirm();
  const Icon = deviceIcon(d.name);
  const online = !d.revokedAt && d.lastSeenAt != null && Date.now() - new Date(d.lastSeenAt).getTime() < 5 * 60_000;
  return (
    <li className={cx("flex items-center gap-3.5 rounded-2xl border border-line bg-surface p-4", d.revokedAt && "opacity-60")} data-testid="device">
      <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-xl bg-sunken text-ink-2">
        <Icon size={22} strokeWidth={1.7} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col leading-snug">
        <span className="truncate font-semibold">{d.name}</span>
        <span className="text-xs text-muted">
          {[
            via && t("邀请 {code}", { code: via }),
            t("{date}加入", { date: fmtDay(d.createdAt, false) }),
            d.revokedAt ? t("{date}移除", { date: fmtDay(d.revokedAt, false) }) : t("最近活动 {ago}", { ago: fmtAgo(d.lastSeenAt) }),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      {online && <span className="text-xs text-ok">{t("在线")}</span>}
      {d.revokedAt ? (
        <Badge>{t("已移除")}</Badge>
      ) : (
        <Menu
          items={[
            {
              label: t("移除这台设备"),
              danger: true,
              onSelect: async () => {
                if (await confirm({ title: t("移除「{name}」？", { name: d.name }), body: t("移除后这台设备将无法再访问，需要重新邀请。"), action: t("移除"), danger: true }))
                  await act(() => api(`/devices/${d.id}`, { method: "DELETE" }), { ok: t("已移除"), invalidate: [keys.devices] });
              },
            },
          ]}
        />
      )}
    </li>
  );
}
