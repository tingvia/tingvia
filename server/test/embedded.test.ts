import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_FILES, MIGRATIONS } from "../src/embedded.js";
import { loadConfig } from "../src/config";
import { createContext } from "../src/context";
import { createApp } from "../src/app";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

// 单文件二进制只带 src/embedded.js 里列出的文件：后台打包多出文件或新增迁移时忘了加，这里会失败
// （后台由 test/preload.ts 在测试前打包到 admin/dist）

test("后台打包产物都嵌入了", () => {
  expect(Object.keys(ADMIN_FILES).sort()).toEqual(readdirSync(join(import.meta.dir, "../admin/dist")).sort());
});

test("drizzle 迁移都嵌入了，journal 和文件一致", async () => {
  const dir = join(import.meta.dir, "../drizzle");
  const tags = readdirSync(dir).filter((f) => f.endsWith(".sql")).map((f) => f.slice(0, -4)).sort();
  expect(Object.keys(MIGRATIONS.sql).sort()).toEqual(tags);
  expect(MIGRATIONS.journal).toEqual(await Bun.file(join(dir, "meta/_journal.json")).json());
  for (const tag of tags) expect(MIGRATIONS.sql[tag]).toBe(await Bun.file(join(dir, `${tag}.sql`)).text());
});

test("管理后台页面由嵌入的文件提供", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tingvia-embed-"));
  try {
    const app = createApp(await createContext(loadConfig({ TINGVIA_DATA_DIR: dir, TINGVIA_ADMIN_PASSWORD: "x" }), () => {}));
    const page = await app.request("http://t/admin/");
    expect(page.headers.get("content-type")).toStartWith("text/html");
    expect(await page.text()).toContain('src="/admin/index.js"');
    expect((await app.request("http://t/admin/index.js")).headers.get("content-type")).toStartWith("text/javascript");
    expect((await app.request("http://t/admin/index.css")).headers.get("content-type")).toStartWith("text/css");
    expect((await app.request("http://t/admin/nope.js")).status).toBe(404);

    // 素材（字体、图片）带内容 hash：正确的类型、长缓存、不再 gzip
    const font = Object.keys(ADMIN_FILES).find((n) => /^tingvia-song-[a-z0-9]{8}\.woff2$/.test(n))!;
    expect(font).toBeTruthy();
    const fontRes = await app.request(`http://t/admin/${font}`, { headers: { "accept-encoding": "gzip" } });
    expect(fontRes.headers.get("content-type")).toBe("font/woff2");
    expect(fontRes.headers.get("cache-control")).toContain("immutable");
    expect(fontRes.headers.get("content-encoding")).toBeNull();
    expect(await (await app.request("http://t/admin/index.css")).text()).toContain(`/admin/${font}`);

    // 支持 gzip 就压缩；带上次的 ETag 再要，内容没变回 304
    const zipped = await app.request("http://t/admin/index.js", { headers: { "accept-encoding": "gzip, br" } });
    expect(zipped.headers.get("content-encoding")).toBe("gzip");
    const plain = await Bun.file(ADMIN_FILES["index.js"]!).text();
    expect(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await zipped.arrayBuffer())))).toBe(plain);
    const etag = zipped.headers.get("etag")!;
    expect((await app.request("http://t/admin/index.js", { headers: { "if-none-match": etag } })).status).toBe(304);
    expect(await (await app.request("http://t/admin/index.js")).text()).toBe(plain);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
