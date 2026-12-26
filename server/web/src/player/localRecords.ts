/**
 * 存在这个浏览器里的小记录（听到哪、看到哪）：一张 IndexedDB 表，启动时整份读进内存，页面从内存读；写入先改内存再异步落盘。
 * IndexedDB 用不了（隐私模式等）时只存在内存里，刷新就没了。
 *
 * 同时开着几个标签页时，updatedAt 晚的那条算数（updatedAt 是真正听到、看到那里的时间，不是写盘的时间）：
 * 写盘在一个 readwrite 事务里先读再比，旧标签页盖不掉新的；写成功后用 BroadcastChannel 告诉其他标签页，它们的内存跟着更新。
 */
import { useSyncExternalStore } from "react";
import { supersedes } from "./progressRule";

export function localRecords<T extends { updatedAt: number }>({ dbName, store, key, channelName }: { dbName: string; store: string; key: keyof T & string; channelName: string }) {
  const cache = new Map<string, T>();
  const listeners = new Set<() => void>();
  const keyOf = (r: T) => r[key] as string;
  const notify = () => {
    snapshot = null;
    for (const fn of listeners) fn();
  };

  let dbPromise: Promise<IDBDatabase | null> | null = null;
  function db(): Promise<IDBDatabase | null> {
    dbPromise ??= new Promise((resolve) => {
      try {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(store, { keyPath: key });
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

  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(channelName);
  const remoteListeners = new Set<(r: T) => void>();

  /** 收下更新的记录；比手里的旧就不要 */
  function accept(r: T) {
    const old = cache.get(keyOf(r));
    if (!supersedes(r, old) || (old && old.updatedAt === r.updatedAt)) return;
    cache.set(keyOf(r), r);
    notify();
    for (const fn of remoteListeners) fn(r);
  }
  if (channel) channel.onmessage = (e: MessageEvent<T>) => e.data?.[key] && accept(e.data);

  /** 启动时读一次 */
  const ready: Promise<void> = (async () => {
    const d = await db();
    if (!d) return;
    await new Promise<void>((resolve) => {
      const req = d.transaction(store, "readonly").objectStore(store).getAll();
      req.onsuccess = () => {
        for (const r of req.result as T[]) if (supersedes(r, cache.get(keyOf(r)))) cache.set(keyOf(r), r);
        resolve();
      };
      req.onerror = () => resolve();
    });
    notify();
  })();

  function save(r: T) {
    if (!supersedes(r, cache.get(keyOf(r)))) return;
    cache.set(keyOf(r), r);
    notify();
    void db().then((d) => {
      if (!d) return;
      try {
        // 读、比较、写在同一个事务里：两个标签页同时写时，浏览器让两个事务排队，不会互相盖掉
        const tx = d.transaction(store, "readwrite");
        const table = tx.objectStore(store);
        let newer: T | undefined;
        const req = table.get(keyOf(r));
        req.onsuccess = () => {
          const old = req.result as T | undefined;
          if (supersedes(r, old)) table.put(r);
          else newer = old;
        };
        tx.oncomplete = () => {
          // 别的标签页已经写了更新的（通知还没到，或者这个标签页刚从休眠里醒来）：用它的
          if (newer) accept(newer);
          else channel?.postMessage(r);
        };
      } catch {}
    });
  }

  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  let snapshot: T[] | null = null;
  /** 全部，最近的在前 */
  const list = () => (snapshot ??= [...cache.values()].sort((a, b) => b.updatedAt - a.updatedAt));

  return {
    ready,
    save,
    list,
    get: (id: string) => cache.get(id),
    /** 某一条，变化时重新渲染 */
    use: (id: string | undefined) => useSyncExternalStore(subscribe, () => (id == null ? undefined : cache.get(id))),
    useList: () => useSyncExternalStore(subscribe, list),
    /** 别的标签页写了更新的（内存已经跟上） */
    onRemote: (fn: (r: T) => void) => {
      remoteListeners.add(fn);
      return () => remoteListeners.delete(fn);
    },
  };
}
