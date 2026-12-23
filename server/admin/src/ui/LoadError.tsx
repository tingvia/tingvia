// 数据没拉下来（连不上服务器、服务端出错）：说明原因、给重试。401 由 api.ts 统一回登录页，不会走到这里
import { t } from "../i18n";
import { IconAlert } from "./icons";
import { Button } from "./kit";

type Query = { data: unknown; error: Error | null; isFetching: boolean; refetch: () => unknown };

/** 一次都没拉到：整块换成原因和重试（以前是一片空白） */
export function LoadError({ error, onRetry, retrying }: { error: Error; onRetry: () => void; retrying?: boolean }) {
  return (
    <div role="alert" data-testid="load-error" className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-line-strong px-6 py-10 text-center text-sm text-muted">
      <p className="max-w-md">{error.message}</p>
      <Button onClick={onRetry} disabled={retrying}>
        {t("重试")}
      </Button>
    </div>
  );
}

/** 几个查询里有还没数据又出错的：显示原因，重试时一起重拉；都没出错（还在拉）就什么都不显示 */
export function QueryError({ queries }: { queries: Query[] }) {
  const failed = queries.filter((q) => q.data === undefined && q.error);
  if (!failed.length) return null;
  return <LoadError error={failed[0]!.error!} onRetry={() => failed.forEach((q) => void q.refetch())} retrying={failed.some((q) => q.isFetching)} />;
}

/** 手里有上次的数据、后台刷新失败：内容照常显示（正在填的表单不能没了），上面加一条提示 */
export function StaleNotice({ query: q }: { query: Query }) {
  if (q.data === undefined || !q.error) return null;
  return (
    <div role="status" data-testid="stale-notice" className="flex flex-wrap items-center gap-3 rounded-xl bg-danger-soft px-4 py-3 text-[13px] text-danger-text">
      <IconAlert size={16} className="shrink-0" />
      <span className="min-w-0 flex-1">{t("刷新失败，下面是上次的内容：{error}", { error: q.error.message })}</span>
      <Button size="sm" onClick={() => void q.refetch()} disabled={q.isFetching}>
        {t("重试")}
      </Button>
    </div>
  );
}
