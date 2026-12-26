import { useQueryClient } from "@tanstack/react-query";
import { keys } from "../queries";
import type { WorkDetail } from "../types";

/** 把服务端返回的作品放进缓存，作品列表也跟着刷新 */
export function useSetWork() {
  const qc = useQueryClient();
  return (w: WorkDetail | null | undefined) => {
    if (!w) return;
    qc.setQueryData(keys.work(w.id), w);
    qc.invalidateQueries({ queryKey: keys.works });
  };
}
