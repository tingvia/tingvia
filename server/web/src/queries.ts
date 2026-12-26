// 数据：客户端接口的查询。作品列表一次拉全（分页接口按 500 条一页循环），列表页、详情页的系列、首页的最近更新都从这里取
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { HomeFeed, Me, ServerInfo, WorkDetail, WorkSummary } from "./types";

export const keys = {
  info: ["info"],
  me: ["me"],
  works: ["works"],
  work: (id: string) => ["work", id],
  home: ["home"],
  search: (q: string) => ["search", q],
} as const;

/** 不用鉴权：服务器名、访问模式 */
export const useServerInfo = () => useQuery({ queryKey: keys.info, queryFn: () => api<ServerInfo>("/server/info"), staleTime: 60_000 });

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: () => api<Me>("/auth/me"), staleTime: Infinity });

async function allWorks(): Promise<WorkSummary[]> {
  const items: WorkSummary[] = [];
  let cursor: string | null = null;
  do {
    const page: { items: WorkSummary[]; nextCursor: string | null } = await api(`/works?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export const useWorks = () => useQuery({ queryKey: keys.works, queryFn: allWorks, staleTime: 60_000 });
export const workQuery = (id: string) => ({ queryKey: keys.work(id), queryFn: () => api<WorkDetail>(`/works/${encodeURIComponent(id)}`) });
/** 电子书正在转成有声书时每 30 秒刷新一次，转好一章就出现一章 */
const CONVERTING_MS = 30_000;
export const useWork = (id: string | undefined) =>
  useQuery({ ...workQuery(id ?? ""), enabled: id != null, refetchInterval: (q) => (q.state.data?.conversion ? CONVERTING_MS : false) });
/** 鼠标移到作品卡片上（或手指按下）时先把详情拉下来，点进去就是现成的 */
export function usePrefetchWork() {
  const qc = useQueryClient();
  return (id: string) => void qc.prefetchQuery({ ...workQuery(id), staleTime: 30_000 });
}
export const useHome = () => useQuery({ queryKey: keys.home, queryFn: () => api<HomeFeed>("/home"), staleTime: 60_000 });
export const useSearch = (q: string) =>
  useQuery({
    queryKey: keys.search(q),
    queryFn: () => api<{ items: WorkSummary[] }>(`/search?q=${encodeURIComponent(q)}&limit=200`).then((r) => r.items),
    enabled: q.length > 0,
    placeholderData: (prev) => prev,
  });
