import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { createApp } from "../src/app";

const PASSWORD = "test-password-123";
let dir: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let cookie = "";
let audioBytes: Uint8Array;

const BASE = "http://tingvia.test";

const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

function admin(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-tingvia-admin", "1");
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  return app.request(`${BASE}/admin/api${path}`, { ...init, headers });
}

function client(path: string, token?: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  return app.request(`${BASE}/api/v1${path}`, { ...init, headers });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "tingvia-test-"));
  ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: dir, TINGVIA_ADMIN_PASSWORD: PASSWORD }), () => {});
  app = createApp(ctx);

  // 用 ffmpeg 生成一段带两个章节的 3 秒音频；没有 ffmpeg 时退化为随机字节
  const src = join(dir, "fixture.m4a");
  const meta = join(dir, "chapters.txt");
  await Bun.write(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1500\ntitle=开头\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1500\nEND=3000\ntitle=结尾\n");
  const ff = Bun.spawnSync(["ffmpeg", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-i", meta, "-map_metadata", "1", "-c:a", "aac", src], { stderr: "ignore" });
  audioBytes = ff.exitCode === 0 ? new Uint8Array(await Bun.file(src).arrayBuffer()) : crypto.getRandomValues(new Uint8Array(4096));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("管理员登录", () => {
  test("错误密码被拒绝", async () => {
    const res = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: "nope" }) });
    expect(res.status).toBe(401);
  });

  test("未登录访问管理接口返回 401", async () => {
    expect((await app.request(`${BASE}/admin/api/works`)).status).toBe(401);
  });

  test("登录成功并拿到会话 Cookie", async () => {
    const res = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
    expect(res.status).toBe(200);
    cookie = res.headers.get("set-cookie")!.split(";")[0]!;
    expect((await admin("/session")).status).toBe(200);
  });

  test("修改密码时当前密码错误返回 403，会话仍有效", async () => {
    const res = await admin("/password", { method: "POST", body: JSON.stringify({ current: "nope", next: "whatever-123" }) });
    expect(res.status).toBe(403);
    expect((await admin("/session")).status).toBe(200);
  });

  test("写操作缺少 CSRF 头被拒绝", async () => {
    const res = await app.request(`${BASE}/admin/api/works`, { method: "POST", headers: { cookie }, body: JSON.stringify({ title: "x" }) });
    expect(res.status).toBe(403);
  });
});

describe("完整流程：建作品 → 上传多资源 → 邀请 → 设备加入 → 拉取与播放", () => {
  let workId = "";
  let episodeId = "";
  let token = "";
  let audioAssetId = "";
  let inviteId = "";
  let inviteCode = "";

  test("创建作品和集", async () => {
    let res = await admin("/works", { method: "POST", body: JSON.stringify({ title: "三体", author: "刘慈欣", kind: "audiobook" }) });
    expect(res.status).toBe(201);
    workId = (await json(res)).id;

    res = await admin(`/works/${workId}/episodes`, { method: "POST", body: JSON.stringify({ title: "第一章 科学边界" }) });
    const detail = await json(res);
    episodeId = detail.episodes[0].id;
    expect(detail.episodes[0].index).toBe(1);
  });

  test("一集上传视频、音频、PDF，角色自动推断", async () => {
    await admin(`/episodes/${episodeId}/assets?fileName=ep1.mp4`, { method: "PUT", body: audioBytes });
    let res = await admin(`/episodes/${episodeId}/assets?fileName=ep1.m4a`, { method: "PUT", body: audioBytes });
    res = await admin(`/episodes/${episodeId}/assets?fileName=${encodeURIComponent("讲义.pdf")}`, { method: "PUT", body: new TextEncoder().encode("%PDF-1.4") });
    expect(res.status).toBe(201);
    const ep = (await json(res)).episodes[0];
    const byName = Object.fromEntries(ep.assets.map((a: any) => [a.fileName, a]));

    expect(byName["ep1.mp4"]).toMatchObject({ role: "primary", mediaType: "video", timelineGroup: "main" });
    expect(byName["ep1.m4a"]).toMatchObject({ role: "variant", mediaType: "audio", timelineGroup: "main" });
    expect(byName["讲义.pdf"]).toMatchObject({ role: "attachment", mediaType: "pdf", timelineGroup: null });
    audioAssetId = byName["ep1.m4a"].id;
  });

  test("ffprobe 读出时长和内嵌章节", async () => {
    if (!Bun.which("ffprobe") || !Bun.which("ffmpeg")) return;
    const detail = await json(admin(`/works/${workId}`));
    const audio = detail.episodes[0].assets.find((a: any) => a.id === audioAssetId);
    expect(audio.duration).toBeGreaterThan(2.9);
    expect(audio.chapters.map((c: any) => c.title)).toEqual(["开头", "结尾"]);
  });

  test("无令牌时 invite 模式拒绝访问", async () => {
    const info = await json(client("/server/info"));
    expect(info).toMatchObject({ serverId: ctx.serverId, accessMode: "invite" });
    expect((await client("/works")).status).toBe(401);
  });

  test("生成可复用邀请（限 2 次）并能出二维码", async () => {
    const res = await admin("/invites", { method: "POST", body: JSON.stringify({ label: "家人", maxUses: 2 }) });
    const inv = await json(res);
    inviteId = inv.id;
    inviteCode = inv.code;
    expect(inv.joinUrl).toStartWith(`tingvia://join?url=${encodeURIComponent(BASE)}&sid=${ctx.serverId}&code=`);
    // 二维码和复制的链接是服务端自己的网页：没装 App 也打得开，参数和 tingvia:// 链接一样
    expect(inv.inviteUrl).toBe(`${BASE}/invite#url=${encodeURIComponent(BASE)}&sid=${ctx.serverId}&code=${inv.code}`);
    const qr = await admin(`/invites/${inviteId}/qr.svg`);
    expect(qr.headers.get("content-type")).toBe("image/svg+xml");
    expect(await qr.text()).toContain("<svg");
  });

  test("设备用邀请码加入（大小写和分隔符宽容），用满后失效", async () => {
    const sloppy = inviteCode.toLowerCase().replaceAll("-", " ");
    let res = await client("/auth/join", undefined, { method: "POST", body: JSON.stringify({ code: sloppy, deviceName: "iPhone" }) });
    expect(res.status).toBe(200);
    token = (await json(res)).token;

    res = await client("/auth/join", undefined, { method: "POST", body: JSON.stringify({ code: inviteCode, deviceName: "iPad" }) });
    expect(res.status).toBe(200);
    res = await client("/auth/join", undefined, { method: "POST", body: JSON.stringify({ code: inviteCode, deviceName: "Mac" }) });
    expect(res.status).toBe(403);
  });

  test("列表、详情、搜索", async () => {
    const list = await json(client("/works", token));
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ title: "三体", episodeCount: 1, deleted: false });

    const detail = await json(client(`/works/${workId}`, token));
    expect(detail.episodes[0].assets).toHaveLength(3);

    const search = await json(client(`/search?q=${encodeURIComponent("刘慈")}`, token));
    expect(search.items[0].id).toBe(workId);
    const none = await json(client(`/search?q=${encodeURIComponent("%")}`, token));
    expect(none.items).toHaveLength(0);
  });

  test("Range 请求返回 206 和正确的字节", async () => {
    const res = await client(`/assets/${audioAssetId}/stream`, token, { headers: { range: "bytes=10-19" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 10-19/${audioBytes.length}`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(audioBytes.slice(10, 20));

    const suffix = await client(`/assets/${audioAssetId}/stream`, token, { headers: { range: "bytes=-5" } });
    expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(audioBytes.slice(-5));

    const bad = await client(`/assets/${audioAssetId}/stream`, token, { headers: { range: `bytes=${audioBytes.length}-` } });
    expect(bad.status).toBe(416);
  });

  test("资源接口支持 access_token 查询参数（AVPlayer 用）", async () => {
    const res = await app.request(`${BASE}/api/v1/assets/${audioAssetId}/stream?access_token=${token}`);
    expect(res.status).toBe(200);
    expect(Number(res.headers.get("content-length"))).toBe(audioBytes.length);
  });

  test("增量同步：since 之后的修改和删除都会下发", async () => {
    const first = await json(client("/works", token));
    await Bun.sleep(5);
    const res = await admin("/works", { method: "POST", body: JSON.stringify({ title: "临时作品" }) });
    const tempId = (await json(res)).id;
    await admin(`/works/${tempId}`, { method: "DELETE" });

    const delta = await json(client(`/works?since=${encodeURIComponent(first.serverTime)}`, token));
    expect(delta.items).toEqual([expect.objectContaining({ id: tempId, deleted: true })]);
  });

  test("分页游标", async () => {
    for (const t of ["A", "B", "C"]) await admin("/works", { method: "POST", body: JSON.stringify({ title: t }) });
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page: any = await json(client(`/works?limit=2${cursor ? `&cursor=${cursor}` : ""}`, token));
      ids.push(...page.items.map((w: any) => w.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
  });

  test("吊销设备后令牌立即失效", async () => {
    const devices = (await json(admin("/devices"))).items;
    const iphone = devices.find((d: any) => d.name === "iPhone");
    await admin(`/devices/${iphone.id}`, { method: "DELETE" });
    const res = await client("/works", token);
    expect(res.status).toBe(401);
    expect((await json(res)).error.code).toBe("invalid_token");
  });
});

describe("访问模式", () => {
  test("public 模式：无令牌可读，但无效令牌仍 401，管理接口仍需登录", async () => {
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "public" }) });
    expect((await client("/works")).status).toBe(200);
    expect((await client("/works", "bogus")).status).toBe(401);
    expect((await app.request(`${BASE}/admin/api/works`)).status).toBe(401);
  });

  test("设备为新设备配对：一次性、10 分钟有效，private 默认不允许", async () => {
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "invite" }) });
    expect((await json(admin("/settings"))).devicePairing).toBe(true);
    const inv = await json(admin("/invites", { method: "POST", body: JSON.stringify({ maxUses: 1 }) }));
    const phone = await json(client("/auth/join", undefined, { method: "POST", body: JSON.stringify({ code: inv.code, deviceName: "iPhone" }) }));
    const token = phone.token as string;
    expect((await client("/auth/pair", undefined, { method: "POST" })).status).toBe(401);

    const pair = await json(client("/auth/pair", token, { method: "POST" }));
    expect(pair.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    const ttl = Date.parse(pair.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(10 * 60_000);
    let res = await client("/auth/join", undefined, { method: "POST", body: JSON.stringify({ code: pair.code, deviceName: "客厅 Apple TV" }) });
    expect(res.status).toBe(200);
    const tv = await json(res);
    expect(tv.token).not.toBe(token);
    res = await client("/auth/join", undefined, { method: "POST", body: JSON.stringify({ code: pair.code, deviceName: "另一台" }) });
    expect(res.status).toBe(403);
    const invites = await json(admin("/invites"));
    expect(invites.items.find((i: any) => i.code === pair.code)).toMatchObject({ maxUses: 1, uses: 1, status: "used_up" });
    expect(invites.items.find((i: any) => i.code === pair.code).label).toBe("Paired by iPhone");

    // private：默认不允许，后台打开后可以
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "private" }) });
    expect((await json(admin("/settings"))).devicePairing).toBe(false);
    res = await client("/auth/pair", token, { method: "POST" });
    expect(res.status).toBe(403);
    expect((await json(res)).error.code).toBe("pairing_disabled");
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ devicePairing: true }) });
    expect((await client("/auth/pair", token, { method: "POST" })).status).toBe(200);
    // 明确关掉后 invite 模式也不允许
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "invite", devicePairing: false }) });
    expect((await client("/auth/pair", token, { method: "POST" })).status).toBe(403);
    expect((await admin("/settings", { method: "PATCH", body: JSON.stringify({ devicePairing: "yes" }) })).status).toBe(400);
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ devicePairing: true }) });

    // public：不需要加入码
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "public" }) });
    expect(await json(client("/auth/pair", undefined, { method: "POST" }))).toEqual({ code: null, expiresAt: null });
  });

  test("private 模式：邀请强制一次性", async () => {
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "private" }) });
    const inv = await json(admin("/invites", { method: "POST", body: JSON.stringify({ maxUses: 10 }) }));
    expect(inv.maxUses).toBe(1);
    expect((await client("/works")).status).toBe(401);
  });
});
