export function basename(p: string) {
  return p.slice(p.lastIndexOf("/") + 1);
}

export function groupBy<T>(items: Iterable<T>, key: (item: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = m.get(k);
    if (list) list.push(item);
    else m.set(k, [item]);
  }
  return m;
}

export function memo<K, V>(fn: (key: K) => V): (key: K) => V {
  const cache = new Map<K, V>();
  return (key) => {
    if (!cache.has(key)) cache.set(key, fn(key));
    return cache.get(key)!;
  };
}

/** 同步计算、写全新的作品时，每忙这么久就让出一次事件循环，播放和接口请求不用等整次扫描 */
export const SLICE_MS = 20;

export const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 逐个做同步的活，每 SLICE_MS 让出一次事件循环 */
export async function sliced<T>(items: T[], fn: (item: T) => void) {
  let started = performance.now();
  for (const item of items) {
    fn(item);
    if (performance.now() - started < SLICE_MS) continue;
    await yieldToEventLoop();
    started = performance.now();
  }
}

/** 同时跑 limit 个。有一个出错就不再派新的，等手上的都收尾了再抛：不然调用方以为结束了，后台还在写库、报进度 */
export async function runLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  const failures: unknown[] = [];
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length && failures.length === 0) {
        try {
          await fn(items[i++]!);
        } catch (error) {
          failures.push(error);
        }
      }
    }),
  );
  if (failures.length > 0) throw failures[0];
}
