import { coverSrc } from "../api";
// 选一部作品：输入书名或作者搜索，点一下选中
import { useMemo, useState } from "react";
import { t } from "../i18n";
import { Cover } from "./Cover";
import { IconClose, IconSearch } from "./icons";
import { cx, IconButton, inputClass } from "./kit";

/** 选的时候要用到的几样 */
type PickableWork = { id: string; title: string; author: string | null; coverUrl: string | null; updatedAt?: string };

export function WorkPicker({
  works,
  value,
  onChange,
  label,
  optional,
}: {
  works: PickableWork[];
  value: string | null;
  onChange: (id: string | null) => void;
  label: string;
  optional?: boolean;
}) {
  const [query, setQuery] = useState("");
  const selected = works.find((w) => w.id === value);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return works.filter((w) => !q || w.title.toLowerCase().includes(q) || w.author?.toLowerCase().includes(q)).slice(0, 6);
  }, [works, query]);

  return (
    <div className="flex flex-col gap-1.5 text-[13px] text-muted">
      <span>{label}</span>
      {selected ? (
        <div className="flex items-center gap-3 rounded-xl border border-line bg-sunken p-2 pr-1" data-testid="picked-work">
          <Cover work={selected} src={coverSrc(selected)} size="sm" className="w-10 rounded-lg" />
          <span className="flex min-w-0 flex-1 flex-col leading-snug">
            <span className="truncate text-sm font-medium text-ink">{selected.title}</span>
            {selected.author && <span className="truncate text-xs">{selected.author}</span>}
          </span>
          <IconButton label={optional ? t("不链接作品") : t("换一部")} onClick={() => onChange(null)}>
            <IconClose size={16} />
          </IconButton>
        </div>
      ) : (
        <div className="flex flex-col overflow-hidden rounded-xl border border-line bg-sunken focus-within:border-amber">
          <label className="flex items-center gap-2 px-3 text-muted">
            <IconSearch size={16} />
            <input
              type="search"
              aria-label={t("{label}：搜索", { label })}
              placeholder={t("输入书名或作者")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className={cx(inputClass, "h-[42px] border-0 bg-transparent px-0 focus:bg-transparent focus:ring-0")}
              data-testid="work-search"
            />
          </label>
          <ul className="max-h-60 overflow-y-auto border-t border-line-soft p-1">
            {matches.map((w) => (
              <li key={w.id}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(w.id);
                    setQuery("");
                  }}
                  className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-surface"
                  data-testid="work-option"
                >
                  <Cover work={w} src={coverSrc(w)} size="sm" className="w-8 rounded-md" />
                  <span className="min-w-0 truncate text-sm text-ink">{w.title}</span>
                  {w.author && <span className="truncate text-xs text-muted">{w.author}</span>}
                </button>
              </li>
            ))}
            {matches.length === 0 && <li className="px-3 py-2 text-sm text-muted">{t("没有找到")}</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
