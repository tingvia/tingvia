/**
 * 本地进度：存在这个浏览器的 IndexedDB 里，按作品一条，记当前集、资源和秒数。
 * 和 App 不互通（App 的进度走 iCloud），页脚有说明。IndexedDB 用不了（隐私模式等）时只存在内存里，刷新就没了。
 * 启动时整份读进内存，页面从内存读；写入先改内存再异步落盘。
 */
import { useSyncExternalStore } from "react";

export type Progress = {
  workId: string;
  episodeId: string;
  assetId: string;
  /** 秒 */
  position: number;
  /** 秒，不知道时为 0 */
  duration: number;
  updatedAt: number;
  /** 最后一集听完了 */
  finished?: boolean;
};

const DB_NAME = "tingvia-web";
const STORE = "progress";

const cache = new Map<string, Progress>();
const listeners = new Set<() => void>();
let version = 0;
const notify = () => {
  version++;
  for (const fn of listeners) fn();
};

let dbPromise: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "workId" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

/** 启动时读一次 */
export const progressReady: Promise<void> = (async () => {
  const d = await db();
  if (!d) return;
  await new Promise<void>((resolve) => {
    const req = d.transaction(STORE, "readonly").objectStore(STORE).getAll();
    req.onsuccess = () => {
      for (const p of req.result as Progress[]) if (!cache.has(p.workId)) cache.set(p.workId, p);
      resolve();
    };
    req.onerror = () => resolve();
  });
  notify();
})();

export const getProgress = (workId: string) => cache.get(workId);
/** 全部进度，最近听的在前 */
export const listProgress = () => [...cache.values()].sort((a, b) => b.updatedAt - a.updatedAt);

export function saveProgress(p: Progress) {
  cache.set(p.workId, p);
  notify();
  void db().then((d) => {
    try {
      d?.transaction(STORE, "readwrite").objectStore(STORE).put(p);
    } catch {}
  });
}

export function removeProgress(workId: string) {
  cache.delete(workId);
  notify();
  void db().then((d) => {
    try {
      d?.transaction(STORE, "readwrite").objectStore(STORE).delete(workId);
    } catch {}
  });
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** 某部作品的进度，变化时重新渲染 */
export const useProgress = (workId: string) => useSyncExternalStore(subscribe, () => cache.get(workId));

let listVersion = -1;
let listSnapshot: Progress[] = [];
/** 全部进度，最近听的在前（继续收听） */
export const useProgressList = () =>
  useSyncExternalStore(subscribe, () => {
    if (listVersion !== version) {
      listVersion = version;
      listSnapshot = listProgress();
    }
    return listSnapshot;
  });
