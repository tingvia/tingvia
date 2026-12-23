import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { supersedes, type Progress } from "../web/src/player/progressRule";

// 网页收听里不用开浏览器就能测的两块：进度谁算数、Service Worker 的超时回退。完整流程在 scripts/web-ui.sh

const at = (updatedAt: number, position = 0): Progress => ({ workId: "w", episodeId: "e", assetId: "a", position, duration: 100, updatedAt });

describe("进度：几个标签页谁算数", () => {
  const now = 1_800_000_000_000;
  test("听到的时间晚的算数，位置靠前靠后不管", () => {
    expect(supersedes(at(now), undefined, now)).toBe(true);
    expect(supersedes(at(now, 5), at(now - 1, 90), now)).toBe(true);
    expect(supersedes(at(now - 1, 90), at(now, 5), now)).toBe(false);
  });
  test("系统时间调回来过：未来的记录不会一直挡着", () => {
    expect(supersedes(at(now), at(now + 3600_000), now)).toBe(true);
    expect(supersedes(at(now), at(now + 1000), now)).toBe(false);
  });
});

describe("Service Worker：导航超时先用缓存的外壳", () => {
  const ORIGIN = "https://tingvia.test";
  type Handler = (e: any) => void;

  /** 在假环境里跑 public/sw.js；超时缩短到 30ms */
  function load(fetchImpl: (path: string) => Promise<Response>, cached: Record<string, string>) {
    const handlers: Record<string, Handler> = {};
    const store = new Map(Object.entries(cached));
    const cache = {
      match: async (k: string) => (store.has(k) ? new Response(store.get(k)) : undefined),
      put: async (k: string, r: Response) => void store.set(k, await r.text()),
      addAll: async () => {},
    };
    const src = readFileSync(join(import.meta.dir, "../web/public/sw.js"), "utf8").replace("TIMEOUT_MS = 3500", "TIMEOUT_MS = 30");
    const self = { location: { origin: ORIGIN }, addEventListener: (t: string, h: Handler) => (handlers[t] = h), skipWaiting: () => {}, clients: { claim: () => {} } };
    new Function("self", "caches", "fetch", src)(self, { open: async () => cache, keys: async () => [], delete: async () => true }, (r: { url: string }) => fetchImpl(new URL(r.url).pathname));
    const request = async (path: string, mode = "navigate") => {
      let answer: Promise<Response> | undefined;
      const pending: Promise<unknown>[] = [];
      handlers.fetch!({ request: { method: "GET", url: ORIGIN + path, mode }, respondWith: (p: Promise<Response>) => (answer = p), waitUntil: (p: Promise<unknown>) => pending.push(p) });
      return answer && { text: await (await answer).text(), pending };
    };
    return { request, store };
  }
  const never = () => new Promise<Response>(() => {});

  test("网络正常：用网络的，并更新缓存", async () => {
    const sw = load(async () => new Response("新"), { "/": "旧" });
    const r = (await sw.request("/works/1"))!;
    expect(r.text).toBe("新");
    await Promise.all(r.pending);
    expect(sw.store.get("/")).toBe("新");
  });

  test("一直没回音：到点用缓存，接着的脚本不用再等一遍", async () => {
    const sw = load(never, { "/": "旧页面", "/index.js": "旧脚本" });
    expect((await sw.request("/"))!.text).toBe("旧页面");
    const t = performance.now();
    expect((await sw.request("/index.js", "no-cors"))!.text).toBe("旧脚本");
    expect(performance.now() - t).toBeLessThan(20);
  });

  test("慢但最后回来了：先给缓存，缓存随后更新；没有缓存就等网络", async () => {
    const slow = async () => (await Bun.sleep(80), new Response("新"));
    const sw = load(slow, { "/": "旧" });
    const r = (await sw.request("/"))!;
    expect(r.text).toBe("旧");
    await Promise.all(r.pending);
    expect(sw.store.get("/")).toBe("新");
    expect((await load(slow, {}).request("/"))!.text).toBe("新");
  });

  test("断网马上用缓存；/api、/admin 不插手", async () => {
    const sw = load(async () => Promise.reject(new TypeError("offline")), { "/": "旧" });
    expect((await sw.request("/"))!.text).toBe("旧");
    expect(await sw.request("/api/v1/assets/x/stream", "no-cors")).toBeUndefined();
    expect(await sw.request("/admin/")).toBeUndefined();
  });
});
