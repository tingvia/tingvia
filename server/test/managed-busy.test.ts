// 托管时「在不在忙」：有人在听、有任务在跑（Windows 小程序据此不让电脑睡眠）
import { expect, test } from "bun:test";
import { createConnection } from "node:net";
import { openDatabase } from "../src/db";
import { assets, episodes, works } from "../src/db/schema";
import { holdFor, holdMs, isBusy, MAX_HOLD_MS, MediaTraffic, MIN_HOLD_MS } from "../src/lib/managed-busy";

const MINUTE = 60_000;

test("有任务在跑，或者还没到放开的时候，都算忙", () => {
  const now = 1_000_000_000;
  expect(isBusy({ now, holdUntil: -Infinity, jobRunning: false })).toBe(false);
  expect(isBusy({ now, holdUntil: -Infinity, jobRunning: true })).toBe(true);
  expect(isBusy({ now, holdUntil: now + 1, jobRunning: false })).toBe(true);
  expect(isBusy({ now, holdUntil: now, jobRunning: false })).toBe(false);
});

test("传完后按时长保持：最少 10 分钟，最多 1 小时，不知道的按 1 小时", () => {
  expect(holdMs(40 * 60)).toBe(40 * MINUTE);
  expect(holdMs(90)).toBe(10 * MINUTE);
  expect(holdMs(9 * 3600)).toBe(60 * MINUTE);
  expect(holdMs(null)).toBe(60 * MINUTE);
  expect(holdMs(undefined)).toBe(60 * MINUTE);
  expect(holdMs(0)).toBe(60 * MINUTE);
});

test("播放器开着一个请求慢慢收：一直算在传；断开之后不算；网页、长轮询不算", async () => {
  let now = 0;
  const traffic = new MediaTraffic(() => now);
  const big = new Blob([new Uint8Array(40_000_000)]);
  const server = Bun.serve({
    port: 0,
    fetch: (req) =>
      traffic.track(req, async () => {
        const path = new URL(req.url).pathname;
        if (path === "/wait") await Bun.sleep(5_000);
        return path === "/song" ? new Response(big, { headers: { "content-type": "audio/mpeg" } }) : new Response("{}", { headers: { "content-type": "application/json" } });
      }, () => MIN_HOLD_MS),
  });
  const get = (path: string) => {
    const c = createConnection(server.port!, "127.0.0.1");
    c.write(`GET ${path} HTTP/1.1\r\nHost: x\r\n\r\n`);
    return c;
  };
  const until = async (f: () => boolean) => {
    for (let i = 0; i < 100 && !f(); i++) await Bun.sleep(20);
    expect(f()).toBe(true);
  };
  const last = () => traffic.holdUntil(server.pendingRequests) - MIN_HOLD_MS;
  try {
    await (await fetch(new URL("/page", server.url))).text();
    expect(last()).toBe(-Infinity);

    const waiting = get("/wait");
    const song = get("/song");
    song.once("data", () => song.pause());
    await until(() => last() === 0);
    now = 3_600_000;
    expect(last()).toBe(3_600_000);

    song.destroy();
    await until(() => ((now += 1000), last() < now));
    const stopped = last();
    now += 60_000;
    expect(last()).toBe(stopped);
    waiting.destroy();
  } finally {
    await server.stop(true);
  }
});

test("一章 40 分钟、2 分钟就缓冲完，中间没有请求：一直忙到下一章接上；都停了再放开", async () => {
  let now = 0;
  const traffic = new MediaTraffic(() => now);
  const chapters: Record<string, number> = { "/1": 40 * 60, "/2": 3 * 60 };
  const server = Bun.serve({
    port: 0,
    fetch: (req) =>
      traffic.track(
        req,
        () => new Response(new Blob([new Uint8Array(40_000_000)]), { headers: { "content-type": "audio/mpeg" } }),
        () => holdMs(chapters[new URL(req.url).pathname]),
      ),
  });
  const busy = () => isBusy({ now, holdUntil: traffic.holdUntil(server.pendingRequests), jobRunning: false });
  /** 每 5 秒看一次，和 index.ts 一样 */
  const always = (until: number) => {
    for (; now < until; now += 5_000) if (!busy()) return now;
    return true;
  };
  const sent = async () => {
    for (let i = 0; i < 100 && server.pendingRequests; i++) await Bun.sleep(20);
    expect(server.pendingRequests).toBe(0);
  };
  try {
    expect(busy()).toBe(false);
    // 第一章：收了 2 分钟
    const c = createConnection(server.port!, "127.0.0.1");
    c.write("GET /1 HTTP/1.1\r\nHost: x\r\n\r\n");
    await new Promise<void>((resolve) => c.once("data", () => (c.pause(), resolve())));
    expect(always(2 * MINUTE)).toBe(true);
    expect(busy()).toBe(true);
    c.resume();
    await sent();
    c.destroy();
    // 接着听到第 40 分钟，没有任何请求
    expect(always(40 * MINUTE)).toBe(true);
    expect(busy()).toBe(true);

    // 第二章只有 3 分钟：保持 10 分钟，然后放开。第一章的 40 分钟（到第 42 分钟）不影响
    await (await fetch(new URL("/2", server.url))).arrayBuffer();
    await sent();
    expect(always(50 * MINUTE)).toBe(true);
    expect(busy()).toBe(false);
  } finally {
    await server.stop(true);
  }
});

test("短的一份传完，不会把另一台设备正在听的长章提前放开", async () => {
  const traffic = new MediaTraffic(() => 0);
  const media = () => new Response("x", { headers: { "content-type": "audio/mpeg" } });
  await traffic.track(new Request("http://x/long"), media, () => 40 * MINUTE);
  expect(traffic.holdUntil(0)).toBe(40 * MINUTE);
  await traffic.track(new Request("http://x/short"), media, () => 10 * MINUTE);
  expect(traffic.holdUntil(0)).toBe(40 * MINUTE);
});

test("按地址查时长；网页上的「下载」只保持 10 分钟", () => {
  const db = openDatabase(":memory:");
  const at = { createdAt: 0, updatedAt: 0 };
  db.insert(works).values({ id: "w", title: "w", ...at } as typeof works.$inferInsert).run();
  db.insert(episodes).values({ id: "e", workId: "w", index: 0, title: "e", ...at } as typeof episodes.$inferInsert).run();
  const add = (id: string, duration: number | null) =>
    db.insert(assets).values({ id, episodeId: "e", role: "primary", mediaType: "audio", mimeType: "audio/mpeg", fileName: id, filePath: id, fileSize: 1, duration, ...at } as typeof assets.$inferInsert).run();
  add("known", 40 * 60);
  add("unknown", null);
  expect(holdFor(db, "http://x/api/v1/assets/known/stream?token=t")).toBe(40 * MINUTE);
  expect(holdFor(db, "http://x/admin/api/assets/known/stream")).toBe(40 * MINUTE);
  expect(holdFor(db, "http://x/api/v1/assets/unknown/stream")).toBe(MAX_HOLD_MS);
  expect(holdFor(db, "http://x/somewhere/else.mp3")).toBe(MAX_HOLD_MS);
  expect(holdFor(db, "http://x/api/v1/assets/known/download")).toBe(MIN_HOLD_MS);
});
