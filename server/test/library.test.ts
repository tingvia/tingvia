import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { createApp } from "../src/app";
import { setSetting } from "../src/db";
import { eq } from "drizzle-orm";
import { libraries, libraryFiles } from "../src/db/schema";
import { Scanner, walk } from "../src/library/scanner";
import { readdir, stat } from "node:fs/promises";

const BASE = "http://tingvia.test";
const PASSWORD = "test-password-123";
const hasFfmpeg = Bun.which("ffmpeg") != null;

let root: string;
let media: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let cookie = "";

const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

function file(rel: string, bytes = 1000, base = media) {
  const path = join(base, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, new Uint8Array(bytes).fill(rel.length % 251));
}

async function boot(libraries: string[] = [media], extraEnv: Record<string, string> = {}) {
  ctx = await createContext(
    loadConfig({ TINGVIA_DATA_DIR: join(root, "data"), TINGVIA_ADMIN_PASSWORD: PASSWORD, TINGVIA_LIBRARIES: libraries.join(";"), ...extraEnv }),
    () => {},
  );
  // 公开模式：客户端接口免令牌，测试只关心内容
  setSetting(ctx.db, "accessMode", "public");
  app = createApp(ctx);
  const res = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
}

function admin(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-tingvia-admin", "1");
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  return app.request(`${BASE}/admin/api${path}`, { ...init, headers });
}

const client = (path: string) => app.request(`${BASE}/api/v1${path}`);

async function scan(id = ctx.libraries.list()[0]!.id, body: object = {}) {
  return (await json(admin(`/libraries/${id}/scan?wait=1`, { method: "POST", body: JSON.stringify(body) }))).result;
}

async function works(): Promise<any[]> {
  return (await json(client("/works"))).items;
}

async function detail(title: string): Promise<any> {
  const w = (await works()).find((x) => x.title === title);
  expect(w).toBeDefined();
  return json(client(`/works/${w.id}`));
}

/** 媒体目录的完整快照：路径、大小、mtime。扫描前后必须一模一样（只读） */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const visit = (rel: string) => {
    for (const name of readdirSync(join(dir, rel))) {
      const r = rel ? `${rel}/${name}` : name;
      const st = statSync(join(dir, r));
      out.push(`${r}|${st.isDirectory() ? "d" : st.size}|${st.mtimeMs}`);
      if (st.isDirectory()) visit(r);
    }
  };
  visit("");
  return out.sort();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tingvia-lib-"));
  media = join(root, "media");
  mkdirSync(media);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function sampleLibrary() {
  file("本地示例书/第一章 启程.m4a");
  file("本地示例书/第二章 远方.m4a", 1100);
  file("本地示例书/第十章 归来.m4a", 1200);
  file("本地示例书/cover.jpg", 50);
  file("本地视频课/01 入门.mp4", 2000);
  file("本地视频课/01 入门.m4a", 900);
  file("本地视频课/01 入门.pdf", 300);
  file("本地视频课/02 进阶.mp4", 2100);
  file("单文件有声书.m4b", 1500);
  file("本地示例书/@eaDir/第一章 启程.m4a/SYNOPHOTO_THUMB.jpg", 10);
  file("#recycle/旧书/01.mp3");
  file("说明.txt");
}

describe("首次扫描", () => {
  test("文件夹即作品、同名音视频合并、附件、封面、自然排序、单文件作品", async () => {
    sampleLibrary();
    await boot();
    const r = await scan();
    expect(r).toMatchObject({ status: "idle", works: 3, files: 8, added: 8, removed: 0 });

    const list = await works();
    expect(list.map((w) => w.title).sort()).toEqual(["单文件有声书", "本地示例书", "本地视频课"]);

    const book = await detail("本地示例书");
    expect(book.kind).toBe("audiobook");
    expect(book.episodes.map((e: any) => e.title)).toEqual(["第一章 启程", "第二章 远方", "第十章 归来"]);
    expect(book.coverUrl).toStartWith(`/api/v1/works/${book.id}/cover`);
    const cover = await app.request(`${BASE}${book.coverUrl}`);
    expect(cover.status).toBe(200);
    expect(cover.headers.get("content-type")).toBe("image/jpeg");

    const course = await detail("本地视频课");
    expect(course.kind).toBe("course");
    expect(course.episodes[0].assets.map((a: any) => [a.fileName, a.role, a.timelineGroup])).toEqual([
      ["01 入门.mp4", "primary", "main"],
      ["01 入门.m4a", "variant", "main"],
      ["01 入门.pdf", "attachment", null],
    ]);

    // 资源直接从媒体目录流式读取（支持 Range）
    const asset = course.episodes[0].assets[0];
    const res = await app.request(`${BASE}${asset.streamUrl}`, { headers: { range: "bytes=0-9" } });
    expect(res.status).toBe(206);
    expect((await res.arrayBuffer()).byteLength).toBe(10);

    // 后台能看到来源
    const adminList = await json(admin("/works"));
    expect(adminList.items.every((w: any) => w.origin === "library")).toBe(true);
    const libs = await json(admin("/libraries"));
    expect(libs.items[0]).toMatchObject({ path: media, depth: 1, fromEnv: true, status: "idle", works: 3, files: 8 });
  });

  test("没有变化时重扫不刷新作品", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const before = await works();
    const r = await scan();
    expect(r).toMatchObject({ added: 0, moved: 0, modified: 0, removed: 0 });
    expect(await works()).toEqual(before);
  });
});

describe("id 稳定：改名、移动、新增、修改后进度能接上", () => {
  test("文件改名：资源和集的 id 不变，集名跟着变，作品出现在增量同步里", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const before = await detail("本地示例书");
    const since = new Date().toISOString();
    await Bun.sleep(5);
    renameSync(join(media, "本地示例书/第一章 启程.m4a"), join(media, "本地示例书/第一章 出发.m4a"));
    expect(await scan()).toMatchObject({ moved: 1, added: 0, removed: 0 });
    const after = await detail("本地示例书");
    expect(after.id).toBe(before.id);
    expect(after.episodes[0].id).toBe(before.episodes[0].id);
    expect(after.episodes[0].assets[0].id).toBe(before.episodes[0].assets[0].id);
    expect(after.episodes[0].title).toBe("第一章 出发");
    const changed = (await json(client(`/works?since=${since}`))).items;
    expect(changed.map((w: any) => w.id)).toEqual([before.id]);
  });

  test("作品文件夹改名：作品 id 不变", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const before = await detail("本地示例书");
    renameSync(join(media, "本地示例书"), join(media, "示例书（新版）"));
    expect(await scan()).toMatchObject({ moved: 3, added: 0, removed: 0 });
    const after = await detail("示例书（新版）");
    expect(after.id).toBe(before.id);
    expect(after.episodes.map((e: any) => e.id)).toEqual(before.episodes.map((e: any) => e.id));
    expect((await works()).find((w) => w.title === "本地示例书")).toBeUndefined();
  });

  test("没有 inode 可比时（复制到新位置再删掉原文件）按大小 + mtime 认领", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const before = await detail("单文件有声书");
    const src = join(media, "单文件有声书.m4b");
    const st = statSync(src);
    mkdirSync(join(media, "单本"));
    const dest = join(media, "单本/单文件有声书.m4b");
    writeFileSync(dest, Bun.file(src).size ? new Uint8Array(await Bun.file(src).arrayBuffer()) : "");
    const { utimesSync } = await import("node:fs");
    utimesSync(dest, st.atime, st.mtime);
    rmSync(src);
    expect(await scan()).toMatchObject({ moved: 1, added: 0, removed: 0 });
    const after = await detail("单本");
    expect(after.id).toBe(before.id);
    expect(after.episodes[0].assets[0].id).toBe(before.episodes[0].assets[0].id);
  });

  test("新增一集、补一个音频版：原有 id 不变，排序更新", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const before = await detail("本地视频课");
    file("本地视频课/02 进阶.m4a", 950);
    file("本地视频课/01.5 插曲.mp4", 1800);
    expect(await scan()).toMatchObject({ added: 2, moved: 0, removed: 0 });
    const after = await detail("本地视频课");
    expect(after.id).toBe(before.id);
    expect(after.episodes.map((e: any) => e.title)).toEqual(["01 入门", "01.5 插曲", "02 进阶"]);
    expect(after.episodes[0].id).toBe(before.episodes[0].id);
    expect(after.episodes[2].id).toBe(before.episodes[1].id);
    expect(after.episodes[2].assets.map((a: any) => a.role)).toEqual(["primary", "variant"]);
  });

  test("文件内容修改：id 不变，大小更新", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const before = await detail("单文件有声书");
    await Bun.sleep(5);
    appendFileSync(join(media, "单文件有声书.m4b"), new Uint8Array(500));
    expect(await scan()).toMatchObject({ modified: 1, added: 0 });
    const after = await detail("单文件有声书");
    expect(after.episodes[0].assets[0].id).toBe(before.episodes[0].assets[0].id);
    expect(after.episodes[0].assets[0].fileSize).toBe(2000);
  });

  test("移到另一个媒体库：id 不变", async () => {
    const other = join(root, "other");
    mkdirSync(other);
    sampleLibrary();
    await boot([media, other]);
    await scan();
    const before = await detail("本地视频课");
    renameSync(join(media, "本地视频课"), join(other, "本地视频课"));
    const [, otherLib] = ctx.libraries.list();
    expect(await scan(otherLib!.id)).toMatchObject({ moved: 4, added: 0 });
    // 原媒体库再扫一次：不会再删它（已经被认领走了）
    expect(await scan()).toMatchObject({ removed: 0 });
    const after = await detail("本地视频课");
    expect(after.id).toBe(before.id);
    expect(after.episodes[0].assets.map((a: any) => a.id)).toEqual(before.episodes[0].assets.map((a: any) => a.id));
  });
});

describe("跨作品、跨媒体库移动", () => {
  test("把一集从排在后面的作品移到排在前面的作品：两部作品都出现在增量同步里", async () => {
    file("A-Y/y1.mp3", 1000);
    file("B-X/01.mp3", 2000);
    file("B-X/02.mp3", 3000);
    await boot();
    await scan();
    const b = await detail("B-X");
    const since = new Date().toISOString();
    await Bun.sleep(5);
    renameSync(join(media, "B-X/02.mp3"), join(media, "A-Y/y2.mp3"));
    await scan();
    const changed = (await json(client(`/works?since=${since}`))).items.map((w: any) => w.title);
    expect(changed).toContain("A-Y");
    expect(changed).toContain("B-X");
    expect((await json(client(`/works/${b.id}`))).episodes.length).toBe(1);
  });

  test("另一个媒体库离线（挂载点空了）时，不认领它的文件", async () => {
    const other = join(root, "other");
    file("同一本书/01.mp3", 4321, other);
    mkdirSync(media, { recursive: true });
    await boot([other, media]);
    const [otherLib, mediaLib] = ctx.libraries.list();
    await scan(otherLib!.id);
    const before = await detail("同一本书");
    // other 的磁盘掉了（挂载点还在、里面空了），media 里恰好出现同名同大小的文件
    renameSync(other, join(root, "unmounted"));
    mkdirSync(other);
    file("同一本书/01.mp3", 4321);
    expect(await scan(mediaLib!.id)).toMatchObject({ moved: 0, added: 1 });
    // other 挂回来：原作品和资源 id 都还在
    rmSync(other, { recursive: true });
    renameSync(join(root, "unmounted"), other);
    await scan(otherLib!.id);
    const ids = (await works()).map((w) => w.id);
    expect(ids).toContain(before.id);
  });
});

describe("删除", () => {
  test("删掉一个文件：集消失；删掉整个文件夹：作品变成墓碑；放回来：用回原来的 id", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const course = await detail("本地视频课");
    rmSync(join(media, "本地视频课/02 进阶.mp4"));
    expect(await scan()).toMatchObject({ removed: 1 });
    expect((await detail("本地视频课")).episodes.map((e: any) => e.title)).toEqual(["01 入门"]);

    const since = new Date().toISOString();
    await Bun.sleep(5);
    const away = join(root, "away");
    renameSync(join(media, "本地视频课"), away);
    expect(await scan()).toMatchObject({ removed: 3 });
    const tomb = (await json(client(`/works?since=${since}`))).items;
    expect(tomb).toEqual([{ id: course.id, deleted: true, updatedAt: expect.any(String) }]);
    expect((await client(`/works/${course.id}`)).status).toBe(404);

    // 放回原路径：按路径直接对上（30 天内的记录还在）
    renameSync(away, join(media, "本地视频课"));
    expect(await scan()).toMatchObject({ moved: 0, added: 0, removed: 0 });
    const back = await detail("本地视频课");
    expect(back.id).toBe(course.id);
    expect(back.episodes[0].id).toBe(course.episodes[0].id);
  });

  test("目录不在了：标记离线；变成空的：先不删，管理员确认后才删", async () => {
    sampleLibrary();
    await boot();
    await scan();
    renameSync(media, join(root, "unmounted"));
    expect(await scan()).toMatchObject({ status: "offline" });
    expect((await works()).length).toBe(3);
    mkdirSync(media);
    const r = await scan();
    expect(r.status).toBe("held");
    expect(r.message).toContain("empty");
    expect((await works()).length).toBe(3);
    const lib = (await json(admin("/libraries"))).items[0];
    expect(lib.status).toBe("held");
    // 目录确实清空了：确认后作品都删掉，不会永远卡在这里
    expect(await scan(undefined, { confirmDeletions: true })).toMatchObject({ status: "idle" });
    expect((await works()).length).toBe(0);
  });

  test("一次消失太多文件：先不删，管理员确认后才删", async () => {
    for (let i = 1; i <= 60; i++) file(`大合集/${String(i).padStart(2, "0")}.mp3`, 1000 + i);
    file("另一本/01.mp3");
    await boot();
    await scan();
    for (let i = 1; i <= 55; i++) rmSync(join(media, `大合集/${String(i).padStart(2, "0")}.mp3`));
    const held = await scan();
    expect(held.status).toBe("held");
    expect(held.message).toContain("55");
    expect((await detail("大合集")).episodes.length).toBe(60);
    expect(await scan(undefined, { confirmDeletions: true })).toMatchObject({ status: "idle", removed: 55 });
    expect((await detail("大合集")).episodes.length).toBe(5);
  });
});

describe("只读与后台", () => {
  test("扫描（含读元数据）不改动媒体目录里的任何东西", async () => {
    sampleLibrary();
    const before = snapshot(media);
    await boot();
    await scan();
    renameSync(join(media, "本地示例书/第二章 远方.m4a"), join(media, "本地示例书/第二章 远行.m4a"));
    const middle = snapshot(media);
    await scan(undefined, { reprobe: true });
    expect(snapshot(media)).toEqual(middle);
    expect(before.length).toBe(middle.length);
  });

  test("媒体库作品：不能改结构；删除变隐藏，文件还在，扫描也不恢复；改过的标题不被扫描覆盖", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const course = await detail("本地视频课");
    const ep = course.episodes[0];
    for (const [path, init] of [
      [`/works/${course.id}/episodes`, { method: "POST", body: JSON.stringify({ title: "x" }) }],
      [`/episodes/${ep.id}`, { method: "PATCH", body: JSON.stringify({ title: "x" }) }],
      [`/episodes/${ep.id}`, { method: "DELETE" }],
      [`/works/${course.id}/episodes/reorder`, { method: "POST", body: JSON.stringify({ ids: [] }) }],
      [`/episodes/${ep.id}/assets?fileName=a.mp3`, { method: "PUT", body: "abc" }],
      [`/assets/${ep.assets[0].id}`, { method: "PATCH", body: JSON.stringify({ role: "variant" }) }],
      [`/assets/${ep.assets[0].id}`, { method: "DELETE" }],
    ] as const) {
      const res = await admin(path, init as RequestInit);
      expect([path, res.status]).toEqual([path, 409]);
    }

    const book = await detail("本地示例书");
    const patched = await json(
      admin(`/works/${book.id}`, { method: "PATCH", body: JSON.stringify({ title: "改过的书名", author: book.author, kind: book.kind, description: "简介" }) }),
    );
    expect(patched.overrides).toEqual(["title"]);
    await scan(undefined, { reprobe: true });
    expect((await detail("改过的书名")).description).toBe("简介");

    const files = snapshot(media);
    expect((await admin(`/works/${course.id}`, { method: "DELETE" })).status).toBe(204);
    expect(snapshot(media)).toEqual(files);
    await scan();
    expect((await works()).map((w) => w.title)).not.toContain("本地视频课");
    expect((await client(`/works/${course.id}`)).status).toBe(404);
  });

  test("上传的作品和媒体库作品共存，删除上传作品只删数据目录里的文件", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const w = await json(admin("/works", { method: "POST", body: JSON.stringify({ title: "上传的作品" }) }));
    expect(w.origin).toBe("upload");
    expect((await works()).length).toBe(4);
    await scan();
    expect((await works()).length).toBe(4);
    const files = snapshot(media);
    expect((await admin(`/works/${w.id}`, { method: "DELETE" })).status).toBe(204);
    expect(snapshot(media)).toEqual(files);
  });

  test("作品层级 2：作者/书名，上级文件夹名当作者", async () => {
    file("刘慈欣/三体/01.mp3");
    file("刘慈欣/三体/02.mp3", 1001);
    file("刘慈欣/球状闪电.m4b");
    await boot();
    const lib = ctx.libraries.list()[0]!;
    ctx.db.update((await import("../src/db/schema")).libraries).set({ depth: 2 }).run();
    expect(await scan(lib.id)).toMatchObject({ works: 2 });
    const santi = await detail("三体");
    expect(santi.author).toBe("刘慈欣");
    expect(santi.episodes.length).toBe(2);
    expect((await detail("球状闪电")).author).toBe("刘慈欣");
  });

  test("环境变量里不合法的媒体库被忽略", async () => {
    await boot([media, join(root, "data", "inside")]);
    expect(ctx.libraries.list().map((l) => l.path)).toEqual([media]);
  });
});

describe("系列", () => {
  const setDepth = async (depth: number) => ctx.db.update(libraries).set({ depth }).run();
  const pick = (list: any[], title: string) => list.find((w) => w.title === title);

  test("子文件夹都带卷号：自动拆成每卷一部作品，系列名是文件夹名；重扫 id 不变", async () => {
    file("三体系列/1. 三体/01.mp3", 1000);
    file("三体系列/1. 三体/02.mp3", 1001);
    file("三体系列/2. 黑暗森林/01.mp3", 1002);
    file("三体系列/cover.jpg", 50);
    await boot();
    expect(await scan()).toMatchObject({ works: 2 });
    const list = await works();
    expect(list.map((w) => [w.title, w.seriesName, w.seriesIndex]).sort()).toEqual([
      ["三体", "三体系列", 1],
      ["黑暗森林", "三体系列", 2],
    ]);
    expect((await detail("三体")).episodes.map((e: any) => e.title)).toEqual(["01", "02"]);
    await scan();
    expect((await works()).map((w) => w.id).sort()).toEqual(list.map((w) => w.id).sort());
  });

  test("只有一卷时是一部作品；加了第二卷变成系列，原作品 id 留给原来那一卷", async () => {
    file("三体系列/1. 三体/01.mp3", 1000);
    file("三体系列/1. 三体/02.mp3", 1001);
    await boot();
    await scan();
    const [before] = await works();
    expect(before).toMatchObject({ title: "三体系列", seriesName: null, seriesIndex: null });
    file("三体系列/2. 黑暗森林/01.mp3", 1002);
    expect(await scan()).toMatchObject({ works: 2 });
    const list = await works();
    expect(pick(list, "三体")).toMatchObject({ id: before.id, seriesName: "三体系列", seriesIndex: 1 });
    expect(pick(list, "黑暗森林").id).not.toBe(before.id);
  });

  test("作品层级 3：作者/系列/作品，作品文件夹名里的卷号是第几部", async () => {
    file("刘慈欣/三体/1. 三体/a.mp3", 1000);
    file("刘慈欣/三体/2. 黑暗森林/a.mp3", 1001);
    file("刘慈欣/三体/番外/a.mp3", 1002);
    await boot();
    await setDepth(3);
    expect(await scan()).toMatchObject({ works: 3 });
    const list = await works();
    expect(list.map((w) => [w.title, w.author, w.seriesName, w.seriesIndex]).sort()).toEqual([
      ["三体", "刘慈欣", "三体", 1],
      ["番外", "刘慈欣", "三体", null],
      ["黑暗森林", "刘慈欣", "三体", 2],
    ]);
  });

  test("后台改过的系列不被扫描覆盖，可以恢复成扫描结果", async () => {
    file("三体系列/1. 三体/01.mp3", 1000);
    file("三体系列/2. 黑暗森林/01.mp3", 1002);
    await boot();
    await scan();
    const w = pick(await works(), "三体");
    const patched = await json(admin(`/works/${w.id}`, { method: "PATCH", body: JSON.stringify({ title: "三体", seriesName: " 地球往事 ", seriesIndex: 1.5 }) }));
    expect(patched).toMatchObject({ seriesName: "地球往事", seriesIndex: 1.5, overrides: ["series"] });
    expect((await admin(`/works/${w.id}`, { method: "PATCH", body: JSON.stringify({ seriesIndex: "x" }) })).status).toBe(400);
    await scan();
    expect(pick(await works(), "三体")).toMatchObject({ seriesName: "地球往事", seriesIndex: 1.5 });
    const cleared = await json(admin(`/works/${w.id}`, { method: "PATCH", body: JSON.stringify({ seriesName: "  " }) }));
    expect(cleared.seriesName).toBeNull();
    const reset = await json(admin(`/works/${w.id}/reset-overrides`, { method: "POST" }));
    expect(reset).toMatchObject({ seriesName: "三体系列", seriesIndex: 1, overrides: [] });
  });
});

describe.if(hasFfmpeg)("元数据（需要 ffmpeg 生成文件）", () => {
  const ff = (...args: string[]) => {
    const r = Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-y", ...args], { stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  };

  test("视频系列各部自动生成封面，复用缓存，显式封面优先", async () => {
    for (const volume of ["01 - 第一季", "02 - 第二季"]) {
      const dir = join(media, "动画系列", volume);
      mkdirSync(dir, { recursive: true });
      ff("-f", "lavfi", "-i", "testsrc2=size=160x90:duration=2", "-c:v", "mpeg4", join(dir, "01.mp4"));
    }
    const before = snapshot(media);
    await boot();
    await scan();

    const volumes = (await works()).filter((w) => w.seriesName === "动画系列");
    expect(volumes).toHaveLength(2);
    for (const work of volumes) {
      expect(work.coverUrl).toBeTruthy();
      const cover = await app.request(`${BASE}${work.coverUrl}`);
      expect(cover.headers.get("content-type")).toBe("image/jpeg");
      expect([...new Uint8Array(await cover.arrayBuffer()).slice(0, 3)]).toEqual([255, 216, 255]);
    }
    expect(snapshot(media)).toEqual(before);
    expect((await scan()).probed).toBe(0);
    expect((await works()).map((w) => w.coverUrl)).toEqual(volumes.map((w) => w.coverUrl));

    ff("-f", "lavfi", "-i", "color=c=blue:size=64x64", "-frames:v", "1",
      join(media, "动画系列", "01 - 第一季", "cover.png"));
    await scan();
    const first = (await works()).find((w) => w.seriesIndex === 1);
    const cover = await app.request(`${BASE}${first.coverUrl}`);
    expect(cover.headers.get("content-type")).toBe("image/png");
  });

  test("时长、章节、内嵌标题当集名、内嵌作者、内嵌封面（抽到数据目录的缓存里）", async () => {
    const dir = join(media, "有声书");
    mkdirSync(dir);
    const meta = join(root, "meta.txt");
    writeFileSync(meta, ";FFMETADATA1\nartist=作者甲\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1500\ntitle=开头\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1500\nEND=3000\ntitle=结尾\n");
    const art = join(root, "art.png");
    ff("-f", "lavfi", "-i", "color=c=red:size=64x64", "-frames:v", "1", art);
    ff("-f", "lavfi", "-i", "sine=duration=3", "-i", meta, "-i", art, "-map", "0:a", "-map", "2:v", "-map_metadata", "1", "-map_chapters", "1",
      "-metadata", "title=序章", "-c:a", "aac", "-c:v", "png", "-disposition:v", "attached_pic", "-f", "mp4", join(dir, "01.m4b"));
    ff("-f", "lavfi", "-i", "sine=duration=2", "-metadata", "title=第一章", "-c:a", "aac", join(dir, "02.m4a"));
    const before = snapshot(media);

    await boot();
    const r = await scan();
    expect(r.probed).toBe(2);
    const book = await detail("有声书");
    expect(book.author).toBe("作者甲");
    expect(book.episodes.map((e: any) => e.title)).toEqual(["序章", "第一章"]);
    expect(book.episodes[0].duration).toBeCloseTo(3, 0);
    expect(book.episodes[0].assets[0].chapters.map((c: any) => c.title)).toEqual(["开头", "结尾"]);
    expect(book.episodes[0].assets[0].chapters[1].start).toBeCloseTo(1.5, 1);
    const cover = await app.request(`${BASE}${book.coverUrl}`);
    expect(cover.headers.get("content-type")).toBe("image/png");
    expect(readdirSync(join(root, "data", "cache", "covers")).length).toBe(1);
    expect(snapshot(media)).toEqual(before);

    // 没有变化的文件不再读
    expect((await scan()).probed).toBe(0);
    // 元数据缓存跟着移动的文件走
    renameSync(join(dir, "02.m4a"), join(dir, "02 改名.m4a"));
    expect(await scan()).toMatchObject({ moved: 1, probed: 0 });
    expect((await detail("有声书")).episodes[1].duration).toBeCloseTo(2, 0);
    const rows = ctx.db.select().from(libraryFiles).all();
    expect(rows.every((r) => r.probedAt != null)).toBe(true);
  });
});

describe("监听与后台媒体库管理", () => {
  test("文件变化后自动扫描（攒一小段时间），隐藏文件和 NAS 系统目录的变化不触发", async () => {
    sampleLibrary();
    await boot([media], { TINGVIA_WATCH_DEBOUNCE_MS: "100" });
    await scan();
    ctx.libraries.start();
    try {
      const lib = ctx.libraries.list()[0]!;
      expect(ctx.libraries.watchState(lib.id)).toEqual({ ok: true, error: null });
      const scanned = () => (ctx.libraries.get(lib.id)!.lastScanAt ?? 0);
      const t0 = scanned();
      file("本地示例书/@eaDir/新缩略图.jpg", 10);
      file("本地示例书/.DS_Store", 10);
      await Bun.sleep(600);
      expect(scanned()).toBe(t0);

      file("新作品/01.mp3");
      file("新作品/02.mp3", 1001);
      for (let i = 0; i < 50 && !(await works()).some((w) => w.title === "新作品"); i++) await Bun.sleep(100);
      expect((await detail("新作品")).episodes.length).toBe(2);
      expect((await json(admin("/libraries"))).items[0].watch).toEqual({ ok: true, error: null });
    } finally {
      ctx.libraries.stop();
    }
  });

  test("后台添加、修改、删除媒体库；目录选择器；不合法的目录被拒绝", async () => {
    file("课程甲/01.mp4");
    await boot([]);
    expect((await json(admin("/libraries"))).items).toEqual([]);

    const browse = await json(admin(`/fs?path=${encodeURIComponent(root)}`));
    expect(browse.dirs.map((d: any) => d.name)).toContain("media");
    expect(browse.parent).toBe(join(root, ".."));

    const bad = await admin("/libraries", { method: "POST", body: JSON.stringify({ path: join(root, "data") }) });
    expect(bad.status).toBe(400);
    const res = await admin("/libraries", { method: "POST", body: JSON.stringify({ path: `${media}/`, name: "课程" }) });
    expect(res.status).toBe(201);
    const lib = await json(res);
    expect(lib).toMatchObject({ path: media, name: "课程", depth: 1, fromEnv: false });
    await ctx.libraries.scan(lib.id);
    expect((await works()).map((w) => w.title)).toEqual(["课程甲"]);
    expect((await admin("/libraries", { method: "POST", body: JSON.stringify({ path: join(media, "课程甲") }) })).status).toBe(400);

    const patched = await json(admin(`/libraries/${lib.id}`, { method: "PATCH", body: JSON.stringify({ name: "我的课程", depth: 3 }) }));
    expect(patched).toMatchObject({ name: "我的课程", depth: 3 });
    expect((await admin(`/libraries/${lib.id}`, { method: "PATCH", body: JSON.stringify({ depth: 0 }) })).status).toBe(400);

    const since = new Date().toISOString();
    await Bun.sleep(5);
    expect((await admin(`/libraries/${lib.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await works()).toEqual([]);
    expect((await json(client(`/works?since=${since}`))).items.map((w: any) => w.deleted)).toEqual([true]);
    expect(ctx.db.select().from(libraryFiles).all()).toEqual([]);
  });

  test("环境变量里的媒体库不能在后台删除", async () => {
    await boot();
    const lib = ctx.libraries.list()[0]!;
    expect((await admin(`/libraries/${lib.id}`, { method: "DELETE" })).status).toBe(409);
  });

  test("旧安装目录解除环境变量管理后，后台可修正路径并保留作品和资源", async () => {
    file("有声书/01.mp3");
    await boot([media], { TINGVIA_WATCH: "0" });
    await scan();
    const before = await detail("有声书");
    const id = ctx.libraries.list()[0]!.id;
    const newPath = join(root, "volume2-media");
    renameSync(media, newPath);

    // 新版 SPK 启动时不再传入旧安装向导的 TINGVIA_LIBRARIES。
    await boot([], { TINGVIA_WATCH: "0" });
    expect(ctx.libraries.list()).toMatchObject([{ id, path: media, fromEnv: false }]);
    expect(await scan(id)).toMatchObject({ status: "offline" });
    const patch = (path: string) => admin(`/libraries/${id}`, { method: "PATCH", body: JSON.stringify({ path }) });
    const invalid = await patch(join(root, "typo"));
    expect(invalid.status).toBe(400);
    expect((await json(invalid)).error.message).toContain(join(root, "typo"));
    expect(ctx.libraries.get(id)?.path).toBe(media);
    expect(await json(patch(newPath))).toMatchObject({ id, path: newPath, fromEnv: false });
    expect(await scan(id)).toMatchObject({ status: "idle", added: 0, removed: 0 });
    const after = await detail("有声书");
    const asset = after.episodes[0].assets[0];
    expect(after.id).toBe(before.id);
    expect(asset.id).toBe(before.episodes[0].assets[0].id);
    expect((await app.request(`${BASE}${asset.streamUrl}`)).status).toBe(200);

    await boot([], { TINGVIA_WATCH: "0" });
    expect(ctx.libraries.list()).toMatchObject([{ id, path: newPath }]);
  });

  test("隐藏的作品可以在后台列出并恢复；改过的字段可以恢复成扫描结果", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const book = await detail("本地示例书");
    await admin(`/works/${book.id}`, { method: "PATCH", body: JSON.stringify({ title: "手改的标题", author: "手改的作者" }) });
    const reset = await json(admin(`/works/${book.id}/reset-overrides`, { method: "POST" }));
    expect(reset).toMatchObject({ title: "本地示例书", author: null, overrides: [] });

    await admin(`/works/${book.id}`, { method: "DELETE" });
    const hidden = (await json(admin("/works?hidden=1"))).items;
    expect(hidden.map((w: any) => w.id)).toEqual([book.id]);
    expect((await admin(`/works/${book.id}/unhide`, { method: "POST" })).status).toBe(204);
    expect((await detail("本地示例书")).id).toBe(book.id);
    expect((await json(admin("/works?hidden=1"))).items).toEqual([]);
  });
});

describe("隐藏、删除与扫描的交错", () => {
  test("隐藏的作品不能再播放和下载，恢复后可以", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const book = await detail("本地示例书");
    const assetId = book.episodes[0].assets[0].id;
    expect((await client(`/assets/${assetId}/stream`)).status).toBe(200);

    await admin(`/works/${book.id}`, { method: "DELETE" });
    expect((await client(`/assets/${assetId}/stream`)).status).toBe(404);
    expect((await client(`/assets/${assetId}/download`)).status).toBe(404);

    expect((await admin(`/works/${book.id}/unhide`, { method: "POST" })).status).toBe(204);
    expect((await client(`/assets/${assetId}/stream`)).status).toBe(200);
  });

  test("恢复不成（文件已经不在）时作品留在隐藏列表里", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const book = await detail("本地示例书");
    await admin(`/works/${book.id}`, { method: "DELETE" });
    rmSync(join(media, "本地示例书"), { recursive: true });

    const res = await admin(`/works/${book.id}/unhide`, { method: "POST" });
    expect(res.status).toBe(409);
    expect((await json(res)).error.message).toStartWith("Couldn't restore: ");
    expect((await json(admin("/works?hidden=1"))).items.map((w: any) => w.id)).toEqual([book.id]);
  });

  test("媒体库删除后，隐藏的作品恢复时报错，仍然隐藏", async () => {
    file("课程甲/01.mp4");
    await boot([]);
    const lib = await json(admin("/libraries", { method: "POST", body: JSON.stringify({ path: media }) }));
    await ctx.libraries.scan(lib.id);
    const [w] = await works();
    await admin(`/works/${w.id}`, { method: "DELETE" });
    await admin(`/libraries/${lib.id}`, { method: "DELETE" });

    expect((await admin(`/works/${w.id}/unhide`, { method: "POST" })).status).toBe(409);
    expect((await json(admin("/works?hidden=1"))).items.map((x: any) => x.id)).toEqual([w.id]);
  });

  for (const phase of ["walk", "metadata"] as const) {
    test(`扫描途中（${phase === "walk" ? "遍历" : "读元数据"}时）删除媒体库：作品不会被写回来`, async () => {
      sampleLibrary();
      await boot([]);
      const lib = await json(admin("/libraries", { method: "POST", body: JSON.stringify({ path: media }) }));
      if (phase === "metadata") {
        // 先扫一次让作品存在，再加个新文件让第二次扫描有元数据要读
        await ctx.libraries.scan(lib.id);
        file("新书/01.mp3");
      }
      let removed = false;
      const result = await new Scanner(ctx.db, ctx.config.cacheDir).scan(lib.id, {
        reprobe: true,
        onProgress: (p) => {
          if (p.phase === phase && !removed) {
            removed = true;
            expect(ctx.libraries.remove(lib.id)).toBeNull();
          }
        },
      });
      expect(removed).toBe(true);
      expect(result.message?.key).toBe("媒体库已删除，扫描中止");
      expect(await works()).toEqual([]);
      expect(ctx.db.select().from(libraryFiles).all()).toEqual([]);
    });
  }

  test("扫描出错时状态不会一直停在「扫描中」", async () => {
    sampleLibrary();
    await boot();
    const lib = ctx.libraries.list()[0]!;
    const failing = new Scanner(ctx.db, ctx.config.cacheDir).scan(lib.id, {
      onProgress: (p) => {
        if (p.phase === "metadata") throw new Error("磁盘错误");
      },
    });
    expect(failing).rejects.toThrow("磁盘错误");
    await failing.catch(() => {});
    const dto = (await json(admin("/libraries"))).items[0];
    expect(dto).toMatchObject({ status: "error", statusMessage: "Scan failed: 磁盘错误" });
    // 数据库里存的是词条和参数，换一种语言请求就是另一种文字
    const zh = (await json(admin("/libraries", { headers: { "accept-language": "zh-CN" } }))).items[0];
    expect(zh.statusMessage).toBe("扫描出错：磁盘错误");
  });

  test("进程退出打断的扫描（数据库里留着 scanning）显示为正常", async () => {
    await boot();
    const lib = ctx.libraries.list()[0]!;
    ctx.db.update(libraries).set({ status: "scanning" }).where(eq(libraries.id, lib.id)).run();
    expect((await json(admin("/libraries"))).items[0].status).toBe("idle");
  });
});

describe("文件访问边界", () => {
  test("已入库的文件被换成指向数据库的符号链接：不发出去", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const book = await detail("本地示例书");
    const asset = book.episodes[0].assets[0];
    expect((await client(`/assets/${asset.id}/stream`)).status).toBe(200);

    const path = join(media, "本地示例书", asset.fileName);
    rmSync(path);
    symlinkSync(ctx.config.dbPath, path);
    expect((await client(`/assets/${asset.id}/stream`)).status).toBe(404);
    expect((await client(`/assets/${asset.id}/download`)).status).toBe(404);
  });

  test("媒体库内部的符号链接照常播放", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const book = await detail("本地示例书");
    const asset = book.episodes[0].assets[0];
    const path = join(media, "本地示例书", asset.fileName);
    const moved = join(media, ".real-" + asset.fileName);
    renameSync(path, moved);
    symlinkSync(moved, path);
    expect((await client(`/assets/${asset.id}/stream`)).status).toBe(200);
  });

  test("后台添加媒体库：带 .. 或经符号链接指向数据目录都被拒绝", async () => {
    sampleLibrary();
    await boot();
    const viaDots = join(media, "..", "data");
    expect((await admin("/libraries", { method: "POST", body: JSON.stringify({ path: viaDots }) })).status).toBe(400);
    const link = join(root, "data-link");
    symlinkSync(join(root, "data"), link);
    expect((await admin("/libraries", { method: "POST", body: JSON.stringify({ path: link }) })).status).toBe(400);
  });
});


describe("封面", () => {
  test("文件夹里的封面图被同名覆盖后，coverUrl 跟着变（客户端会重新下载）", async () => {
    sampleLibrary();
    await boot();
    await scan();
    const before = (await works()).find((w) => w.title === "本地示例书");
    expect(before.coverUrl).toBeTruthy();
    // 没变化：再扫一次 coverUrl 不变
    await scan();
    expect((await works()).find((w) => w.title === "本地示例书").coverUrl).toBe(before.coverUrl);

    await Bun.sleep(5);
    file("本地示例书/cover.jpg", 80);
    utimesSync(join(media, "本地示例书/cover.jpg"), new Date(), new Date());
    await scan();
    const after = (await works()).find((w) => w.title === "本地示例书");
    expect(after.coverUrl).not.toBe(before.coverUrl);
  });
});

describe("遍历途中文件消失", () => {
  // readdir 列出来之后才被删、改名的文件 / 目录：stat / readdir 抛 ENOENT，跳过就好，不能让整个媒体库离线；
  // 真读不了的（EACCES、EIO 等）才算离线
  const errno = (code: string) => Object.assign(new Error(code), { code });
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tingvia-walk-"));
    for (const rel of ["甲/01.mp3", "甲/02.mp3", "乙/01.mp3", "丙/01.mp3"]) file(rel, 100, dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("ENOENT 的文件和子目录跳过，其余照常列出", async () => {
    const result = await walk(dir, {
      readdir: (async (path: string, options: never) => {
        const items = await readdir(path, options);
        // 根目录列完以后：删掉「乙」整个目录、「甲/02.mp3」
        if (path === dir) {
          rmSync(join(dir, "乙"), { recursive: true, force: true });
          rmSync(join(dir, "甲", "02.mp3"), { force: true });
        }
        return items;
      }) as never,
      stat,
    });
    expect("entries" in result).toBe(true);
    if (!("entries" in result)) return;
    expect(result.entries.map((e) => e.rel).sort()).toEqual(["丙/01.mp3", "甲/01.mp3"]);
  });

  test("ENOTDIR（目录被换成文件）同样跳过", async () => {
    const result = await walk(dir, {
      readdir: (async (path: string, options: never) => {
        if (path === join(dir, "乙")) throw errno("ENOTDIR");
        return readdir(path, options);
      }) as never,
      stat,
    });
    expect("entries" in result && result.entries.map((e) => e.rel).sort()).toEqual(["丙/01.mp3", "甲/01.mp3", "甲/02.mp3"]);
  });

  for (const code of ["EACCES", "EPERM", "EIO"]) {
    test(`子目录 ${code} / 文件 ${code}：整个媒体库这次算离线`, async () => {
      const dirFails = await walk(dir, {
        readdir: (async (path: string, options: never) => {
          if (path === join(dir, "乙")) throw errno(code);
          return readdir(path, options);
        }) as never,
        stat,
      });
      expect("offline" in dirFails).toBe(true);
      const fileFails = await walk(dir, {
        readdir,
        stat: (async (path: string) => {
          if (path === join(dir, "甲", "02.mp3")) throw errno(code);
          return stat(path);
        }) as never,
      });
      expect("offline" in fileFails).toBe(true);
    });
  }

  test("根目录不在仍然算离线", async () => {
    expect("offline" in (await walk(join(dir, "没有这个目录")))).toBe(true);
  });
});
