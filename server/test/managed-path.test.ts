import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { createApp } from "../src/app";
import { setSetting } from "../src/db";
import { assets, episodes, works } from "../src/db/schema";
import { newId } from "../src/lib/crypto";

// 上传的资源和封面存相对数据目录 media 的路径：数据目录整个挪了位置（换盘、换挂载点、迁移 NAS）也还能播放、显示封面；
// 老版本存的绝对路径启动时按上传时的目录结构改成相对的

const BASE = "http://tingvia.test";
const PASSWORD = "test-password-123";
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "tingvia-managed-"));
  dirs.push(d);
  return d;
};

async function boot(dataDir: string) {
  const ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: dataDir, TINGVIA_ADMIN_PASSWORD: PASSWORD }), () => {});
  setSetting(ctx.db, "accessMode", "public");
  const app = createApp(ctx);
  const login = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const admin = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("cookie", cookie);
    headers.set("x-tingvia-admin", "1");
    if (typeof init.body === "string") headers.set("content-type", "application/json");
    return app.request(`${BASE}/admin/api${path}`, { ...init, headers });
  };
  const client = (path: string) => app.request(`${BASE}/api/v1${path}`);
  return { ctx, app, admin, client };
}

const close = (ctx: AppContext) => (ctx.db as unknown as { $client: { close(): void } }).$client.close();
const AUDIO = new Uint8Array(2048).fill(7);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe("上传文件的路径", () => {
  test("存相对路径；数据目录挪走后照样能播放、显示封面、删除", async () => {
    const parent = tmp();
    const first = join(parent, "a");
    let s = await boot(first);
    const w: any = await (await s.admin("/works", { method: "POST", body: JSON.stringify({ title: "挪家" }) })).json();
    const ep: any = await (await s.admin(`/works/${w.id}/episodes`, { method: "POST", body: JSON.stringify({ title: "第一集" }) })).json();
    const episodeId = ep.episodes.at(-1).id;
    const up: any = await (await s.admin(`/episodes/${episodeId}/assets?fileName=ch1.mp3`, { method: "PUT", body: AUDIO })).json();
    const assetId = up.episodes.at(-1).assets[0].id;
    expect((await s.admin(`/works/${w.id}/cover`, { method: "PUT", body: PNG, headers: { "content-type": "image/png" } })).status).toBe(200);

    const row = s.ctx.db.select().from(assets).where(eq(assets.id, assetId)).get()!;
    expect(row.filePath).toBe(`${w.id}/${episodeId}/${assetId}.mp3`);
    expect(s.ctx.db.select().from(works).where(eq(works.id, w.id)).get()!.coverPath).toBe(`${w.id}/cover.png`);
    close(s.ctx);

    // 整个数据目录换个地方
    const moved = join(parent, "b");
    renameSync(first, moved);
    s = await boot(moved);
    const stream = await s.client(`/assets/${assetId}/stream`);
    expect(stream.status).toBe(200);
    expect(new Uint8Array(await stream.arrayBuffer())).toEqual(AUDIO);
    expect((await s.client(`/works/${w.id}/cover`)).status).toBe(200);
    expect((await s.admin(`/works/${w.id}/cover`)).status).toBe(200);

    // 换封面：旧的（相对路径）被删掉，新的照样存相对路径
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
    expect((await s.admin(`/works/${w.id}/cover`, { method: "PUT", body: jpg, headers: { "content-type": "image/jpeg" } })).status).toBe(200);
    expect(existsSync(join(moved, "media", w.id, "cover.png"))).toBe(false);
    expect(s.ctx.db.select().from(works).where(eq(works.id, w.id)).get()!.coverPath).toBe(`${w.id}/cover.jpg`);

    // 删除资源时删的是新位置的文件
    const file = join(moved, "media", w.id, episodeId, `${assetId}.mp3`);
    expect(existsSync(file)).toBe(true);
    expect((await s.admin(`/assets/${assetId}`, { method: "DELETE" })).status).toBe(204);
    expect(existsSync(file)).toBe(false);
    close(s.ctx);
  });

  test("老版本存的绝对路径：启动时改成相对的，数据目录换过位置也能找到", async () => {
    const dataDir = tmp();
    let s = await boot(dataDir);
    const db = s.ctx.db;
    const now = Date.now();
    const old = "/volume1/@appdata/tingvia-old/data/media";
    const workId = newId();
    const episodeId = newId();
    const assetId = newId();
    db.insert(works).values({ id: workId, title: "老数据", kind: "audiobook", coverPath: `${old}/${workId}/cover.jpg`, coverMime: "image/jpeg", createdAt: now, updatedAt: now }).run();
    db.insert(episodes).values({ id: episodeId, workId, index: 1, title: "一", createdAt: now, updatedAt: now }).run();
    const row = { episodeId, role: "primary" as const, mediaType: "audio" as const, mimeType: "audio/mpeg", fileName: "a.mp3", fileSize: AUDIO.length, createdAt: now, updatedAt: now };
    db.insert(assets).values({ ...row, id: assetId, filePath: `${old}/${workId}/${episodeId}/${assetId}.mp3` }).run();
    // 在 Windows 上存的绝对路径（数据目录从 Windows 挪到了 Linux / Docker）：在 POSIX 上也要认得出
    const winId = newId();
    db.insert(assets).values({ ...row, id: winId, role: "attachment", filePath: `C:\\Tingvia\\data\\media\\${workId}\\${episodeId}\\${winId}.mp3` }).run();
    // 文件名不是资源 id 的：不是上传时放进来的，不动
    const otherId = newId();
    db.insert(assets).values({ ...row, id: otherId, role: "attachment", filePath: "/srv/elsewhere/a.mp3" }).run();
    // 文件在新数据目录的 media 下
    mkdirSync(join(dataDir, "media", workId, episodeId), { recursive: true });
    writeFileSync(join(dataDir, "media", workId, episodeId, `${assetId}.mp3`), AUDIO);
    writeFileSync(join(dataDir, "media", workId, "cover.jpg"), new Uint8Array([0xff, 0xd8, 0xff]));
    expect((await s.client(`/assets/${assetId}/stream`)).status).toBe(404);
    close(s.ctx);

    const logs: string[] = [];
    const ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: dataDir, TINGVIA_ADMIN_PASSWORD: PASSWORD }), (m) => logs.push(m));
    expect(ctx.db.select().from(assets).where(eq(assets.id, assetId)).get()!.filePath).toBe(`${workId}/${episodeId}/${assetId}.mp3`);
    expect(ctx.db.select().from(assets).where(eq(assets.id, otherId)).get()!.filePath).toBe("/srv/elsewhere/a.mp3");
    expect(ctx.db.select().from(assets).where(eq(assets.id, winId)).get()!.filePath).toBe(`${workId}/${episodeId}/${winId}.mp3`);
    expect(ctx.db.select().from(works).where(eq(works.id, workId)).get()!.coverPath).toBe(`${workId}/cover.jpg`);
    expect(logs.some((l) => l.includes("Changed 3 uploaded file path"))).toBe(true);
    close(ctx);

    s = await boot(dataDir);
    expect((await s.client(`/assets/${assetId}/stream`)).status).toBe(200);
    expect((await s.client(`/works/${workId}/cover`)).status).toBe(200);
    close(s.ctx);
  });
});
