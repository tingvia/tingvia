import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { fileResponse } from "../src/lib/range";

// 资源、封面的缓存校验（ETag / If-None-Match / If-Range）和封面上传的并发

let dir: string;
let path: string;
const BODY = "0123456789".repeat(10);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tingvia-cache-"));
  path = join(dir, "a.bin");
  writeFileSync(path, BODY);
  utimesSync(path, 1_700_000_000.123, 1_700_000_000.123);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const get = (headers: Record<string, string> = {}, method = "GET") => fileResponse(new Request("http://x/", { headers, method }), path, { mime: "audio/mpeg" });

describe("fileResponse 的缓存校验", () => {
  test("每次都要重新校验，带强 ETag；同一秒内改了内容 ETag 也会变", async () => {
    const res = await get();
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    const etag = res.headers.get("etag")!;
    expect(etag).toMatch(/^"[^"]+"$/);
    utimesSync(path, 1_700_000_000.456, 1_700_000_000.456);
    const later = await get();
    expect(later.headers.get("last-modified")).toBe(res.headers.get("last-modified")!);
    expect(later.headers.get("etag")).not.toBe(etag);
    utimesSync(path, 1_700_000_000.123, 1_700_000_000.123);
  });

  test("If-None-Match：对上回 304（列表、弱标记、* 都认），对不上回全文；带 Range 时也先看它", async () => {
    const etag = (await get()).headers.get("etag")!;
    for (const v of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
      const res = await get({ "if-none-match": v });
      expect(res.status).toBe(304);
      expect(res.headers.get("etag")).toBe(etag);
      expect(await res.text()).toBe("");
    }
    expect((await get({ "if-none-match": '"other"' })).status).toBe(200);
    expect((await get({ "if-none-match": etag, range: "bytes=0-9" })).status).toBe(304);
    expect((await get({ "if-none-match": etag }, "HEAD")).status).toBe(304);
  });

  test("If-Modified-Since：没改过回 304；有 If-None-Match 时不看它", async () => {
    const date = (await get()).headers.get("last-modified")!;
    expect((await get({ "if-modified-since": date })).status).toBe(304);
    expect((await get({ "if-modified-since": new Date(1_600_000_000_000).toUTCString() })).status).toBe(200);
    expect((await get({ "if-modified-since": "nonsense" })).status).toBe(200);
    expect((await get({ "if-modified-since": date, "if-none-match": '"other"' })).status).toBe(200);
  });

  test("If-Range：对上才给分段，否则回整个文件；弱 ETag 一律不算对上", async () => {
    const full = await get();
    const etag = full.headers.get("etag")!;
    const date = full.headers.get("last-modified")!;
    const range = "bytes=10-19";
    for (const v of [etag, date]) {
      const res = await get({ range, "if-range": v });
      expect(res.status).toBe(206);
      expect(await res.text()).toBe("0123456789");
    }
    for (const v of ['"other"', `W/${etag}`, new Date(1_600_000_000_000).toUTCString(), new Date(1_800_000_000_000).toUTCString(), "nonsense"]) {
      const res = await get({ range, "if-range": v });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-range")).toBeNull();
      expect(await res.text()).toBe(BODY);
    }
    // 对不上时连越界的区间也不管，回整个文件
    expect((await get({ range: "bytes=9999-", "if-range": '"other"' })).status).toBe(200);
  });
});

describe("封面并发上传", () => {
  let ctx: AppContext;
  let app: ReturnType<typeof createApp>;
  let cookie: string;
  let data: string;
  const admin = (p: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("cookie", cookie);
    headers.set("x-tingvia-admin", "1");
    return app.request(`http://tingvia.test/admin/api${p}`, { ...init, headers });
  };
  beforeAll(async () => {
    data = mkdtempSync(join(tmpdir(), "tingvia-cover-"));
    ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: data, TINGVIA_ADMIN_PASSWORD: "test-password-123" }), () => {});
    app = createApp(ctx);
    const res = await app.request("http://tingvia.test/admin/api/login", { method: "POST", body: JSON.stringify({ password: "test-password-123" }) });
    cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  });
  afterAll(() => rmSync(data, { recursive: true, force: true }));

  /** 慢慢发的请求体：几次上传同时在写 */
  const slow = (byte: number, size: number) =>
    new ReadableStream<Uint8Array>({
      async start(c) {
        for (let i = 0; i < 8; i++) {
          c.enqueue(new Uint8Array(size / 8).fill(byte));
          await Bun.sleep(3);
        }
        c.close();
      },
    });

  test("同时换几次封面：都成功，留下的是其中完整的一张，没有临时文件和多余的旧封面", async () => {
    const work: any = await (await admin("/works", { method: "POST", body: JSON.stringify({ title: "并发", kind: "audiobook" }) })).json();
    for (let round = 0; round < 4; round++) {
      const types = ["image/jpeg", "image/jpeg", "image/png", "image/webp", "image/jpeg"];
      const results = await Promise.all(types.map((type, i) => admin(`/works/${work.id}/cover`, { method: "PUT", body: slow(i + 1, 8000 * (i + 1)), headers: { "content-type": type } })));
      expect(results.map((r) => r.status)).toEqual(types.map(() => 200));
      const cover = await admin(`/works/${work.id}/cover`);
      expect(cover.status).toBe(200);
      const bytes = new Uint8Array(await cover.arrayBuffer());
      const n = bytes[0]!;
      expect(bytes.length).toBe(8000 * n);
      expect(bytes.every((b) => b === n)).toBe(true);
      expect(cover.headers.get("content-type")).toBe(types[n - 1]!);
      expect(readdirSync(join(ctx.config.mediaDir, work.id))).toHaveLength(1);
    }
  });

  test("上传到一半作品被删掉：不留下文件", async () => {
    const work: any = await (await admin("/works", { method: "POST", body: JSON.stringify({ title: "删掉", kind: "audiobook" }) })).json();
    const put = admin(`/works/${work.id}/cover`, { method: "PUT", body: slow(1, 8000), headers: { "content-type": "image/png" } });
    await Bun.sleep(8);
    expect((await admin(`/works/${work.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await put).status).toBeGreaterThanOrEqual(400);
    expect(statSync(ctx.config.mediaDir).isDirectory()).toBe(true);
    const left = readdirSync(ctx.config.mediaDir, { recursive: true, encoding: "utf8" }).filter((f) => f.startsWith(work.id) && /cover/.test(f));
    expect(left).toEqual([]);
  });
});
