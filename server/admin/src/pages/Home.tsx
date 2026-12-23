// 首页运营：推荐（首页顶部轮播）和公告（首页最上面的横幅），右边是 App 首页的预览
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "wouter";
import { api, coverSrc } from "../api";
import { fmtDay, fmtRange, fromLocalInput, swap, toLocalInput } from "../format";
import { t, type Key } from "../i18n";
import { keys, useAct, useFeatured, useNotices, useWorks } from "../queries";
import type { Featured, HomeStatus, Notice } from "../types";
import { Menu, SortableList } from "../ui/controls";
import { Cover } from "../ui/Cover";
import { Modal, useConfirm } from "../ui/feedback";
import { IconMegaphone, IconPlus } from "../ui/icons";
import { Badge, Button, cx, Empty, Field, Input, PageHeader, Textarea, type Tone } from "../ui/kit";
import { QueryError, StaleNotice } from "../ui/LoadError";
import { useSubmit } from "../ui/submit";
import { WorkPicker } from "../ui/WorkPicker";

const STATUS: Record<HomeStatus, [Key, Tone]> = {
  live: ["显示中", "ok"],
  scheduled: ["未开始", "soon"],
  ended: ["已结束", "off"],
  withdrawn: ["已撤下", "off"],
  unavailable: ["作品已删除，App 不显示", "bad"],
};
const StatusBadge = ({ s }: { s: HomeStatus }) => <Badge tone={STATUS[s][1]}>{t(STATUS[s][0])}</Badge>;

export function HomePage({ tab }: { tab: "featured" | "notices" }) {
  const featuredQuery = useFeatured();
  const noticesQuery = useNotices();
  const featured = featuredQuery.data;
  const notices = noticesQuery.data;
  const current = tab === "featured" ? featuredQuery : noticesQuery;
  const [editing, setEditing] = useState<{ kind: "featured"; item: Featured | null } | { kind: "notices"; item: Notice | null } | null>(null);

  return (
    <>
      <PageHeader
        ornament="home"
        title={t("首页运营")}
        subtitle={t("决定家人打开 App 时首页最上面看到什么。改完立刻生效，右边是 App 里的样子。")}
        actions={
          <Button variant="primary" icon={<IconPlus size={16} strokeWidth={2.2} />} onClick={() => setEditing({ kind: tab, item: null } as never)} data-testid="home-add">
            {tab === "featured" ? t("添加推荐") : t("写公告")}
          </Button>
        }
      />

      <nav aria-label={t("首页内容")} className="flex gap-1 self-start rounded-xl bg-track p-1">
        {(
          [
            ["/home", "featured", t("推荐"), featured?.length],
            ["/home/notices", "notices", t("公告"), notices?.length],
          ] as const
        ).map(([href, key, label, count]) => (
          <Link
            key={key}
            href={href}
            aria-current={tab === key ? "page" : undefined}
            className={cx("flex h-[38px] items-center gap-1.5 rounded-[9px] px-[18px] text-sm transition", tab === key ? "bg-surface font-semibold text-ink shadow-sm" : "text-muted hover:text-ink")}
          >
            {label}
            {count != null && <span className="text-xs opacity-65">{count}</span>}
          </Link>
        ))}
      </nav>

      <div className="flex flex-wrap items-start gap-8">
        <div className="flex min-w-0 flex-[999_1_480px] flex-col gap-4">
          <QueryError queries={[current]} />
          <StaleNotice query={current} />
          {tab === "featured" ? (
            <FeaturedList items={featured} onEdit={(item) => setEditing({ kind: "featured", item })} />
          ) : (
            <NoticeList items={notices} onEdit={(item) => setEditing({ kind: "notices", item })} />
          )}
        </div>
        <PhonePreview featured={featured ?? []} notices={notices ?? []} />
      </div>

      <FeaturedDialog open={editing?.kind === "featured"} item={editing?.kind === "featured" ? editing.item : null} onClose={() => setEditing(null)} />
      <NoticeDialog open={editing?.kind === "notices"} item={editing?.kind === "notices" ? editing.item : null} onClose={() => setEditing(null)} />
    </>
  );
}

// ───────────── 推荐 ─────────────

function FeaturedList({ items, onEdit }: { items: Featured[] | undefined; onEdit: (f: Featured) => void }) {
  const qc = useQueryClient();
  const act = useAct();
  const confirm = useConfirm();
  if (!items) return null;
  const reorder = async (next: Featured[]) => {
    // 先按新顺序显示；成功失败都重新拉取（失败时退回服务端的顺序）
    qc.setQueryData(keys.featured, next);
    await act(() => api("/featured/reorder", { method: "POST", body: { ids: next.map((f) => f.id) } }));
    await qc.invalidateQueries({ queryKey: keys.featured });
  };
  return (
    <>
      <p className="text-[13px] text-muted">{t("按顺序出现在首页顶部的轮播里，拖动排序。没设时间的一直显示。")}</p>
      {items.length === 0 ? (
        <Empty art="empty-home">{t("还没有推荐。挑几部想让家人听的作品，配一句推荐语。")}</Empty>
      ) : (
        <SortableList
          items={items}
          onReorder={reorder}
          className="overflow-hidden rounded-[20px] border border-line bg-surface"
          itemClassName="border-b border-line-soft last:border-b-0"
          renderItem={(f, i, handle) => (
            <div className="flex items-center gap-3.5 py-3.5 pr-4 pl-2" data-testid="featured-item">
              {handle}
              {f.work ? <Cover work={f.work} src={coverSrc(f.work)} size="sm" className="w-14 shrink-0 rounded-[10px]" /> : <div className="size-14 shrink-0 rounded-[10px] bg-chip" />}
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{f.work?.title ?? t("（作品不存在）")}</strong>
                  <StatusBadge s={f.status} />
                </div>
                <span className="text-sm text-ink-2">{f.blurb ? t("「{blurb}」", { blurb: f.blurb }) : <span className="text-faint">{t("没有推荐语")}</span>}</span>
                <span className="text-xs text-muted">{fmtRange(f.startsAt, f.endsAt)}</span>
              </div>
              <Button size="sm" onClick={() => onEdit(f)} data-testid="edit">
                {t("编辑")}
              </Button>
              <Menu
                items={[
                  { label: t("上移"), disabled: i === 0, onSelect: () => reorder(swap(items, i, i - 1)) },
                  { label: t("下移"), disabled: i === items.length - 1, onSelect: () => reorder(swap(items, i, i + 1)) },
                  {
                    label: t("删除"),
                    danger: true,
                    onSelect: async () => {
                      if (await confirm({ title: f.work ? t("删除「{name}」的推荐？", { name: f.work.title }) : t("删除这条推荐？"), action: t("删除"), danger: true }))
                        await act(() => api(`/featured/${f.id}`, { method: "DELETE" }), { invalidate: [keys.featured] });
                    },
                  },
                ]}
              />
            </div>
          )}
        />
      )}
    </>
  );
}

function FeaturedDialog({ open, item, onClose }: { open: boolean; item: Featured | null; onClose: () => void }) {
  const works = useWorks().data ?? [];
  const act = useAct();
  const [workId, setWorkId] = useState<string | null>(null);
  const [lastItem, setLastItem] = useState<Featured | null | undefined>(undefined);
  const [busy, submit] = useSubmit();
  // 打开时按要编辑的那条重置
  if (open && lastItem !== item) {
    setLastItem(item);
    setWorkId(item?.workId ?? null);
  }
  const close = () => {
    onClose();
    setLastItem(undefined);
  };
  return (
    <Modal open={open} onOpenChange={(o) => !o && close()} title={item ? t("编辑推荐") : t("添加推荐")}>
      <form
        className="flex flex-col gap-4"
        data-testid="featured-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!workId) return;
          const f = new FormData(e.currentTarget);
          const body = {
            workId,
            blurb: String(f.get("blurb")).trim() || null,
            startsAt: fromLocalInput(String(f.get("startsAt"))),
            endsAt: fromLocalInput(String(f.get("endsAt"))),
          };
          const ok = await submit(() =>
            act(() => api(item ? `/featured/${item.id}` : "/featured", { method: item ? "PATCH" : "POST", body }), {
              ok: item ? t("已保存") : t("已添加"),
              invalidate: [keys.featured],
            }),
          );
          if (ok) close();
        }}
      >
        <WorkPicker label={t("作品|单个")} works={works} value={workId} onChange={setWorkId} />
        <Field label={t("推荐语（可选，最多 60 字）")}>
          <Input name="blurb" maxLength={60} defaultValue={item?.blurb ?? ""} placeholder={t("一句话告诉家人为什么值得听")} />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t("开始（可选）")}>
            <Input name="startsAt" type="datetime-local" defaultValue={toLocalInput(item?.startsAt ?? null)} />
          </Field>
          <Field label={t("结束（可选）")}>
            <Input name="endsAt" type="datetime-local" defaultValue={toLocalInput(item?.endsAt ?? null)} />
          </Field>
        </div>
        <div className="flex justify-end gap-2.5">
          <Button onClick={close}>{t("取消")}</Button>
          <Button type="submit" variant="primary" disabled={busy || !workId}>
            {item ? t("保存") : t("添加")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ───────────── 公告 ─────────────

function NoticeList({ items, onEdit }: { items: Notice[] | undefined; onEdit: (n: Notice) => void }) {
  const act = useAct();
  const confirm = useConfirm();
  if (!items) return null;
  return (
    <>
      <p className="text-[13px] text-muted">{t("显示在 App 首页最上面。每台设备看过收起后不再出现（改了内容也不会再弹出）；同时有几条时先显示最新的，收起后显示下一条。")}</p>
      {items.length === 0 ? (
        <Empty>{t("还没有公告。")}</Empty>
      ) : (
        <ul className="overflow-hidden rounded-[20px] border border-line bg-surface">
          {items.map((n) => (
            <li key={n.id} className="flex flex-wrap items-start gap-3.5 border-b border-line-soft px-5 py-4 last:border-b-0" data-testid="notice-item">
              <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{n.title}</strong>
                  <StatusBadge s={n.status} />
                </div>
                {n.body && <p className="line-clamp-2 text-sm whitespace-pre-line text-ink-2">{n.body}</p>}
                <span className="text-xs text-muted">
                  {[
                    t("{date} 发布", { date: fmtDay(n.publishedAt) }),
                    n.work ? (n.work.deleted ? t("链接到《{name}》（已删除）", { name: n.work.title }) : t("链接到《{name}》", { name: n.work.title })) : null,
                    n.withdrawnAt ? t("{date} 撤下", { date: fmtDay(n.withdrawnAt) }) : fmtRange(n.startsAt, n.endsAt),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={() => onEdit(n)} data-testid="edit">
                  {t("编辑")}
                </Button>
                <Button
                  size="sm"
                  data-testid="toggle"
                  onClick={() =>
                    act(() => api(`/notices/${n.id}`, { method: "PATCH", body: { withdrawn: !n.withdrawnAt } }), {
                      ok: n.withdrawnAt ? t("已重新发布") : t("已撤下"),
                      invalidate: [keys.notices],
                    })
                  }
                >
                  {n.withdrawnAt ? t("重新发布") : t("撤下")}
                </Button>
                <Menu
                  items={[
                    {
                      label: t("删除"),
                      danger: true,
                      onSelect: async () => {
                        if (await confirm({ title: t("删除公告「{name}」？", { name: n.title }), action: t("删除"), danger: true }))
                          await act(() => api(`/notices/${n.id}`, { method: "DELETE" }), { invalidate: [keys.notices] });
                      },
                    },
                  ]}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function NoticeDialog({ open, item, onClose }: { open: boolean; item: Notice | null; onClose: () => void }) {
  const works = useWorks().data ?? [];
  const act = useAct();
  const [workId, setWorkId] = useState<string | null>(null);
  const [lastItem, setLastItem] = useState<Notice | null | undefined>(undefined);
  const [busy, submit] = useSubmit();
  if (open && lastItem !== item) {
    setLastItem(item);
    setWorkId(item?.work && !item.work.deleted ? item.work.id : null);
  }
  const close = () => {
    onClose();
    setLastItem(undefined);
  };
  return (
    <Modal open={open} onOpenChange={(o) => !o && close()} title={item ? t("编辑公告") : t("写公告")}>
      <form
        className="flex flex-col gap-4"
        data-testid="notice-form"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const body = {
            title: String(f.get("title")),
            body: String(f.get("body")),
            workId,
            startsAt: fromLocalInput(String(f.get("startsAt"))),
            endsAt: fromLocalInput(String(f.get("endsAt"))),
          };
          const ok = await submit(() =>
            act(() => api(item ? `/notices/${item.id}` : "/notices", { method: item ? "PATCH" : "POST", body }), {
              ok: item ? t("已保存") : t("已发布"),
              invalidate: [keys.notices],
            }),
          );
          if (ok) close();
        }}
      >
        <Field label={t("标题（最多 40 字）")}>
          <Input name="title" maxLength={40} required defaultValue={item?.title ?? ""} />
        </Field>
        <Field label={t("正文（可选，最多 500 字）")}>
          <Textarea name="body" maxLength={500} rows={3} defaultValue={item?.body ?? ""} />
        </Field>
        <WorkPicker label={t("链接到作品（可选，App 里显示「去听」）")} works={works} value={workId} onChange={setWorkId} optional />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t("开始（可选，默认立即）")}>
            <Input name="startsAt" type="datetime-local" defaultValue={toLocalInput(item?.startsAt ?? null)} />
          </Field>
          <Field label={t("结束（可选）")}>
            <Input name="endsAt" type="datetime-local" defaultValue={toLocalInput(item?.endsAt ?? null)} />
          </Field>
        </div>
        <div className="flex justify-end gap-2.5">
          <Button onClick={close}>{t("取消")}</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {item ? t("保存") : t("发布")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ───────────── App 首页预览 ─────────────

/** 大致还原 App 首页最上面：公告横幅 + 推荐轮播第一张（固定用墨色，不跟后台的深浅色走） */
function PhonePreview({ featured, notices }: { featured: Featured[]; notices: Notice[] }) {
  const live = featured.filter((f) => f.status === "live" && f.work);
  const notice = notices.find((n) => n.status === "live");
  const first = live[0];
  return (
    <figure className="mx-auto flex w-[300px] shrink-0 flex-col items-center gap-3">
      <div aria-hidden className="h-[600px] w-[300px] rounded-[48px] bg-[#1a1b1f] p-2.5 shadow-[0_30px_60px_-30px_rgb(26_25_22/0.55)]">
        <div className="flex h-full flex-col gap-3.5 overflow-hidden rounded-[40px] bg-[#0b0c0f] px-4 pt-[52px] pb-4 text-[#ece8e1]">
          <span className="font-serif text-[26px] font-bold">{t("首页")}</span>
          {notice && (
            <div className="flex items-start gap-2.5 rounded-2xl border border-[#f0a640]/30 bg-[#f0a640]/12 p-3">
              <IconMegaphone size={16} className="mt-0.5 shrink-0 text-[#f0a640]" />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-[13px] font-semibold">{notice.title}</span>
                {notice.body && <span className="line-clamp-1 text-[11px] text-[#b8b2a8]">{notice.body}</span>}
                {notice.work && !notice.work.deleted && <span className="text-[11px] font-semibold text-[#f0a640]">{t("去听")}</span>}
              </div>
              <span className="text-sm text-[#9a958c]">×</span>
            </div>
          )}
          {first?.work ? (
            <div className="relative flex h-[200px] shrink-0 flex-col justify-end gap-1 overflow-hidden rounded-[20px] bg-[#23392f] p-4">
              <div className="absolute inset-0">
                <Cover work={first.work} src={coverSrc(first.work)} className="size-full rounded-none shadow-none" />
              </div>
              <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
              <span className="relative text-[10px] font-semibold tracking-widest text-[#f0a640] uppercase">{t("推荐")}</span>
              <span className="relative text-base font-semibold">{first.work.title}</span>
              {first.blurb && <span className="relative line-clamp-2 text-xs text-[#d8d2c8]">{first.blurb}</span>}
            </div>
          ) : (
            <div className="grid h-[200px] shrink-0 place-items-center rounded-[20px] border border-dashed border-[#2c3039] text-xs text-[#7d786f]">{t("没有显示中的推荐")}</div>
          )}
          {live.length > 1 && (
            <div className="flex justify-center gap-[5px]">
              {live.map((f, i) => (
                <span key={f.id} className={cx("h-[5px] rounded-full", i === 0 ? "w-4 bg-[#f0a640]" : "w-[5px] bg-[#3a3d45]")} />
              ))}
            </div>
          )}
          <span className="mt-1 text-[15px] font-semibold">{t("继续收听")}</span>
          <div className="flex gap-2.5">
            {["#7a3b2e", "#1f2a3a", "#b9852f"].map((c) => (
              <span key={c} className="size-[76px] rounded-[10px]" style={{ background: c }} />
            ))}
          </div>
        </div>
      </div>
      <figcaption className="text-xs text-muted">{t("iPhone 首页预览 · 跟着左边的修改更新")}</figcaption>
    </figure>
  );
}
