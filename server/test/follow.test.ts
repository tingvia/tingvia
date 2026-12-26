import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { loadConfig } from "../src/config";
import { createContext } from "../src/context";
import { bookContents, followFiles, followJobs, works } from "../src/db/schema";
import { msg } from "../src/i18n";
import { listenError } from "../src/follow/recognizer";
import { FakeRecognizer, makeSentences } from "./follow-fixtures";
import { call, harness, type Harness } from "./mcp-fixtures";
import { FakeSynth, makeEpub } from "./tts-fixtures";

// 「文字跟着录音走」：排队、断点续做、自动重做、给客户端的数据、后台接口和 Agent 工具。听写用假的

let h: Harness;
let fake: FakeRecognizer;

const CHAPTERS = [0, 1, 2].map((i) => makeSentences(20, 100 + i));
const epub = (chapters = CHAPTERS, language = "zh-CN") =>
  makeEpub(chapters.map((c, i) => ({ file: `ch${i + 1}.xhtml`, title: `第${"一二三"[i]}章`, body: c.map((s) => `<p>${s}</p>`).join("") })), { language });

beforeEach(async () => {
  h = await harness();
  setup();
});
afterEach(async () => {
  await h.ctx.tts.stop();
  rmSync(h.root, { recursive: true, force: true });
});
function setup() {
  fake = new FakeRecognizer();
  h.ctx.follow.recognizer = fake;
  h.ctx.tts.ffmpeg = () => "ffmpeg";
}

/** 两个录音：第一个是片头 + 第一章 + 第二章前半，第二个是第二章后半 + 第三章 */
async function book(title = "长夜") {
  h.file(`${title}/01.mp3`, [...makeSentences(3, 900), ...CHAPTERS[0]!, ...CHAPTERS[1]!.slice(0, 10)].join("\n"));
  h.file(`${title}/02.mp3`, [...CHAPTERS[1]!.slice(10), ...CHAPTERS[2]!].join("\n"));
  h.file(`${title}/${title}.epub`, epub());
  await h.scan();
  return (await h.byTitle(title)).id as string;
}
const follow = (id: string, init?: RequestInit, sub = "") => h.adminJson(`/works/${id}/follow${sub}`, init);
const start = async (id: string) => {
  const r = await h.admin(`/works/${id}/follow`, { method: "POST" });
  expect(r.status).toBe(200);
  await h.ctx.tts.idle();
};
const audio = (d: any) => d.episodes.flatMap((e: any) => e.assets).filter((a: any) => a.mediaType === "audio");
const updatedAt = (id: string) => h.ctx.db.select({ at: works.updatedAt }).from(works).where(eq(works.id, id)).get()!.at;

describe("结果", () => {
  test("跨文件的章、片头；逐句时间、章节在哪几段、后台的状态", async () => {
    const id = await book();
    expect(await follow(id)).toMatchObject({ available: true, reason: null, status: "none", matched: null });
    const before = await h.client(`/works/${id}`);
    expect(before.contents.map((c: any) => c.recorded)).toEqual([[], [], []]);
    expect(audio(before).map((a: any) => a.timelineUrl)).toEqual([null, null]);
    h.ctx.db.update(works).set({ updatedAt: 1 }).where(eq(works.id, id)).run();

    await start(id);
    const s = await follow(id);
    expect(s).toMatchObject({ available: true, status: "done", etaSeconds: null, matched: 1, message: null });
    expect(s.model).toContain("Zipformer");
    expect(s.files.map((f: any) => [f.title, f.state, f.matched])).toEqual([["01", "done", 1], ["02", "done", 1]]);
    expect(updatedAt(id)).toBeGreaterThan(1);

    const d = await h.client(`/works/${id}`);
    const [one, two] = d.episodes.filter((e: any) => e.role === "item").map((e: any) => e.id);
    expect(d.contents.map((c: any) => c.recorded.map((r: any) => r.episodeId))).toEqual([[one], [one, two], [two]]);
    // 片头三句不算
    expect(d.contents[0].recorded[0].start).toBeGreaterThan(5);
    // 自己的录音：不写 text，不是 AI 合成；章的 episodeId、state 仍然只说转出来的
    expect(d.episodes.every((e: any) => e.text === null)).toBe(true);
    expect(audio(d).every((a: any) => a.aiGenerated === false && a.voice === null)).toBe(true);
    expect(d.contents.every((c: any) => c.episodeId === null && c.state === "none")).toBe(true);

    const url = audio(d)[0].timelineUrl;
    expect(url).toMatch(/^\/api\/v1\/assets\/[^/]+\/timeline\?v=[0-9a-f]{12}$/);
    const res = await h.app.request(`http://x${url}`);
    expect(res.headers.get("cache-control")).toBe("no-cache");
    const t: any = await res.json();
    expect(t).toMatchObject({ version: 1, format: "epub", language: "zh" });
    expect(t.segments).toHaveLength(30);
    expect(t.segments[0]).toMatchObject({ text: CHAPTERS[0]![0], locator: { href: "OEBPS/ch1.xhtml", text: { highlight: CHAPTERS[0]![0] } }, words: [] });
    expect(t.segments[29].locator.href).toBe("OEBPS/ch2.xhtml");
    expect((await h.app.request(`http://x${url}`, { headers: { "if-none-match": res.headers.get("etag")! } })).status).toBe(304);
    // v 不对也给最新的
    expect((await h.app.request(`http://x${url.replace(/v=.*/, "v=old")}`)).status).toBe(200);
  });

  test("不是这本书的录音不启用；坏的录音不耽误别的，点继续再试一次", async () => {
    h.file("长夜/01.mp3", CHAPTERS[0]!.join("\n"));
    h.file("长夜/02.mp3", makeSentences(20, 4321).join("\n"));
    h.file("长夜/03.mp3", `${CHAPTERS[1]![0]}\n!坏了`);
    h.file("长夜/长夜.epub", epub());
    await h.scan();
    const id = (await h.byTitle("长夜")).id;
    await start(id);
    const s = await follow(id, { headers: { "accept-language": "zh" } });
    expect(s.status).toBe("done");
    expect(s.files.map((f: any) => [f.state, f.message])).toEqual([["done", null], ["mismatch", "这个录音和电子书对不上，没有启用"], ["error", "这个录音文件打不开，可能已经损坏"]]);
    expect(audio(await h.client(`/works/${id}`)).map((a: any) => a.timelineUrl != null)).toEqual([true, false, false]);
    fake.calls = [];
    await start(id);
    expect(fake.calls.map((c) => c.path.slice(-6))).toEqual(["03.mp3"]);
  });

  test("录音听不了：几种常见原因分开说，ffmpeg 的原文和路径只进日志", async () => {
    const path = "/Volumes/书 库/长夜/03.mp3";
    const cases: [string, number, string][] = [
      [`[in#0 @ 0x1] Error opening input: No such file or directory\nError opening input file ${path}.`, 0, "找不到这个录音文件，可能移走了，或者磁盘没有连上"],
      [`Error opening input file ${path}.\nError opening input files: Permission denied`, 0, "服务端没有权限读这个录音文件"],
      ["Stream map '' matches no streams.", 0, "这个文件里没有声音"],
      ["Failed to set value '0:a:0' for option 'map': Invalid argument", 0, "这个文件里没有声音"],
      ["[ist#0:0/none @ 0x1] Decoding requested, but no decoder found for: none", 0, "服务端不支持这个录音的格式"],
      [`[mp3 @ 0x1] ${path}: Input/output error`, 0, "这个录音读到一半断了，文件可能不完整，或者磁盘断开了"],
      ["Conversion failed!", 80, "这个录音读到一半断了，文件可能不完整，或者磁盘断开了"],
      [`Error opening input file ${path}.\nError opening input files: Invalid data found when processing input`, 0, "这个录音文件打不开，可能已经损坏"],
    ];
    for (const [detail, heard, text] of cases) {
      const e = listenError(detail, path, heard);
      expect(e.msg.render("zh")).toBe(text);
      expect(e.msg.render("en")).toMatch(/^[\x20-\x7e]+$/);
      expect(e.message).not.toContain("/Volumes");
    }
    h.file("长夜/01.mp3", `${CHAPTERS[0]!.join("\n")}\n!坏了`);
    h.file("长夜/长夜.epub", epub());
    await h.scan();
    const id = (await h.byTitle("长夜")).id;
    await start(id);
    const { token } = await h.connect(["convert"]);
    const agent = JSON.stringify(await call(h, token, "follow_along_status", { work_id: id }));
    expect(agent).toContain("This recording can't be opened. It may be damaged");
    expect(agent).not.toContain("Invalid data");
  });

  test("同一集的视频和音频共用一份结果，只听一遍", async () => {
    const said = CHAPTERS[0]!.join("\n");
    h.file("长夜/01.mp4", said);
    h.file("长夜/01.mp3", said);
    h.file("长夜/长夜.epub", epub());
    await h.scan();
    const id = (await h.byTitle("长夜")).id;
    await start(id);
    expect(fake.calls).toHaveLength(1);
    const d = await h.client(`/works/${id}`);
    const media = d.episodes.flatMap((e: any) => e.assets).filter((a: any) => /audio|video/.test(a.mediaType));
    expect(media).toHaveLength(2);
    for (const a of media) expect((await h.app.request(`http://x${a.timelineUrl}`)).status).toBe(200);
    expect(d.contents[0].recorded).toHaveLength(1);
  });
});

describe("不能做的", () => {
  test("说明原因；开始时报同样的错", async () => {
    h.file("只有录音/01.mp3", "你好。");
    h.file("只有书/书.epub", epub());
    h.file("法语/01.mp3", "Bonjour.");
    h.file("法语/法语.epub", epub([Array(30).fill("Il était une fois une petite fille qui vivait dans la forêt.")], "fr"));
    await h.scan();
    const reason = async (title: string) => {
      const id = (await h.byTitle(title)).id;
      const s = await follow(id);
      expect(s).toMatchObject({ available: false, status: "none", files: [] });
      expect(s.message).toBeTruthy();
      const r = await h.admin(`/works/${id}/follow`, { method: "POST" });
      expect(r.status).toBe(409);
      expect(((await r.json()) as any).error.code).toBe(s.reason);
      return s.reason;
    };
    expect(await reason("只有录音")).toBe("no_ebook");
    expect(await reason("只有书")).toBe("no_audio");
    expect(await reason("法语")).toBe("language");
    const id = await book();
    fake.blocked = msg("内存不够：「文字跟着录音走」要求至少 2 GB 内存");
    expect(await follow(id)).toMatchObject({ available: false, reason: "unsupported" });
    expect((await h.admin("/works/nope/follow")).status).toBe(404);
  });
});

describe("变了就重做", () => {
  test("录音换了：只重听那一个；地址、updatedAt 跟着变，做完之前不给旧的", async () => {
    const id = await book();
    await start(id);
    const [a1, a2] = audio(await h.client(`/works/${id}`)).map((a: any) => a.timelineUrl);
    h.ctx.db.update(works).set({ updatedAt: 1 }).where(eq(works.id, id)).run();
    fake.calls = [];
    fake.holdAfter = 5;
    h.file("长夜/02.mp3", [...makeSentences(2, 31), ...CHAPTERS[1]!.slice(10), ...CHAPTERS[2]!].join("\n"));
    await h.scan();
    await fake.held.promise;
    expect(audio(await h.client(`/works/${id}`)).map((a: any) => a.timelineUrl)).toEqual([a1, null]);
    expect(await follow(id)).toMatchObject({ status: "running", files: [{ state: "done" }, { state: "running" }] });
    fake.release();
    await h.ctx.tts.idle();
    expect(fake.calls.map((c) => c.path.slice(-6))).toEqual(["02.mp3"]);
    const [b1, b2] = audio(await h.client(`/works/${id}`)).map((a: any) => a.timelineUrl);
    expect(b1).toBe(a1);
    expect(b2).not.toBe(a2);
    expect(b2).toContain("?v=");
    expect(updatedAt(id)).toBeGreaterThan(1);
  });

  test("电子书换了：不用重新听，重新对一遍，地址也变", async () => {
    const id = await book();
    await start(id);
    const old = audio(await h.client(`/works/${id}`)).map((a: any) => a.timelineUrl);
    h.ctx.db.update(works).set({ updatedAt: 1 }).where(eq(works.id, id)).run();
    fake.calls = [];
    h.file("长夜/长夜.epub", epub([[...makeSentences(5, 77), ...CHAPTERS[0]!.slice(3)], CHAPTERS[1]!, CHAPTERS[2]!.slice(0, 5)]));
    await h.scan();
    await h.ctx.tts.idle();
    expect(fake.calls).toEqual([]);
    const now = audio(await h.client(`/works/${id}`)).map((a: any) => a.timelineUrl);
    expect(now[0]).not.toBe(old[0]);
    expect(now[1]).not.toBe(old[1]);
    expect(updatedAt(id)).toBeGreaterThan(1);
    expect((await follow(id)).status).toBe("done");
  });

  test("服务端升级后分章、断句规则变了：启动时自动重新对，不重听；做完之前不给旧的", async () => {
    const id = await book();
    await start(id);
    const before = await h.client(`/works/${id}`);
    const doc = h.ctx.db.select().from(bookContents).get()!;
    // 装作结果是上一个版本留下的：版本号旧、第一章的编号和断句都不一样
    const old = (k: string) => k.replace(/^\d+:/, "0:");
    h.ctx.db.update(bookContents).set({ key: old(doc.key), chapters: doc.chapters!.slice(1) }).run();
    for (const f of h.ctx.db.select().from(followFiles).all())
      h.ctx.db.update(followFiles).set({ textKey: f.textKey!.replace(doc.key, old(doc.key)), version: "old", spans: [{ chapter: 2, start: 0, end: 1 }] }).where(eq(followFiles.assetId, f.assetId)).run();
    h.ctx.db.update(works).set({ updatedAt: 1 }).where(eq(works.id, id)).run();
    fake.calls = [];

    const stale = await h.client(`/works/${id}`);
    expect(stale.contents.map((c: any) => c.recorded)).toEqual([[], [], []]);
    expect(audio(stale).map((a: any) => a.timelineUrl)).toEqual([null, null]);
    h.ctx.follow.start();
    await h.ctx.tts.idle();
    h.ctx.follow.stop();
    expect(fake.calls).toEqual([]);
    const now = await h.client(`/works/${id}`);
    expect(now.contents).toEqual(before.contents);
    expect(audio(now).map((a: any) => a.timelineUrl)).toEqual(audio(before).map((a: any) => a.timelineUrl));
    expect(updatedAt(id)).toBeGreaterThan(1);
  });

  test("加了新的一集：只做新的；没做过的作品不会自己开始", async () => {
    const id = await book();
    await start(id);
    fake.calls = [];
    h.file("长夜/03.mp3", CHAPTERS[2]!.join("\n"));
    await book("没点过");
    await h.ctx.tts.idle();
    expect(fake.calls.map((c) => c.path.slice(-9))).toEqual(["长夜/03.mp3"]);
    expect((await follow(id)).files).toHaveLength(3);
  });

  test("没有变化时扫描、改别的作品都不会重做", async () => {
    const id = await book();
    await start(id);
    fake.calls = [];
    const at = updatedAt(id);
    await h.scan();
    await h.post("/works", { title: "别的" });
    await h.ctx.tts.idle();
    expect(fake.calls).toEqual([]);
    expect(updatedAt(id)).toBe(at);
  });

  test("配对的电子书：取消配对就没有了；隐藏作品后拿不到逐句时间", async () => {
    h.file("有声/01.mp3", CHAPTERS[0]!.join("\n"));
    h.file("电子/电子.epub", epub());
    await h.scan();
    const [a, b] = [(await h.byTitle("有声")).id, (await h.byTitle("电子")).id];
    expect((await follow(a)).reason).toBe("no_ebook");
    const { token } = await h.connect();
    const { batch_id } = await call(h, token, "start_batch", { title: "配对" });
    await call(h, token, "pair_ebook", { batch_id, work_id: a, ebook_work_id: b });
    expect((await follow(b)).reason).toBe("no_audio");
    await start(a);
    const d = await h.client(`/works/${a}`);
    expect(d.contents[0].recorded).toHaveLength(1);
    const url = `http://x${audio(d)[0].timelineUrl}`;
    expect((await h.app.request(url)).status).toBe(200);

    await call(h, token, "unpair_ebook", { batch_id, work_id: a });
    expect(audio(await h.client(`/works/${a}`))[0].timelineUrl).toBeNull();
    expect((await h.app.request(url)).status).toBe(404);
    expect(await follow(a)).toMatchObject({ available: false, reason: "no_ebook", status: "none" });

    // 配回来：还是那份结果，不用重做
    fake.calls = [];
    await call(h, token, "pair_ebook", { batch_id, work_id: a, ebook_work_id: b });
    expect((await h.app.request(url)).status).toBe(200);
    expect((await h.admin(`/works/${a}`, { method: "DELETE" })).status).toBeLessThan(300);
    expect((await h.app.request(url)).status).toBe(404);
    expect(fake.calls).toEqual([]);
  });
});

describe("队列", () => {
  test("暂停、继续：从听到的地方接着，不从头来", async () => {
    const id = await book();
    fake.holdAfter = 8;
    await h.admin(`/works/${id}/follow`, { method: "POST" });
    await fake.held.promise;
    expect(await follow(id)).toMatchObject({ status: "running", files: [{ state: "running" }, { state: "waiting" }] });
    expect(await follow(id, { method: "POST" }, "/pause")).toMatchObject({ status: "paused", files: [{ state: "waiting" }, { state: "waiting" }] });
    // 暂停时有变化也不动
    await h.scan();
    expect((await follow(id)).status).toBe("paused");
    fake.release();
    await start(id);
    expect(fake.calls[0]!.from).toBe(0);
    expect(fake.calls[1]!.from).toBeGreaterThan(10);
    const s = await follow(id);
    expect(s).toMatchObject({ status: "done", matched: 1 });
    expect(h.ctx.db.select().from(followFiles).all().map((f) => f.matchedSentences)).toEqual([30, 30]);
  });

  test("服务端重启：接着做", async () => {
    const id = await book();
    fake.holdAfter = 8;
    await h.admin(`/works/${id}/follow`, { method: "POST" });
    await fake.held.promise;
    await h.ctx.tts.stop();
    expect(h.ctx.db.select().from(followJobs).get()!.status).toBe("running");

    const ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: join(h.root, "data"), TINGVIA_ADMIN_PASSWORD: "test-password-123", TINGVIA_LIBRARIES: h.media }), () => {});
    const again = new FakeRecognizer();
    ctx.follow.recognizer = again;
    ctx.tts.ffmpeg = () => "ffmpeg";
    ctx.follow.start();
    ctx.tts.start();
    await ctx.tts.idle();
    expect(again.calls[0]!.from).toBeGreaterThan(10);
    expect(await ctx.follow.status(id, "en")).toMatchObject({ status: "done", matched: 1 });
    ctx.follow.stop();
    await ctx.tts.stop();
  });

  test("取消、删除：结果和文件都没了", async () => {
    const id = await book();
    await start(id);
    const dir = join(h.root, "data", "generated", "follow");
    expect(readdirSync(dir)).toHaveLength(4);
    h.ctx.db.update(works).set({ updatedAt: 1 }).where(eq(works.id, id)).run();
    expect(await follow(id, { method: "DELETE" })).toMatchObject({ available: true, status: "none", matched: null });
    expect(readdirSync(dir)).toEqual([]);
    expect(updatedAt(id)).toBeGreaterThan(1);
    expect(audio(await h.client(`/works/${id}`)).map((a: any) => a.timelineUrl)).toEqual([null, null]);
    // 正在做的时候取消
    fake.holdAfter = 3;
    await h.admin(`/works/${id}/follow`, { method: "POST" });
    await fake.held.promise;
    expect((await follow(id, { method: "DELETE" })).status).toBe("none");
    await h.ctx.tts.idle();
    expect(h.ctx.db.select().from(followFiles).all()).toEqual([]);
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
  });

  test("和这台服务器自己转有声书排一个队，同一时间只跑一个", async () => {
    const id = await book();
    h.file("要转的/要转的.epub", epub([CHAPTERS[0]!.slice(0, 3)]));
    await h.scan();
    const synth = new FakeSynth();
    h.ctx.tts.synthFactory = () => synth;
    h.ctx.tts.builtin.status = () => ({ unsupported: null, state: "ready", downloadedBytes: 0, totalBytes: 0 });
    fake.holdAfter = 5;
    await h.admin(`/works/${id}/follow`, { method: "POST" });
    await fake.held.promise;
    const doc = (await h.client(`/works/${(await h.byTitle("要转的")).id}`)).episodes[0].assets[0].id;
    const job = await h.ctx.tts.create(doc, h.ctx.tts.builtinSource(), "zf_001");
    await Bun.sleep(30);
    expect(h.ctx.tts.get(job.id)!.status).toBe("queued");
    // 「有声版」页说得出为什么在等
    const page = await h.adminJson("/tts/jobs");
    expect(page.follow).toMatchObject([{ workId: id, workTitle: "长夜", status: "running", etaSeconds: null }]);
    expect(page.follow[0].queuedAt < page.items.find((j: any) => j.id === job.id).createdAt).toBe(true);
    expect(synth.calls).toEqual([]);
    fake.release();
    await h.ctx.tts.idle();
    expect((await follow(id)).status).toBe("done");
    expect(h.ctx.tts.get(job.id)!.status).not.toBe("queued");
    expect((await h.adminJson("/tts/jobs")).follow).toEqual([]);
  });
});

describe("Agent", () => {
  test("开始、看进度；没有 convert 权限不行；电子书已经配走的说清楚用哪部", async () => {
    const id = await book();
    const { token } = await h.connect(["convert"]);
    expect(await call(h, token, "follow_along_status", { work_id: id })).toMatchObject({ title: "长夜", available: true, status: "none" });
    expect(await call(h, token, "start_follow_along", { work_id: id })).toMatchObject({ work_id: id, title: "长夜" });
    await h.ctx.tts.idle();
    const s = await call(h, token, "follow_along_status", { work_id: id });
    expect(s).toMatchObject({ status: "done", matched: 1, progress_percent: 100 });
    expect(JSON.stringify(s)).not.toContain(h.root);
    const view = await h.connect(["organize"]);
    await expect(call(h, view.token, "start_follow_along", { work_id: id })).rejects.toThrow('"convert" permission');
    h.file("只有录音/01.mp3", "你好。");
    await h.scan();
    await expect(call(h, token, "start_follow_along", { work_id: (await h.byTitle("只有录音")).id })).rejects.toThrow("pair_ebook");
    // 文件名和某一集一样的电子书只算那一集的：告诉 Agent 先看它是不是整部的书，不要直接改
    h.file("带文稿/01.mp3", "你好。");
    h.file("带文稿/02.mp3", "你好。");
    h.file("带文稿/02.epub", epub());
    await h.scan();
    await expect(call(h, token, "start_follow_along", { work_id: (await h.byTitle("带文稿")).id })).rejects.toThrow("belongs to one episode");
  });
});
