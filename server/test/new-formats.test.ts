import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { setSetting } from "../src/db";
import { assets, episodes, libraryFiles } from "../src/db/schema";
import { withCharset } from "../src/lib/charset";
import { decodeText } from "../web/src/reader/decodeText";

// docx、txt、字幕（协议 1.3）：升级后重扫老媒体库不能动已有作品的 id，忽略的文件不进库、不影响防误删

const BASE = "http://tingvia.test";
let root: string;
let media: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let cookie = "";

function file(rel: string, content: number | string | Uint8Array = 1000, base = media) {
  const path = join(base, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof content === "number" ? new Uint8Array(content).fill(rel.length % 251) : content);
}

async function boot(libraries = [media]) {
  ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: join(root, "data"), TINGVIA_ADMIN_PASSWORD: "test-password-123", TINGVIA_LIBRARIES: libraries.join(";") }), () => {});
  setSetting(ctx.db, "accessMode", "public");
  app = createApp(ctx);
  const res = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: "test-password-123" }) });
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
}

const admin = (path: string, init: RequestInit = {}) => app.request(`${BASE}/admin/api${path}`, { ...init, headers: { cookie, "x-tingvia-admin": "1" } });
const scan = async (id = ctx.libraries.list()[0]!.id, body: object = {}) =>
  ((await (await admin(`/libraries/${id}/scan?wait=1`, { method: "POST", body: JSON.stringify(body) })).json()) as any).result;
const works = async (): Promise<any[]> => ((await (await app.request(`${BASE}/api/v1/works`)).json()) as any).items;
async function detail(title: string): Promise<any> {
  const w = (await works()).find((x) => x.title === title);
  expect(w).toBeDefined();
  return (await app.request(`${BASE}/api/v1/works/${w.id}`)).json();
}
const idsOf = (w: any) => ({ work: w.id, episodes: w.episodes.map((e: any) => e.id) });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tingvia-formats-"));
  media = join(root, "media");
  mkdirSync(media);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("扫描", () => {
  test("老媒体库多了这些文件（等于升级后第一次扫描）：作品、集、资源的 id 都不变，系列不拆散，重扫没有变化", async () => {
    file("剧/01.mp4", 1000);
    file("剧/02.mp4", 1100);
    file("三体/1. 三体/01.mp3", 1200);
    file("三体/2. 黑暗森林/01.mp3", 1300);
    file("散放.mp4", 1400);
    await boot();
    await scan();
    const before = new Map<string, any>();
    for (const w of await works()) before.set(w.title, await detail(w.title));

    file("剧/01.zh.srt", 10);
    file("剧/01.en.srt", 11);
    file("剧/01.txt", 12);
    file("剧/说明.txt", 13);
    file("剧/没配上.srt", 14);
    file("三体/说明.txt", 15);
    file("三体/简介.docx", 16);
    file("散放.zh-Hans.srt", 17);
    file("说明.txt", 18);
    expect(await scan()).toMatchObject({ status: "idle", works: 4, files: 9, added: 4, removed: 0, moved: 0 });

    expect((await works()).map((w) => w.title).sort()).toEqual([...before.keys()].sort());
    for (const [title, old] of before) {
      const now = await detail(title);
      expect(idsOf(now)).toEqual(idsOf(old));
      expect(now.kind).toBe(old.kind);
      for (const [i, e] of old.episodes.entries()) {
        expect(now.episodes[i].title).toBe(e.title);
        expect(now.episodes[i].assets[0].id).toBe(e.assets[0].id);
      }
    }
    expect((await detail("剧")).episodes[0].assets.map((a: any) => [a.fileName, a.role, a.mediaType])).toEqual([
      ["01.mp4", "primary", "video"],
      ["01.txt", "attachment", "text"],
      ["01.en.srt", "attachment", "subtitle"],
      ["01.zh.srt", "attachment", "subtitle"],
    ]);
    expect((await detail("散放")).episodes[0].assets.map((a: any) => a.fileName)).toEqual(["散放.mp4", "散放.zh-Hans.srt"]);
    // 忽略的文件不进库，不会每次扫描都算新增
    expect(await scan()).toMatchObject({ added: 0, moved: 0, modified: 0, removed: 0 });
  });

  test("视频互换名字、字幕留在原处：集的 id 跟着视频走，不跟字幕", async () => {
    file("剧/01.mp4", 1000);
    file("剧/02.mp4", 2000);
    for (const n of ["01", "02"]) for (const l of ["zh", "en"]) file(`剧/${n}.${l}.srt`, Number(n) * 10 + l.length + (l === "en" ? 100 : 0));
    await boot();
    await scan();
    const before = await detail("剧");
    renameSync(join(media, "剧/01.mp4"), join(media, "剧/tmp"));
    renameSync(join(media, "剧/02.mp4"), join(media, "剧/01.mp4"));
    renameSync(join(media, "剧/tmp"), join(media, "剧/02.mp4"));
    await scan();
    const after = await detail("剧");
    expect(after.id).toBe(before.id);
    expect(after.episodes.map((e: any) => e.id)).toEqual(before.episodes.map((e: any) => e.id).reverse());
  });

  test("音频移到另一个媒体库、字幕忘了搬：作品的 id 跟着音频走", async () => {
    const other = join(root, "other");
    mkdirSync(other);
    file("书/01.mp3", 1000);
    for (const l of ["zh", "en", "ja"]) file(`书/01.${l}.srt`, 10 + l.charCodeAt(0));
    await boot([media, other]);
    await scan();
    const before = await detail("书");
    mkdirSync(join(other, "书"));
    renameSync(join(media, "书/01.mp3"), join(other, "书/01.mp3"));
    await scan(ctx.libraries.list()[1]!.id);
    await scan();
    expect(idsOf(await detail("书"))).toEqual(idsOf(before));
    expect((await works()).length).toBe(1);
  });

  test("忽略的 txt 不会认领消失文件的旧记录", async () => {
    file("书/01.mp3", 1000);
    file("书/02.mp3", 777);
    await boot();
    await scan();
    const st = statSync(join(media, "书/02.mp3"));
    const old = ctx.db.select().from(libraryFiles).where(eq(libraryFiles.relPath, "书/02.mp3")).get()!;
    rmSync(join(media, "书/02.mp3"));
    file("书/说明.txt", 777);
    utimesSync(join(media, "书/说明.txt"), st.atime, st.mtime);
    expect(await scan()).toMatchObject({ moved: 0, added: 0, removed: 1 });
    expect(ctx.db.select().from(libraryFiles).where(eq(libraryFiles.id, old.id)).get()).toMatchObject({ relPath: "书/02.mp3" });
  });

  test("磁盘没挂上、挂载点里只剩 txt 和字幕：先不删，等确认", async () => {
    file("书/01.mp3", 1000);
    await boot();
    await scan();
    rmSync(join(media, "书"), { recursive: true });
    file("请先挂载磁盘.txt", 20);
    file("a.srt", 20);
    expect(await scan()).toMatchObject({ status: "held" });
    expect((await works()).map((w) => w.title)).toEqual(["书"]);
    await scan(undefined, { confirmDeletions: true });
    expect((await works()).map((w) => w.title)).toEqual(["请先挂载磁盘"]);
  });

  test("只有 docx、txt 的媒体库照常工作", async () => {
    file("小说/第1章.txt", 10);
    file("小说/第2章.txt", 11);
    file("报告.docx", 12);
    await boot();
    expect(await scan()).toMatchObject({ status: "idle", works: 2, files: 3 });
    expect(await scan()).toMatchObject({ status: "idle", added: 0, removed: 0 });
    expect((await detail("小说")).kind).toBe("ebook");
    rmSync(join(media, "报告.docx"));
    expect(await scan()).toMatchObject({ status: "idle", removed: 1 });
  });
});

describe("发送", () => {
  const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);
  test("Content-Type：确定是 UTF-8 / UTF-16 才标 charset，GBK 不标", async () => {
    const at = async (name: string, content: string | Uint8Array, mime = "text/plain") => {
      file(name, content);
      return withCharset(mime, join(media, name));
    };
    expect(await at("a.txt", "中文")).toBe("text/plain; charset=utf-8");
    expect(await at("b.txt", new Uint8Array([0xff, 0xfe, 0x2d, 0x4e]))).toBe("text/plain; charset=utf-16");
    expect(await at("c.txt", gbk)).toBe("text/plain");
    expect(await at("d.txt", "")).toBe("text/plain; charset=utf-8");
    // 取样切在一个字中间也认得出；开头全是英文、后面还有的不下结论
    expect(await at("e.txt", "a" + "中".repeat(40_000))).toBe("text/plain; charset=utf-8");
    expect(await at("f.txt", "a".repeat(100_000))).toBe("text/plain");
    expect(await at("g.vtt", "WEBVTT", "text/vtt")).toBe("text/vtt; charset=utf-8");
    expect(await at("h.mp3", "x", "audio/mpeg")).toBe("audio/mpeg");
  });

  test("接口：docx、txt、字幕的类型", async () => {
    file("书/01.mp3", 1000);
    file("书/01.docx", 10);
    file("书/01.txt", gbk);
    file("书/01.srt", "1\n00:00:01,000 --> 00:00:02,000\n你好\n");
    await boot();
    await scan();
    const types: Record<string, string | null> = {};
    for (const a of (await detail("书")).episodes[0].assets) types[a.fileName] = (await app.request(`${BASE}${a.streamUrl}`)).headers.get("content-type");
    expect(types).toEqual({
      "01.mp3": "audio/mpeg",
      "01.docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "01.txt": "text/plain",
      "01.srt": "application/x-subrip; charset=utf-8",
    });
  });

  test("后台上传：docx、txt 可以当主资源，字幕总是附件", async () => {
    await boot();
    const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
    const post = (path: string, body: object) => json(admin(path, { method: "POST", body: JSON.stringify(body) }));
    const w = await post("/works", { title: "书", kind: "ebook" });
    for (const [name, role] of [["a.docx", "primary"], ["a.txt", "primary"], ["a.srt", "attachment"]] as const) {
      const ep = (await post(`/works/${w.id}/episodes`, { title: name })).episodes.at(-1);
      const r = await json(admin(`/episodes/${ep.id}/assets?fileName=${name}`, { method: "PUT", body: "x" }));
      expect(r.episodes.at(-1).assets[0].role).toBe(role);
    }
    expect(ctx.db.select().from(assets).innerJoin(episodes, eq(episodes.id, assets.episodeId)).all().length).toBe(3);
  });
});

test("网页里读 txt：UTF-8（带不带 BOM）、UTF-16、GB18030", () => {
  expect(decodeText(new TextEncoder().encode("中文"))).toBe("中文");
  expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe("a");
  expect(decodeText(new Uint8Array([0xff, 0xfe, 0x2d, 0x4e]))).toBe("中");
  expect(decodeText(new Uint8Array([0xfe, 0xff, 0x4e, 0x2d]))).toBe("中");
  expect(decodeText(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]))).toBe("中文");
});
