// 作品卡片：精装书封 + 书名 + 作者，点进作品详情
import { Link } from "wouter";
import { Cover } from "../../../admin/src/ui/Cover";
import { byline } from "../format";
import { usePrefetchWork } from "../queries";
import type { WorkSummary } from "../types";

export function WorkCard({ work, note }: { work: WorkSummary; note?: string }) {
  const prefetch = usePrefetchWork();
  return (
    <Link
      href={`/works/${work.id}`}
      data-cover-id={work.id}
      onPointerEnter={() => prefetch(work.id)}
      onPointerDown={() => prefetch(work.id)}
      className="group flex min-w-0 flex-col gap-3"
    >
      <Cover work={work} src={work.coverUrl} shape="book" className="book-lift" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="line-clamp-2 font-serif text-[16px] leading-snug text-ink">{work.title}</span>
        <span className="truncate text-[13px] text-muted">{note ?? (byline(work) || " ")}</span>
      </div>
    </Link>
  );
}

/** 书架式网格：手机两列，越宽列越多 */
export const shelfGrid = "stagger grid grid-cols-2 gap-x-5 gap-y-8 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:gap-x-7";
