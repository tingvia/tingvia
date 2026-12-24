import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { assets, episodes, works } from "../src/db/schema";

// 老版本上传的 docx、txt、字幕存成 other：启动时按扩展名改过来

const dir = mkdtempSync(join(tmpdir(), "tingvia-backfill-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const boot = () => createContext(loadConfig({ TINGVIA_DATA_DIR: dir, TINGVIA_ADMIN_PASSWORD: "test-password-123" }), () => {});
const close = (ctx: AppContext) => (ctx.db as unknown as { $client: { close(): void } }).$client.close();
const OLD = 1_700_000_000_000;

test("启动时回填类型：只动认识的新类型，角色不变，作品跟着更新，再启动不再改", async () => {
  let ctx = await boot();
  const times = { createdAt: OLD, updatedAt: OLD };
  const add = (work: string, files: [name: string, mediaType: "audio" | "other", role?: "primary" | "attachment", deleted?: boolean][]) => {
    ctx.db.insert(works).values({ id: work, title: work, kind: "course", ...times }).run();
    ctx.db.insert(episodes).values({ id: `${work}-e`, workId: work, index: 1, title: "1", ...times }).run();
    for (const [fileName, mediaType, role = "attachment", deleted] of files) {
      const mimeType = mediaType === "audio" ? "audio/mpeg" : "application/octet-stream";
      const values = { id: `${work}-${fileName}`, episodeId: `${work}-e`, role, mediaType, mimeType, fileName, filePath: fileName, fileSize: 1 };
      ctx.db.insert(assets).values({ ...values, ...times, deletedAt: deleted ? OLD : null }).run();
    }
  };
  add("a", [["1.mp3", "audio", "primary"], ["1.zh.SRT", "other"], ["讲义.docx", "other"], ["1.txt", "other"], ["x.zip", "other"], ["old.srt", "other", "attachment", true]]);
  add("b", [["1.mp3", "audio", "primary"], ["x.zip", "other"]]);
  close(ctx);

  const before = Date.now();
  ctx = await boot();
  const asset = (id: string) => ctx.db.select().from(assets).where(eq(assets.id, id)).get()!;
  const updated = (id: string) => ctx.db.select().from(works).where(eq(works.id, id)).get()!.updatedAt;
  expect(asset("a-1.zh.SRT")).toMatchObject({ mediaType: "subtitle", mimeType: "application/x-subrip", role: "attachment" });
  expect(asset("a-讲义.docx")).toMatchObject({ mediaType: "docx", role: "attachment" });
  expect(asset("a-1.txt")).toMatchObject({ mediaType: "text", mimeType: "text/plain", role: "attachment" });
  expect(asset("a-x.zip")).toMatchObject({ mediaType: "other", updatedAt: OLD });
  expect(asset("a-old.srt").mediaType).toBe("other");
  expect(asset("a-1.mp3")).toMatchObject({ mediaType: "audio", updatedAt: OLD });
  const first = updated("a");
  expect(first).toBeGreaterThanOrEqual(before);
  expect(updated("b")).toBe(OLD);
  close(ctx);

  await Bun.sleep(5);
  ctx = await boot();
  expect(updated("a")).toBe(first);
  close(ctx);
});
