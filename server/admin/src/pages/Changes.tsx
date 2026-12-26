// 改动记录：Agent 每一批改了什么，整批撤销。标题、说明、书名都是外来文字，只当纯文本显示
import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link } from "wouter";
import { api } from "../api";
import { fmtDay, KIND_LABEL } from "../format";
import { t, type Key } from "../i18n";
import { keys, useAct, useBatch, useBatches } from "../queries";
import type { Change, ChangeBatch, ChangeBatchDetail, ChangeField, KeptReason, WorkKind } from "../types";
import { useConfirm } from "../ui/feedback";
import { IconBack } from "../ui/icons";
import { QueryError, StaleNotice } from "../ui/LoadError";
import { Badge, Button, Card, cx, Empty, PageHeader } from "../ui/kit";
import { useSubmit } from "../ui/submit";
import { agentName } from "./agentShared";

const FIELD_LABEL: Record<ChangeField, Key> = {
  title: "书名",
  subtitle: "副标题",
  author: "作者",
  narrator: "演播",
  description: "简介",
  kind: "类型",
  tags: "标签",
  series: "系列",
  cover: "封面",
  ebook: "配对的电子书",
  documents: "文档的位置",
};

/** 撤销时保留的：徽标，和一句为什么（能说出现在的值的，后面接上） */
const KEPT: Record<KeptReason, [Key, Key]> = {
  edited_by_admin: ["你改过", "你又改成："],
  changed_by_batch: ["后来又改过", "后来的一批又改成："],
  changed: ["后来变了", "现在是："],
  converted: ["不能撤", "现在的电子书已经转成有声书，换掉的话声音就对不上了。"],
  work_gone: ["作品不在了", "作品已经删除或隐藏，没法改回去。"],
  cannot_restore: ["改不回去", "原来的文件或作品已经不在，没法改回去。"],
};
const WITH_CURRENT: KeptReason[] = ["edited_by_admin", "changed_by_batch", "changed"];

export function ChangesPage({ id }: { id: string | null }) {
  const query = useBatches();
  if (!query.data) return <QueryError queries={[query]} />;
  const batches = query.data.pages.flatMap((p) => p.items);
  // 宽屏左右两栏，没选就看最近的一批；手机上先列表，点进去再看明细
  const shown = id ?? batches[0]?.id;
  return (
    <>
      <StaleNotice query={query} />
      <div className="flex flex-col gap-4">
        <Link href="/agents" className={cx("items-center gap-1.5 self-start text-sm font-medium text-amber-text", id ? "hidden lg:flex" : "flex")}>
          <IconBack size={16} />
          {t("回到 Agent")}
        </Link>
        {id && (
          <Link href="/agents/changes" className="flex items-center gap-1.5 self-start text-sm font-medium text-amber-text lg:hidden">
            <IconBack size={16} />
            {t("全部改动")}
          </Link>
        )}
        <PageHeader title={t("改动记录")} subtitle={t("Agent 改过什么，都在这里，保留 90 天。")} />
      </div>
      {batches.length === 0 && !id ? (
        <Empty>{t("还没有改动。Agent 整理书库后，每一批都会列在这里，随时能撤销。")}</Empty>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
          <Card as="div" className={cx("min-w-0 overflow-hidden", id && "hidden lg:block")} data-testid="batches">
            <h2 className="border-b border-line-soft px-5 py-3.5 font-semibold">{t("最近")}</h2>
            <ul>
              {batches.map((b) => (
                <li key={b.id} className="border-b border-line-soft last:border-b-0">
                  <BatchLink batch={b} active={b.id === shown} />
                </li>
              ))}
            </ul>
            {query.hasNextPage && (
              <button type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} className="min-h-11 w-full border-t border-line-soft px-5 text-left text-sm font-medium text-amber-text">
                {t("看更早的")}
              </button>
            )}
          </Card>
          {shown && (
            <div className={cx("min-w-0", !id && "hidden lg:block")}>
              <BatchDetail key={shown} id={shown} />
            </div>
          )}
        </div>
      )}
    </>
  );
}

const StatusBadge = ({ status }: { status: ChangeBatch["status"] }) => (status === "applied" ? null : <Badge data-testid="batch-status">{status === "undone" ? t("已撤销|改动") : t("撤销了一部分")}</Badge>);

function BatchLink({ batch: b, active }: { batch: ChangeBatch; active: boolean }) {
  return (
    <Link href={`/agents/changes/${b.id}`} aria-current={active ? "true" : undefined} data-testid="batch" className={cx("flex flex-col items-start gap-1 px-5 py-3.5", active ? "lg:bg-amber-soft" : "hover:bg-sunken")}>
      <span className="line-clamp-2 max-w-full font-semibold break-words">{b.title}</span>
      <span className="max-w-full text-[13px] break-words text-muted">{[agentName(b.agent), fmtDay(b.updatedAt), t("{n} 部", { n: b.works })].join(" · ")}</span>
      <StatusBadge status={b.status} />
    </Link>
  );
}

// ───────────── 一批 ─────────────

function BatchDetail({ id }: { id: string }) {
  const query = useBatch(id);
  const act = useAct();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [busy, submit] = useSubmit();
  /** 刚才那次撤销里，本来能撤、真动手却改不回去的 */
  const [failed, setFailed] = useState(0);
  if (!query.data) return <QueryError queries={[query]} />;
  const batch = query.data.pages[0]!;
  const items = query.data.pages.flatMap((p) => p.items);
  const { undoableWorks: undoable, keptWorks: kept } = batch;
  const reasons = items.flatMap((w) => w.changes).flatMap((c) => (c.state === "kept" ? [c.reason] : []));
  const keptShown = items.filter((w) => w.changes.some((c) => c.state === "kept")).length;
  // 看到了全部保留的，而且都是自己改的，才能说是「你改过」
  const allMine = keptShown === kept && reasons.every((r) => r === "edited_by_admin");
  const keptNote =
    kept === 0
      ? null
      : undoable === 0
        ? t("有 {n} 部保留现在的样子，原因写在下面。", { n: kept })
        : allMine
          ? t("其中 {n} 部你后来自己又改过，撤销时保留你改的。", { n: kept })
          : t("其中 {n} 部有些改动撤不了，会保留现在的样子，原因写在下面。", { n: kept });

  const undo = () =>
    submit(async () => {
      const ok = await confirm({
        title: t("撤销「{name}」？", { name: batch.title }),
        body: (
          <>
            <p>{t("{n} 部作品会改回原来的样子，撤销后不能再恢复。", { n: undoable })}</p>
            {keptNote && <p className="mt-2">{keptNote}</p>}
          </>
        ),
        action: t("撤销改动"),
        danger: true,
      });
      if (!ok) return;
      const r = await act(() => api<{ undone: { works: number }; kept: { works: number }; batch: ChangeBatchDetail }>(`/agents/batches/${id}/undo`, { method: "POST" }));
      if (!r) return;
      qc.setQueryData(keys.batch(id), { pages: [r.batch], pageParams: [""] });
      setFailed(r.batch.undoableWorks);
      await act(async () => undefined, {
        ok: r.kept.works > 0 ? t("撤销了 {n} 部，{kept} 部有保留", { n: r.undone.works, kept: r.kept.works }) : t("撤销了 {n} 部", { n: r.undone.works }),
        invalidate: [keys.batches, keys.works, keys.workDetails, keys.featured],
      });
    });

  return (
    <Card className="overflow-hidden" data-testid="batch-detail">
      <div className="flex flex-col gap-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-1">
            <h2 className="text-lg font-semibold break-words">{batch.title}</h2>
            {batch.note && <p className="text-sm break-words whitespace-pre-line text-muted">{t("{name} 的说明：{note}", { name: agentName(batch.agent), note: batch.note })}</p>}
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
              {[agentName(batch.agent), batch.agent?.client !== "other" && batch.agent?.name, batch.agent?.revoked && t("已断开"), fmtDay(batch.updatedAt), t("{n} 部", { n: batch.works })].filter(Boolean).join(" · ")}
              <StatusBadge status={batch.status} />
            </div>
          </div>
          {undoable > 0 && (
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void undo()} data-testid="undo-batch">
              {kept === 0 ? t("撤销这 {n} 部", { n: undoable }) : undoable + kept <= batch.works ? t("撤销其余 {n} 部", { n: undoable }) : t("撤销其余改动")}
            </Button>
          )}
        </div>
        {failed > 0 && undoable > 0 && (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-text" data-testid="undo-failed">
            {t("刚才有 {n} 部没能改回去：原来的电子书或文件已经不在，或者被别的作品用了。", { n: failed })}
          </p>
        )}
        {keptNote && (
          <p className="rounded-xl bg-sunken px-4 py-3 text-sm" data-testid="kept-note">
            {keptNote}
          </p>
        )}
      </div>
      <div className={cx(GRID, "hidden border-y border-line-soft bg-sunken px-5 py-2.5 text-[13px] text-muted md:grid")}>
        <span>{t("作品|单个")}</span>
        <span>{t("改了什么")}</span>
        <span>{t("原来")}</span>
        <span>{t("改成")}</span>
      </div>
      <ul className="border-t border-line-soft md:border-t-0">
        {items.flatMap((w) =>
          w.changes.map((c) => (
            <li key={c.id} data-testid="change" data-state={c.state} data-field={c.field} className={cx(GRID, "grid gap-y-1 border-b border-line-soft px-5 py-3 text-sm last:border-b-0")}>
              <span className="flex min-w-0 flex-wrap content-start items-center gap-x-2 gap-y-1 font-semibold">
                {w.currentTitle != null ? (
                  <Link href={`/works/${w.workId}`} className="min-w-0 break-words hover:text-amber-text">
                    {w.currentTitle}
                  </Link>
                ) : (
                  <span className="min-w-0 break-words">{w.title}</span>
                )}
                {c.state === "kept" && c.reason && <Badge tone="soon">{t(KEPT[c.reason][0])}</Badge>}
                {c.state === "undone" && <Badge>{t("已撤销|改动")}</Badge>}
              </span>
              <span className="text-[13px] text-muted md:text-sm md:text-ink">{t(FIELD_LABEL[c.field])}</span>
              <Labeled label={t("原来")}>
                <Value field={c.field} value={c.before} old />
              </Labeled>
              <Labeled label={t("改成")}>
                <Value field={c.field} value={c.after} />
                <Kept change={c} />
              </Labeled>
            </li>
          )),
        )}
      </ul>
      {query.hasNextPage && (
        <button type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} className="min-h-11 w-full border-t border-line-soft px-5 text-left text-sm font-medium text-amber-text" data-testid="more-works">
          {t("再看 {n} 部", { n: batch.works - items.length })}
        </button>
      )}
    </Card>
  );
}

const GRID = "gap-x-4 md:grid-cols-[minmax(0,1.1fr)_96px_minmax(0,1fr)_minmax(0,1.2fr)]";

/** 手机上没有表头，值前面写明是原来的还是改成的 */
const Labeled = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex min-w-0 gap-2">
    <span className="shrink-0 text-[13px] leading-5 text-muted md:hidden">{label}</span>
    <div className="min-w-0 flex-1">{children}</div>
  </div>
);

function Kept({ change: c }: { change: Change }) {
  if (c.state !== "kept" || !c.reason) return null;
  return (
    <div className="mt-1 text-[13px] text-muted" data-testid="kept-reason">
      {t(KEPT[c.reason][1])}
      {WITH_CURRENT.includes(c.reason) && <Value field={c.field} value={c.current} inline />}
    </div>
  );
}

type Placed = { assetId: string; scope: "work" | "episode"; isBook: boolean; fileName: string | null; episodeTitle: string | null };

function Value({ field, value, old, inline }: { field: ChangeField; value: unknown; old?: boolean; inline?: boolean }) {
  if (field === "cover" && value) {
    const { url } = value as { url: string | null };
    return url ? <CoverThumb url={url} /> : <span>{t("另一张封面")}</span>;
  }
  if (field === "documents") {
    const list = (value ?? []) as Placed[];
    return (
      <span className={cx("flex flex-col gap-1", old && "text-muted")}>
        {list.map((p) => (
          <span key={p.assetId} className="break-words">
            {p.fileName ?? "—"}{" "}
            <span className="text-[13px] text-muted">{p.isBook ? t("电子书") : p.scope === "work" ? t("整部作品的附件") : p.episodeTitle ? t("跟着「{name}」", { name: p.episodeTitle }) : t("跟着某一集")}</span>
          </span>
        ))}
        {list.length === 0 && t("无")}
      </span>
    );
  }
  const text = valueText(field, value);
  if (!text) return <span className="text-muted">{t("无")}</span>;
  if (inline) return <span className="break-words">{text}</span>;
  return <span className={cx("line-clamp-4 break-words whitespace-pre-line", old && "text-muted line-through")}>{text}</span>;
}

function valueText(field: ChangeField, value: unknown): string {
  if (value == null) return "";
  if (field === "kind") return KIND_LABEL[value as WorkKind] ? t(KIND_LABEL[value as WorkKind]) : String(value);
  if (field === "tags") return (value as string[]).join(t("、"));
  if (field === "ebook") return (value as { title: string }).title;
  if (field === "series") {
    const s = value as { name: string | null; index: number | null };
    return [s.name, s.index != null && t("第 {n} 卷", { n: s.index })].filter(Boolean).join(" · ");
  }
  return String(value);
}

function CoverThumb({ url }: { url: string }) {
  const [gone, setGone] = useState(false);
  if (gone) return <span className="text-muted">{t("图已经不在了")}</span>;
  return <img src={url} alt="" loading="lazy" onError={() => setGone(true)} className="max-h-20 max-w-16 rounded-md border border-line object-contain" />;
}
