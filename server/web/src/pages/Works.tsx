// 作品列表：按类型筛选、按书名 / 最近更新排序；输入关键词走 /search（标题、副标题、作者、演播）
import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch as useUrlSearch } from "wouter";
import { IconSearch } from "../../../admin/src/ui/icons";
import { cx, Empty, inputClass, Segmented } from "../../../admin/src/ui/kit";
import { KIND_LABEL } from "../format";
import { getLang, t } from "../i18n";
import { useSearch, useWorks } from "../queries";
import type { WorkKind, WorkSummary } from "../types";
import { LoadError } from "../ui/LoadError";
import { ShelfSkeleton } from "../ui/Section";
import { shelfGrid, WorkCard } from "../ui/WorkCard";

type Sort = "recent" | "title";

export function WorksPage() {
  const [, navigate] = useLocation();
  const params = new URLSearchParams(useUrlSearch());
  const kind = (params.get("kind") as WorkKind | null) ?? "all";
  const sort: Sort = params.get("sort") === "title" ? "title" : "recent";
  const urlQ = params.get("q") ?? "";
  const [q, setQ] = useState(urlQ);
  const [debounced, setDebounced] = useState(urlQ.trim());
  const input = useRef<HTMLInputElement>(null);

  // 顶栏的搜索按钮跳过来时聚焦搜索框
  const focus = params.get("focus") === "search";
  useEffect(() => {
    if (focus) input.current?.focus();
  }, [focus]);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    next.delete("focus");
    if (value) next.set(key, value);
    else next.delete(key);
    const s = next.toString();
    navigate(s ? `/works?${s}` : "/works", { replace: true });
  };

  useEffect(() => {
    const id = setTimeout(() => {
      setDebounced(q.trim());
      if (q.trim() !== urlQ) setParam("q", q.trim() || null);
    }, 250);
    return () => clearTimeout(id);
  }, [q]);

  const works = useWorks();
  const search = useSearch(debounced);
  const searching = debounced.length > 0;
  const current = searching ? search : works;
  const source: WorkSummary[] | undefined = current.data;
  const kinds = [...new Set((works.data ?? []).map((w) => w.kind))];
  const collator = new Intl.Collator(getLang() === "zh" ? "zh-Hans-CN" : "en", { numeric: true });
  const list = (source ?? [])
    .filter((w) => kind === "all" || w.kind === kind)
    .sort((a, b) => (sort === "title" || searching ? collator.compare(a.title, b.title) : b.updatedAt.localeCompare(a.updatedAt)));

  return (
    <div className="flex flex-col gap-7">
      <header className="flex flex-col gap-5 border-b border-line pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex items-baseline gap-4">
          <h1 className="ink-title font-serif text-[42px] leading-none tracking-[0.06em]">{t("作品")}</h1>
          {works.data && <span className="text-sm text-muted">{t("共 {n} 部", { n: works.data.length })}</span>}
        </div>
        <label className="relative w-full lg:w-[360px]">
          <span className="sr-only">{t("搜索")}</span>
          <IconSearch className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-faint" />
          <input
            ref={input}
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("搜索书名、作者、演播")}
            className={cx(inputClass, "h-11 pl-10")}
          />
        </label>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3">
        {kinds.length > 1 ? (
          <Segmented
            label={t("类型")}
            value={kind}
            onChange={(v) => setParam("kind", v === "all" ? null : v)}
            options={[{ value: "all" as const, label: t("全部") }, ...kinds.map((k) => ({ value: k, label: t(KIND_LABEL[k]) }))]}
          />
        ) : (
          <span />
        )}
        {!searching && (
          <Segmented
            label={t("排序")}
            style="track"
            value={sort}
            onChange={(v) => setParam("sort", v === "recent" ? null : v)}
            options={[
              { value: "recent", label: t("最近更新") },
              { value: "title", label: t("书名") },
            ]}
          />
        )}
      </div>

      {!source && current.error ? (
        // 拉取失败：别让骨架一直转，说明原因、给重试（已有数据时后台刷新失败就继续显示旧的）
        <LoadError error={current.error} onRetry={() => void current.refetch()} retrying={current.isFetching} />
      ) : !source ? (
        <ShelfSkeleton count={12} />
      ) : list.length === 0 ? (
        <Empty art="empty-works">{searching ? t("没有找到「{q}」相关的作品", { q: debounced }) : t("这里还没有作品")}</Empty>
      ) : (
        <div className={shelfGrid}>
          {list.map((w) => (
            <WorkCard key={w.id} work={w} />
          ))}
        </div>
      )}
    </div>
  );
}
