// 数据：每个列表一个查询，改动之后用 useAct 统一处理提示和刷新
import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback } from "react";
import { api } from "./api";
import { langTag } from "./i18n";
import type { Device, Featured, Invite, Library, Notice, ServerInfo, Settings, WorkDetail, WorkSummary } from "./types";
import { useToast } from "./ui/feedback";

export const keys = {
  settings: ["settings"],
  info: ["info"],
  works: ["works"],
  hidden: ["works", "hidden"],
  work: (id: string) => ["work", id],
  /** 所有作品详情（invalidate 用前缀匹配） */
  workDetails: ["work"],
  libraries: ["libraries"],
  featured: ["featured"],
  notices: ["notices"],
  invites: ["invites"],
  devices: ["devices"],
} as const;

type Items<T> = { items: T[] };

export const useSettings = () => useQuery({ queryKey: keys.settings, queryFn: () => api<Settings>("/settings") });
/** 版本号：客户端接口，不用鉴权 */
export const useServerInfo = () =>
  useQuery({ queryKey: keys.info, queryFn: () => fetch("/api/v1/server/info", { headers: { "Accept-Language": langTag() } }).then((r) => (r.ok ? (r.json() as Promise<ServerInfo>) : Promise.reject(new Error(String(r.status))))), staleTime: Infinity });
export const useWorks = () => useQuery({ queryKey: keys.works, queryFn: () => api<Items<WorkSummary>>("/works").then((r) => r.items) });
export const useHiddenWorks = () => useQuery({ queryKey: keys.hidden, queryFn: () => api<Items<WorkSummary>>("/works?hidden=1").then((r) => r.items) });
export const useWork = (id: string) => useQuery({ queryKey: keys.work(id), queryFn: () => api<WorkDetail>(`/works/${id}`) });
/** 有媒体库在扫描时每秒刷新一次 */
export const useLibraries = () =>
  useQuery({
    queryKey: keys.libraries,
    queryFn: () => api<Items<Library>>("/libraries").then((r) => r.items),
    refetchInterval: (q) => (q.state.data?.some((l) => l.status === "scanning") ? 1000 : false),
  });
export const useFeatured = () => useQuery({ queryKey: keys.featured, queryFn: () => api<Items<Featured>>("/featured").then((r) => r.items) });
export const useNotices = () => useQuery({ queryKey: keys.notices, queryFn: () => api<Items<Notice>>("/notices").then((r) => r.items) });
export const useInvites = () => useQuery({ queryKey: keys.invites, queryFn: () => api<Items<Invite>>("/invites").then((r) => r.items) });
export const useDevices = () => useQuery({ queryKey: keys.devices, queryFn: () => api<Items<Device>>("/devices").then((r) => r.items) });

/**
 * 执行一个改动：出错弹提示（返回 undefined），成功可选提示，再刷新相关查询。
 *   const act = useAct();
 *   await act(() => api(...), { ok: "已保存", invalidate: [keys.works] })
 */
export function useAct() {
  const qc = useQueryClient();
  const toast = useToast();
  return useCallback(
    async <T,>(fn: () => Promise<T>, opts: { ok?: string; invalidate?: QueryKey[] } = {}): Promise<T | undefined> => {
      try {
        const result = await fn();
        if (opts.ok) toast(opts.ok);
        await Promise.all((opts.invalidate ?? []).map((queryKey) => qc.invalidateQueries({ queryKey })));
        return result;
      } catch (err) {
        toast.error(err);
        return undefined;
      }
    },
    [qc, toast],
  );
}
