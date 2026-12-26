import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { api, coverSrc } from "../api";
import { KIND_LABEL } from "../format";
import { t } from "../i18n";
import { keys, useAct, useLibraries, useWorks } from "../queries";
import type { WorkDetail, WorkKind } from "../types";
import { Cover } from "../ui/Cover";
import { Modal } from "../ui/feedback";
import { IconFolder, IconPlus, IconSearch } from "../ui/icons";
import { QueryError, StaleNotice } from "../ui/LoadError";
import { useSubmit } from "../ui/submit";
import { Button, cx, Empty, Field, Input, PageHeader, Progress, Select } from "../ui/kit";

export function WorksPage() {
  const worksQuery = useWorks();
  const works = worksQuery.data;
  const scanning = useLibraries().data?.find((l) => l.status === "scanning");
  const [filter, setFilter] = useState<WorkKind | "all">("all");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);

  const kinds = useMemo(() => {
    const counts = new Map<WorkKind, number>();
    for (const w of works ?? []) counts.set(w.kind, (counts.get(w.kind) ?? 0) + 1);
    return (Object.keys(KIND_LABEL) as WorkKind[]).filter((k) => counts.has(k)).map((k) => ({ kind: k, count: counts.get(k)! }));
  }, [works]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (works ?? []).filter(
      (w) =>
        (filter === "all" || w.kind === filter) &&
        (!q || [w.title, w.subtitle, w.author, w.narrator, w.seriesName, ...w.tags].some((s) => s?.toLowerCase().includes(q))),
    );
  }, [works, filter, query]);

  if (!works) return <QueryError queries={[worksQuery]} />;
  // 电子书转出来的叫章，不和录音的集加在一起
  const episodes = works.reduce((n, w) => n + (w.kind === "ebook" ? 0 : w.itemCount), 0);
  const fromLibrary = works.filter((w) => w.origin === "library").length;

  return (
    <>
      <StaleNotice query={worksQuery} />
      {scanning && (
        <Link href="/libraries" className="flex flex-wrap items-center gap-3.5 rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink">
          <span aria-hidden className="size-2 rounded-full bg-scan" />
          <span>
            {t("媒体库「{name}」正在扫描", { name: scanning.name })}
            {" · "}
            {scanning.progress?.phase === "metadata" && scanning.progress.total
              ? t("读取元数据 {done} / {total}", { done: scanning.progress.done, total: scanning.progress.total })
              : t("遍历目录")}
          </span>
          {scanning.progress?.phase === "metadata" && scanning.progress.total > 0 && (
            <Progress value={scanning.progress.done / scanning.progress.total} className="h-1 min-w-24 flex-1" label={t("扫描进度")} />
          )}
          <span className="ml-auto font-medium text-amber-text">{t("查看")}</span>
        </Link>
      )}

      <PageHeader
        ornament="works"
        title={t("作品")}
        subtitle={
          works.length
            ? [t("{n} 部", { n: works.length }), episodes > 0 && t("{n} 集", { n: episodes }), fromLibrary ? t("{n} 部来自媒体库", { n: fromLibrary }) : null]
                .filter(Boolean)
                .join(" · ")
            : undefined
        }
        actions={
          <>
            {works.length > 0 && (
              <label className="flex h-11 min-w-0 items-center gap-2 rounded-xl border border-line bg-surface px-3.5 text-muted focus-within:border-amber sm:w-64">
                <IconSearch size={16} />
                <input
                  type="search"
                  aria-label={t("搜索作品")}
                  placeholder={t("搜索书名、作者、系列")}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-faint"
                />
              </label>
            )}
            <Button variant="primary" icon={<IconPlus size={16} strokeWidth={2.2} />} onClick={() => setCreating(true)}>
              {t("新建作品")}
            </Button>
          </>
        }
      />

      {kinds.length > 1 && (
        <div role="group" aria-label={t("按类型筛选")} className="flex flex-wrap gap-2">
          {[{ kind: "all" as const, count: works.length }, ...kinds].map(({ kind, count }) => (
            <button
              key={kind}
              type="button"
              aria-pressed={filter === kind}
              onClick={() => setFilter(kind)}
              className={cx(
                "h-9 rounded-full border px-3.5 text-sm transition",
                filter === kind ? "border-amber bg-amber-soft font-semibold text-amber-text" : "border-line-strong text-ink-2 hover:bg-surface",
              )}
            >
              {kind === "all" ? t("全部") : t(KIND_LABEL[kind])} <span className="text-xs opacity-60">{count}</span>
            </button>
          ))}
        </div>
      )}

      {works.length === 0 ? (
        <Empty art="empty-works">{t("还没有作品。点「新建作品」上传，或者在「媒体库」里添加 NAS 上已有的文件夹。")}</Empty>
      ) : shown.length === 0 ? (
        <Empty>{t("没有符合条件的作品。")}</Empty>
      ) : (
        <ul className="stagger grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-x-7 gap-y-9 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))]">
          {shown.map((w) => (
            <li key={w.id} data-cover-id={w.id}>
              <Link href={`/works/${w.id}`} data-testid="work-tile" className="group flex flex-col gap-3 text-center text-ink">
                <Cover work={w} src={coverSrc(w)} shape="book" className="book-lift" />
                <div className="flex flex-col gap-0.5">
                  <span className="ink-title line-clamp-2 font-serif text-[16px] leading-snug tracking-[0.06em]">{w.title}</span>
                  {w.author && <span className="truncate text-[13px] text-muted">{w.author}</span>}
                  <span className="inline-flex items-center justify-center gap-1 text-xs text-faint">
                    {w.origin === "library" && (
                      <span data-testid="library-badge" title={t("媒体库|单个")} className="inline-flex">
                        <IconFolder size={12} />
                        <span className="sr-only">{t("媒体库|单个")}</span>
                      </span>
                    )}
                    <span data-testid="work-meta">{[t(KIND_LABEL[w.kind]), w.itemCount > 0 && t(w.kind === "ebook" ? "{n} 章" : "{n} 集", { n: w.itemCount })].filter(Boolean).join(" · ")}</span>
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <NewWorkDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}

function NewWorkDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const act = useAct();
  const [, navigate] = useLocation();
  const [busy, submit] = useSubmit();
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={t("新建作品")} description={t("建好之后在作品页上传文件，每个文件可以是一集。")}>
      <form
        className="flex flex-col gap-4"
        data-testid="new-work-form"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const w = await submit(() =>
            act(() => api<WorkDetail>("/works", { method: "POST", body: { title: String(f.get("title")), author: String(f.get("author")).trim() || null, kind: f.get("kind") } }), {
              invalidate: [keys.works],
            }),
          );
          if (w) {
            onOpenChange(false);
            navigate(`/works/${w.id}`);
          }
        }}
      >
        <Field label={t("标题")}>
          <Input name="title" required autoFocus />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t("作者")}>
            <Input name="author" />
          </Field>
          <Field label={t("类型")}>
            <Select name="kind" defaultValue="audiobook">
              {Object.entries(KIND_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {t(v)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="flex justify-end gap-2.5">
          <Button onClick={() => onOpenChange(false)}>{t("取消")}</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {t("创建")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
