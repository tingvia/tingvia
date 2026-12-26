/** 逐句时间的下载和缓存（内存里）。按接口给的完整地址分：自己的录音重新对上以后音频没变，变的是地址里的 ?v= */
import { notifyUnauthorized } from "../api";
import type { Asset } from "../types";
import type { BookLocation } from "./location";
import { NEAR_SECONDS } from "./structure";
import { locationOf, nearestAt, parseTimeline, type Timeline } from "./timeline";

const KEEP = 8;
/** 最多等这么久：打开阅读器、开播前用，连不上时别让人干等。没等到的在后台继续取 */
const PATIENCE_MS = 3000;

type Entry = { promise: Promise<Timeline | null>; value?: Timeline | null };
const cache = new Map<string, Entry>();
/** 同一份逐句时间；变了就要重新取 */
export const timelineKey = (a: Asset) => `${a.id}:${a.fileSize}:${a.timelineUrl ?? ""}`;

/** 一章的逐句时间；没有、读不懂返回 null。连不上抛错（不缓存，下次再试） */
export function loadTimeline(audio: Asset): Promise<Timeline | null> {
  if (!audio.timelineUrl) return Promise.resolve(null);
  const key = timelineKey(audio);
  let entry = cache.get(key);
  // 挪到最后：用得最近的留着
  cache.delete(key);
  if (!entry) {
    const fresh: Entry = { promise: fetchTimeline(audio.timelineUrl) };
    fresh.promise.then(
      (t) => (fresh.value = t),
      () => cache.get(key) === fresh && cache.delete(key),
    );
    entry = fresh;
  }
  cache.set(key, entry);
  if (cache.size > KEEP) cache.delete(cache.keys().next().value!);
  return entry.promise;
}

async function fetchTimeline(url: string): Promise<Timeline | null> {
  const res = await fetch(url, { credentials: "same-origin" });
  if (res.status === 401) notifyUnauthorized();
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`timeline ${res.status}`);
  return parseTimeline(await res.json().catch(() => null));
}

/** 取不到、等太久都当没有 */
export const timelineSoon = (audio: Asset): Promise<Timeline | null> =>
  Promise.race([loadTimeline(audio).catch(() => null), new Promise<null>((resolve) => setTimeout(resolve, PATIENCE_MS, null))]);

/** 已经在手里的 */
export const cachedTimeline = (audio: Asset | null): Timeline | null => (audio && cache.get(timelineKey(audio))?.value) ?? null;

const at = (t: Timeline, n: number | null) => (n == null ? undefined : locationOf(t[n]!));

/** 这段音频的这一秒是书里哪句；逐句时间不在手里就不知道 */
export function sentenceNow(audio: Asset, time: number): BookLocation | undefined {
  const t = cachedTimeline(audio);
  return t ? at(t, nearestAt(t, time, NEAR_SECONDS)) : undefined;
}
