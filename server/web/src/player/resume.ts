/** 点「播放 / 继续收听」：听和看谁新谁算数，换算好再开播 */
import { resumeTarget } from "../listenRead/convert";
import { bookOf, isOwn, items } from "../listenRead/structure";
import { timelineSoon } from "../listenRead/timelines";
import type { WorkDetail } from "../types";
import { getProgress, getReading, progressReady, readingReady } from "./progress";
import { getPlayer, pickAsset, playEpisode, setExpanded, waitBefore } from "./store";

/** 第一集能放的；有自己的录音时先放自己的 */
export const firstPlayable = (work: WorkDetail) => {
  const all = items(work).filter((e) => pickAsset(e));
  return all.find(isOwn) ?? all[0];
};

let latest = 0;
const loaded = () => [getPlayer().work?.id, getPlayer().episode?.id].join();
/** 开播前要等网络。等的时候用户又点了别的：返回的函数给 false，先点的作废。去拉数据之前就要取 */
export function resumeTicket(): () => boolean {
  const mine = ++latest;
  const before = loaded();
  return () => mine === latest && before === loaded();
}

/** autoplay=false：只装好不出声（刷新页面后恢复播放条） */
export async function resumeWork(work: WorkDetail, { autoplay = true, wanted = resumeTicket() } = {}) {
  await Promise.all([progressReady, readingReady]);
  const book = bookOf(work);
  const target = await resumeTarget(work, getProgress(work.id), book ? getReading(book.id) : undefined, timelineSoon);
  if (!wanted()) return;
  const first = firstPlayable(work);
  if (target?.kind === "episode") playEpisode(work, target.episodeId, { assetId: target.assetId, at: target.at, autoplay });
  else if (!first) return;
  else if (!target) playEpisode(work, first.id, { at: 0, autoplay });
  else {
    // 停在没转好的一章：不出声，打开播放页说明
    waitBefore(work, target.after ?? first.id, target);
    if (autoplay) void setExpanded(true);
  }
}
