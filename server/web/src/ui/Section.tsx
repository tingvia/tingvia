import type { ReactNode } from "react";

/** 页面里的一节：宋体小标题、右边可以放一个链接 */
export function Section({ title, action, children }: { title: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-5">
      <div className="flex items-end justify-between gap-4 border-b border-line pb-2.5">
        <h2 className="ink-title font-serif text-[24px] leading-none tracking-[0.08em]">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** 加载中：几本淡色书封的占位 */
export function ShelfSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div aria-hidden className="grid grid-cols-2 gap-x-5 gap-y-8 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:gap-x-7">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex flex-col gap-3">
          <div className="skeleton aspect-[2/3] rounded-[2px_5px_5px_2px]" />
          <div className="skeleton h-4 w-3/4 rounded" />
        </div>
      ))}
    </div>
  );
}
