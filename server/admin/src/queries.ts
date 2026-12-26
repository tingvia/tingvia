// 数据：每个列表一个查询，改动之后用 useAct 统一处理提示和刷新
import { useInfiniteQuery, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback } from "react";
import { api } from "./api";
import { langTag } from "./i18n";
import type { Agent, AgentConnect, ChangeBatch, ChangeBatchDetail, ComputerConnect, Device, Featured, Follow, FollowWork, Invite, Library, Notice, PairCandidate, ServerInfo, Settings, TtsBuiltin, TtsComputer, TtsJob, TtsSources, WorkDetail, WorkSummary } from "./types";
import { useToast } from "./ui/feedback";

export const keys = {
  settings: ["settings"],
  info: ["info"],
  works: ["works"],
  hidden: ["works", "hidden"],
  work: (id: string) => ["work", id],
  /** 在作品详情下面：换了电子书、取消配对时跟着刷新 */
  follow: (id: string) => ["work", id, "follow"],
  /** 所有作品详情（invalidate 用前缀匹配） */
  workDetails: ["work"],
  libraries: ["libraries"],
  featured: ["featured"],
  notices: ["notices"],
  invites: ["invites"],
  devices: ["devices"],
  ttsSources: ["tts", "sources"],
  ttsJobs: ["tts", "jobs"],
  ttsComputers: ["tts", "computers"],
  agents: ["agents"],
  batches: ["batches"],
  batch: (id: string) => ["batches", id],
} as const;

type Items<T> = { items: T[] };

export const useSettings = () => useQuery({ queryKey: keys.settings, queryFn: () => api<Settings>("/settings") });
/** 版本号：客户端接口，不用鉴权 */
export const useServerInfo = () =>
  useQuery({ queryKey: keys.info, queryFn: () => fetch("/api/v1/server/info", { headers: { "Accept-Language": langTag() } }).then((r) => (r.ok ? (r.json() as Promise<ServerInfo>) : Promise.reject(new Error(String(r.status))))), staleTime: Infinity });
export const useWorks = () => useQuery({ queryKey: keys.works, queryFn: () => api<Items<WorkSummary>>("/works").then((r) => r.items) });
export const useHiddenWorks = () => useQuery({ queryKey: keys.hidden, queryFn: () => api<Items<WorkSummary>>("/works?hidden=1").then((r) => r.items) });
/** 正在转有声书时每 5 秒刷新一次：转好一章多一章 */
export const useWork = (id: string) =>
  useQuery({
    queryKey: keys.work(id),
    queryFn: () => api<WorkDetail>(`/works/${id}`),
    refetchInterval: (q) => {
      const c = q.state.data?.conversion;
      return c && (["queued", "running"].includes(c.status) || (c.status === "offline" && c.sourceKind)) ? 5000 : false;
    },
  });
/** 「文字跟着录音走」：正在做时每 2 秒刷新一次 */
export const useFollow = (id: string) =>
  useQuery({
    queryKey: keys.follow(id),
    queryFn: () => api<Follow>(`/works/${id}/follow`),
    refetchInterval: (q) => (["queued", "downloading", "running"].includes(q.state.data?.status ?? "") ? 2000 : false),
  });
/** 能配给这部有声书的电子书。每次打开都重新拉；键不放在 work 下面：配好以后就不能再拉了 */
export const usePairCandidates = (id: string) => useQuery({ staleTime: 0, queryKey: ["ebook-candidates", id], queryFn: () => api<Items<PairCandidate>>(`/works/${id}/ebook-candidates`).then((r) => r.items) });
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
/** 合成来源，顺带服务端有没有 ffmpeg。添加过电脑的每 10 秒看一次在不在线 */
export const useTtsSources = () =>
  useQuery({ queryKey: keys.ttsSources, queryFn: () => api<TtsSources>("/tts/sources"), refetchInterval: (q) => (q.state.data?.computers.length ? 10_000 : false) });
/** 帮忙转的电脑和连接命令的模板。waiting：刚生成了命令，每 3 秒看一次它连上没有 */
export const useComputers = (waiting = false) =>
  useQuery({ queryKey: keys.ttsComputers, queryFn: () => api<Items<TtsComputer> & { connect: ComputerConnect[] }>("/tts/computers"), refetchInterval: waiting ? 3000 : false });
/** 有声版：有排队或进行中的时每 2 秒刷新一次；在等电脑的会自己接着转，慢一点看 */
export const useTtsJobs = () =>
  useQuery({
    queryKey: keys.ttsJobs,
    queryFn: () => api<Items<TtsJob> & { builtin: TtsBuiltin; ffmpeg: boolean; follow: FollowWork[] }>("/tts/jobs"),
    refetchInterval: (q) => {
      const items = q.state.data?.items ?? [];
      return q.state.data?.follow.length || items.some((j) => j.status === "running" || j.status === "queued") ? 2000 : items.some((j) => j.offline) ? 5000 : false;
    },
  });
/** 已接入的 Agent 和接入命令的模板。waiting：刚生成了命令，每 3 秒看一次它连上没有 */
export const useAgents = (waiting = false) => useQuery({ queryKey: keys.agents, queryFn: () => api<Items<Agent> & { connect: AgentConnect[] }>("/agents"), refetchInterval: waiting ? 3000 : false });
type Page = { nextCursor: string | null };
const paging = { initialPageParam: "", getNextPageParam: (last: Page) => last.nextCursor };
const after = (cursor: string) => (cursor ? `?cursor=${cursor}` : "");
export const useBatches = () => useInfiniteQuery({ queryKey: keys.batches, queryFn: ({ pageParam }) => api<Items<ChangeBatch> & Page>(`/agents/batches${after(pageParam)}`), ...paging });
export const useBatch = (id: string) => useInfiniteQuery({ queryKey: keys.batch(id), queryFn: ({ pageParam }) => api<ChangeBatchDetail>(`/agents/batches/${id}${after(pageParam)}`), ...paging });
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
