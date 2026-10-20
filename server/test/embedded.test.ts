import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_FILES, MIGRATIONS } from "../src/embedded.js";
import { loadConfig } from "../src/config";
import { createContext } from "../src/context";
import { createApp } from "../src/app";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

// 单文件二进制只带 src/embedded.js 里列出的文件：新增后台文件或迁移时忘了加，这里会失败

test("后台目录里的文件都嵌入了", () => {
  expect(Object.keys(ADMIN_FILES).sort()).toEqual(readdirSync(join(import.meta.dir, "../admin")).sort());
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
    expect(await page.text()).toContain("<script src=\"app.js\">");
    expect((await app.request("http://t/admin/app.js")).headers.get("content-type")).toStartWith("text/javascript");
    expect((await app.request("http://t/admin/nope.js")).status).toBe(404);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
