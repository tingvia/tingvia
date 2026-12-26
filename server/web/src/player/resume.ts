/** 点「播放 / 继续收听」：听和看谁新谁算数，换算好再开播 */
import { resumeTarget } from "../listenRead/convert";
import { bookOf, isOwn, items } from "../listenRead/structure";
import { timelineSoon } from "../listenRead/timelines";
import type { WorkDetail } from "../types";
import { getProgress, getReading, progressReady, readingReady } from "./progress";
import { pickAsset, playEpisode, setExpanded, waitBefore } from "./store";

/** 第一集能放的；有自己的录音时先放自己的 */
export const firstPlayable = (work: WorkDetail) => {
  const all = items(work).filter((e) => pickAsset(e));
  return all.find(isOwn) ?? all[0];
};

/** autoplay=false：只装好不出声（刷新页面后恢复播放条） */
export async function resumeWork(work: WorkDetail, { autoplay = true } = {}) {
  await Promise.all([progressReady, readingReady]);
  const book = bookOf(work);
  const target = await resumeTarget(work, getProgress(work.id), book ? getReading(book.id) : undefined, timelineSoon);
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
