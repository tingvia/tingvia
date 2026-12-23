/**
 * 本地进度：存在这个浏览器的 IndexedDB 里，按作品一条，记当前集、资源和秒数。
 * 和 App 不互通（App 的进度走 iCloud），页脚有说明。IndexedDB 用不了（隐私模式等）时只存在内存里，刷新就没了。
 * 启动时整份读进内存，页面从内存读；写入先改内存再异步落盘。
 *
 * 同时开着几个标签页时，updatedAt 晚的那条算数（updatedAt 是真正听到那里的时间，不是写盘的时间）：
 * 写盘在一个 readwrite 事务里先读再比，旧标签页盖不掉新进度；写成功后用 BroadcastChannel 告诉其他标签页，它们的内存跟着更新。
 */
import { useSyncExternalStore } from "react";
import { supersedes, type Progress } from "./progressRule";

export type { Progress };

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

// ───────────── 其他标签页 ─────────────

const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("tingvia-web-progress");
const remoteListeners = new Set<(p: Progress) => void>();
/** 别的标签页写了更新的进度（内存已经跟上） */
export const onRemoteProgress = (fn: (p: Progress) => void) => {
  remoteListeners.add(fn);
  return () => remoteListeners.delete(fn);
};

/** 收下更新的记录；比手里的旧就不要 */
function accept(p: Progress) {
  const old = cache.get(p.workId);
  if (!supersedes(p, old) || (old && old.updatedAt === p.updatedAt)) return;
  cache.set(p.workId, p);
  notify();
  for (const fn of remoteListeners) fn(p);
}
if (channel) channel.onmessage = (e: MessageEvent<Progress>) => e.data?.workId && accept(e.data);

/** 启动时读一次 */
export const progressReady: Promise<void> = (async () => {
  const d = await db();
  if (!d) return;
  await new Promise<void>((resolve) => {
    const req = d.transaction(STORE, "readonly").objectStore(STORE).getAll();
    req.onsuccess = () => {
      for (const p of req.result as Progress[]) if (supersedes(p, cache.get(p.workId))) cache.set(p.workId, p);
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
  if (!supersedes(p, cache.get(p.workId))) return;
  cache.set(p.workId, p);
  notify();
  void db().then((d) => {
    if (!d) return;
    try {
      // 读、比较、写在同一个事务里：两个标签页同时写时，浏览器让两个事务排队，不会互相盖掉
      const tx = d.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      let newer: Progress | undefined;
      const req = store.get(p.workId);
      req.onsuccess = () => {
        const old = req.result as Progress | undefined;
        if (supersedes(p, old)) store.put(p);
        else newer = old;
      };
      tx.oncomplete = () => {
        // 别的标签页已经写了更新的（通知还没到，或者这个标签页刚从休眠里醒来）：用它的
        if (newer) accept(newer);
        else channel?.postMessage(p);
      };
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
