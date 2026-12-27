import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assets, ttsJobs } from "../src/db/schema";
import { writeAll } from "../src/lib/files";
import { memoryLimit } from "../src/lib/memory";
import { chapterIds } from "../src/tts/attach";
import { pcmFromWav, SAMPLE_RATE, wav } from "../src/tts/audio";
import { BuiltinTts } from "../src/tts/builtin";
import { BASE, call, harness, type Harness } from "./mcp-fixtures";
import { FakeSynth, makeEpub, SAMPLE_CHAPTERS } from "./tts-fixtures";

// 转有声书时的意外：断电、磁盘满、坏音频、数据库写不进、同时点两下、书换了版本、加密和外语的书

const withFfmpeg = test.skipIf(!Bun.which("ffmpeg"));
let h: Harness;
let synth: FakeSynth;
beforeEach(async () => {
  h = await harness();
  synth = new FakeSynth();
  h.ctx.tts.synthFactory = () => synth;
  h.ctx.tts.retryDelayMs = 1;
  h.ctx.tts.saveSources([{ id: "s", name: "s", kind: "worker", baseUrl: "http://x", apiKey: null, model: null, voice: "fake-zh", createdAt: 0 }]);
});
afterEach(async () => {
  await h.ctx.tts.stop();
  rmSync(h.root, { recursive: true, force: true });
});

const put = async (title: string, epub: Uint8Array): Promise<{ work: string; asset: string }> => {
  h.file(`${title}/${title}.epub`, epub);
  await h.scan();
  const work = (await h.byTitle(title)).id;
  return { work, asset: (await h.adminJson(`/works/${work}`)).ebook.assetId };
};
const book = (title = "雨夜") => put(title, makeEpub(SAMPLE_CHAPTERS, { title }));
const start = (asset: string) => h.post("/tts/jobs", { assetId: asset, sourceId: "s", voice: "fake-zh" });
const row = (id: string) => h.ctx.tts.get(id)!;
const generated = async (work: string): Promise<[string, string][]> => (await h.adminJson(`/works/${work}`)).episodes.filter((e: any) => e.origin === "generated").map((e: any) => [e.title, e.id]);
async function until(ok: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; !ok(); await Bun.sleep(5)) if (Date.now() > end) throw new Error("等太久了");
}
function tone(text: string) {
  const pcm = Int16Array.from({ length: Math.round(Math.max(0.3, text.length * 0.05) * SAMPLE_RATE) }, (_, i) => Math.sin(i * 0.05) * 6000);
  return new Uint8Array(wav(new Uint8Array(pcm.buffer)));
}

describe("电脑交回的坏音频", () => {
  test("只有半个文件头的 WAV：不抛错", () => {
    expect(pcmFromWav(wav(new Uint8Array(100)).slice(0, 22))).toBeNull();
  });

  withFfmpeg("说明原因退回，这句再发一次，不会一直等着", async () => {
    const c = await h.post("/tts/computers", { name: "m" });
    const api = (path: string, init: RequestInit) => h.app.request(`${BASE}/api/worker/v1${path}`, { ...init, headers: { authorization: `Bearer ${c.token}` } });
    const send = (path: string, body: unknown = {}) => api(path, { method: "POST", body: JSON.stringify(body) });
    await send("/hello", { voices: [{ id: "lin", name: "林", language: "zh" }] });
    const { asset } = await book();
    const j = await h.post("/tts/jobs", { assetId: asset, sourceId: c.computer.id, voice: "lin" });
    const next = async (): Promise<any> => {
      const r = await send("/next", { wait: 1, max: 1 });
      return r.status === 204 ? null : ((await r.json()) as any).sentences[0];
    };
    const first = await next();
    const bad = () => api(`/sentences/${first.id}`, { method: "PUT", body: wav(new Uint8Array(100)).slice(0, 22) as Uint8Array<ArrayBuffer> });
    // 同时交两份：第二份还不知道第一份收不收，不能说收下了
    const statuses = (await Promise.all([bad(), bad()])).map((r) => r.status).sort();
    expect(statuses).toEqual([422, 429]);
    while (row(j.id).status !== "done") {
      const s = await next();
      if (s) expect((await api(`/sentences/${s.id}`, { method: "PUT", body: tone(s.text) })).status).toBe(200);
      else if (row(j.id).status === "error") throw new Error(row(j.id).error!);
    }
  });
});

describe("断电、磁盘满", () => {
  withFfmpeg("写坏的句子重新合成，好的不重做", async () => {
    const { asset } = await book();
    h.ctx.tts.concurrency = 1;
    synth.failWith = (n) => (n >= 4 ? new Error("stop") : null);
    h.ctx.tts.retries = 0;
    const j = await start(asset);
    await h.ctx.tts.idle();
    expect(row(j.id).status).toBe("error");
    const dir = join(h.ctx.tts.dir(row(j.id)), "work", "0");
    expect(readdirSync(dir).sort()).toEqual(["0.json", "0.pcm", "1.json", "1.pcm", "2.json", "2.pcm", "3.json", "3.pcm"]);
    writeFileSync(join(dir, "0.json"), "");
    truncateSync(join(dir, "1.pcm"), 100);
    synth.failWith = null;
    synth.calls = [];
    h.ctx.tts.resume(j.id);
    await h.ctx.tts.idle();
    expect(row(j.id)).toMatchObject({ status: "done", error: null });
    // 9 句里第 3、4 句是好的
    expect(synth.calls).toHaveLength(7);
    expect(synth.calls.slice(0, 2)).toEqual(["第一章 雨夜", "那天晚上下着雨。"]);
  });

  test("写不全就抛错，不留半截文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tingvia-files-"));
    const path = join(dir, "x");
    await writeAll(path, [new Uint8Array([1, 2]), "ab"]);
    expect([...(await Bun.file(path).bytes())]).toEqual([1, 2, 97, 98]);
    const broken = function* () {
      yield "a";
      throw new Error("ENOSPC");
    };
    await expect(writeAll(path, broken())).rejects.toThrow("ENOSPC");
    expect(existsSync(path)).toBe(false);
    rmSync(dir, { recursive: true });
  });

  withFfmpeg("数据库写不进：不空转，恢复后自己接着做", async () => {
    const a = await book();
    const b = await book("晴天");
    const { tts } = h.ctx;
    const logs: string[] = [];
    (tts as any).opts.log = (m: string) => logs.push(m);
    tts.restMs = 100;
    tts.watchMs = 20;
    synth.delayMs = 10;
    const jobs = [await start(a.asset), await start(b.asset)];
    const real = (tts as any).update;
    (tts as any).update = () => {
      throw new Error("database or disk is full");
    };
    tts.start();
    await until(() => logs.length > 0);
    logs.length = 0;
    await Bun.sleep(400);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.length).toBeLessThan(10);
    (tts as any).update = real;
    await until(() => jobs.every((j) => row(j.id).status === "done"), 10_000);
  });

  test("和这台服务器排一个队的另一种活也一样", async () => {
    const { tts } = h.ctx;
    let runs = 0;
    tts.restMs = 50;
    tts.watchMs = 10;
    tts.localWork = {
      next: () => (runs < 3 ? { id: "x", createdAt: 1 } : null),
      run: async () => {
        runs++;
        throw new Error("database or disk is full");
      },
    };
    tts.start();
    await Bun.sleep(30);
    expect(runs).toBe(1);
    await until(() => runs === 3);
  });
});

describe("重试", () => {
  withFfmpeg("解不开的、空的音频再要一次", async () => {
    const { asset } = await book();
    const real = synth.synthesize.bind(synth);
    let n = 0;
    synth.synthesize = async (r, s) => {
      const x = await real(r, s);
      n++;
      return n === 2 ? { audio: new Uint8Array([1, 2, 3, 4]) } : n === 4 ? { audio: wav(new Uint8Array(0)) } : x;
    };
    const j = await start(asset);
    await h.ctx.tts.idle();
    expect(row(j.id)).toMatchObject({ status: "done", error: null });
    expect(n).toBe(11);
  });

  withFfmpeg("等着重试时暂停：马上停", async () => {
    const { asset } = await book();
    h.ctx.tts.retryDelayMs = 60_000;
    synth.failWith = () => new Error("busy");
    const j = await start(asset);
    await until(() => synth.calls.length >= 2);
    await Bun.sleep(20);
    const began = Date.now();
    await h.post(`/tts/jobs/${j.id}/pause`);
    expect(Date.now() - began).toBeLessThan(2000);
    expect(row(j.id).status).toBe("paused");
  });

  test("内置语音：刚中止下载又马上要，重新下，不跟着上一次失败", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tingvia-ensure-"));
    const b = new BuiltinTts(dir, "x");
    let downloads = 0;
    let active = 0;
    (b as any).download = async (p: { abort: AbortController }) => {
      expect(++active).toBe(1);
      const mine = ++downloads;
      await Bun.sleep(30);
      active--;
      if (mine === 1) p.abort.signal.throwIfAborted();
    };
    (b as any).unsupported = () => null;
    const stop = new AbortController();
    const first = b.ensure(stop.signal);
    stop.abort(new Error("暂停"));
    await expect(first).rejects.toThrow("暂停");
    await b.ensure();
    expect(downloads).toBe(2);
    rmSync(dir, { recursive: true, force: true });
  });
});

withFfmpeg("同时点两下、Agent 同时来：只排一本", async () => {
  const { work, asset } = await book();
  synth.delayMs = 50;
  const agent = await h.connect(["convert"]);
  const post = async () => (await h.admin("/tts/jobs", { method: "POST", body: JSON.stringify({ assetId: asset, sourceId: "s", voice: "fake-zh" }) })).status;
  const [a, b, c] = await Promise.all([post(), post(), call(h, agent.token, "start_conversion", { work_id: work, source_id: "s" }).catch((e) => (e as Error).message)]);
  expect([a, b].sort()).toEqual([201, 409]);
  expect(c).toContain("already has a conversion in the queue");
  expect(h.ctx.tts.list()).toHaveLength(1);
});

test("文档删了 30 天以上：没转完的任务取消，中间文件删掉", async () => {
  const { asset } = await book();
  const dir = (id: string) => h.ctx.tts.dir(row(id));
  synth.failWith = () => new Error("stop");
  h.ctx.tts.retries = 0;
  const j = await start(asset);
  await h.ctx.tts.idle();
  const gone = (days: number) => h.ctx.db.update(assets).set({ deletedAt: Date.now() - days * 24 * 3600_000 }).where(eq(assets.id, asset)).run();
  const purge = () => (h.ctx.tts as any).purge();
  gone(29);
  await purge();
  expect(existsSync(dir(j.id))).toBe(true);
  gone(31);
  await purge();
  expect(row(j.id).status).toBe("cancelled");
  expect(existsSync(dir(j.id))).toBe(false);
  expect(h.ctx.db.select().from(ttsJobs).all()).toHaveLength(1);
});

describe("重新生成时每章沿用自己的集", () => {
  const p = (name: string) => `<p>${`${name}的正文，讲了很多事情，这里写长一点。`.repeat(6)}</p>`;
  /** 几章都在同一个文件里，靠目录的锚点分开 */
  const edition = (...names: string[]) =>
    makeEpub([{ file: "a.xhtml", title: "x", body: names.map((n, i) => `<h2 id="c${i}">${n}</h2>${p(n)}`).join("") }], {
      title: "书",
      toc: names.map((n, i) => `<li><a href="a.xhtml#c${i}">${n}</a></li>`).join(""),
    });

  withFfmpeg("新版前面多了一篇序：听到哪跟着原来那一章，序是新的；再换回去也认得", async () => {
    const convert = async (...names: string[]) => {
      const { work, asset } = await put("书", edition(...names));
      await start(asset);
      await h.ctx.tts.idle();
      return new Map(await generated(work));
    };
    const v1 = await convert("甲章", "乙章", "丙章");
    const v2 = await convert("新序言", "甲章", "乙章", "丙章");
    expect([...v2.keys()]).toEqual(["新序言", "甲章", "乙章", "丙章"]);
    for (const n of ["甲章", "乙章", "丙章"]) expect(v2.get(n)).toBe(v1.get(n)!);
    expect([...v1.values()]).not.toContain(v2.get("新序言")!);
    const v3 = await convert("甲章", "乙章", "丙章");
    expect([...v3]).toEqual([...v1]);
  });

  test("只改了标题的按位置认；标题重复的按先后；占着的不重复给", () => {
    const known = [
      { id: "A", chapter: 0, href: "x", title: "序" },
      { id: "B", chapter: 1, href: "x", title: "注" },
      { id: "C", chapter: 2, href: "x", title: "注" },
      { id: "D", chapter: 3, href: "y", title: "旧名" },
    ];
    const list = [{ href: "x", title: "新" }, { href: "x", title: "序" }, { href: "x", title: "注" }, { href: "y", title: "新名" }, { href: "x", title: "注" }];
    const ids = chapterIds("doc", list, known);
    expect(ids.slice(1)).toEqual(["A", "C", "D", "B"]);
    expect(known.map((k) => k.id)).not.toContain(ids[0]!);
    // 一章章挂上去，每次算出来的都一样
    expect(chapterIds("doc", list, [...known, { id: ids[0]!, chapter: 0, href: "x", title: "新" }], new Map([[0, ids[0]!]]))).toEqual(ids);
    // 没转过的书和以前算的一样，两本书不会撞
    const fresh = chapterIds("doc", list, []);
    expect(new Set([...fresh, ...chapterIds("other", list, [])]).size).toBe(10);
    // 算出来的正好被别的章占着
    const clash = chapterIds("doc", [{ href: "x", title: "新" }, { href: "x", title: "序" }], [{ id: fresh[0]!, chapter: 0, href: "x", title: "序" }]);
    expect(clash[1]).toBe(fresh[0]!);
    expect(clash[0]).not.toBe(fresh[0]!);
  });
});

describe("加密的书、外语的书", () => {
  const locked = (encrypted: string[]) => makeEpub(SAMPLE_CHAPTERS, { title: "锁", encrypted });
  const PROTECTED = "这本电子书有加密，打不开";

  test("正文加密：估算、建任务、MCP、文字跟着录音走都说有加密", async () => {
    const { work, asset } = await put("锁", locked(["OEBPS/font.otf", "OEBPS/ch2.xhtml"]));
    const zh = { headers: { "accept-language": "zh" } };
    const estimate = await h.admin(`/tts/estimate/${asset}`, zh);
    expect(estimate.status).toBe(422);
    expect(((await estimate.json()) as any).error).toEqual({ code: "encrypted", message: PROTECTED });
    const job = await h.admin("/tts/jobs", { method: "POST", body: JSON.stringify({ assetId: asset, sourceId: "s", voice: "fake-zh" }), ...zh });
    expect(job.status).toBe(422);
    expect(((await job.json()) as any).error.message).toBe(PROTECTED);
    const agent = await h.connect(["convert"]);
    if (Bun.which("ffmpeg")) {
      await expect(call(h, agent.token, "start_conversion", { work_id: work, source_id: "s" })).rejects.toThrow("protected (encrypted)");
      await expect(call(h, agent.token, "claim_conversion", { work_id: work, voice_id: "v" })).rejects.toThrow("protected (encrypted)");
    }
    expect(h.ctx.tts.list()).toEqual([]);

    h.file("录/01.mp3", "声音");
    h.file("录/录.epub", locked(["OEBPS/ch1.xhtml"]));
    await h.scan();
    const id = (await h.byTitle("录")).id;
    h.ctx.follow.recognizer = { ...h.ctx.follow.recognizer, unsupported: () => null } as never;
    expect(await h.adminJson(`/works/${id}/follow`, zh)).toMatchObject({ available: false, reason: "encrypted", message: PROTECTED });
  });

  test("只加密字体的照常读", async () => {
    const { asset } = await put("锁", locked(["OEBPS/font.otf"]));
    expect(await h.adminJson(`/tts/estimate/${asset}`)).toMatchObject({ chapters: 2, spoken: "zh" });
  });

  withFfmpeg("法文书：估算说不是中英文，Agent 收到提醒，照样能转", async () => {
    const fr = (title: string) => makeEpub([{ file: "a.xhtml", title: "Un", body: `<p>${"Il était une fois un petit prince qui habitait une planète. ".repeat(6)}</p>` }], { title, language: "fr" });
    const a = await put("prince", fr("prince"));
    const b = await put("rose", fr("rose"));
    const c = await book();
    expect(await h.adminJson(`/tts/estimate/${a.asset}`)).toMatchObject({ language: "en", spoken: null });
    const agent = await h.connect(["convert"]);
    expect(await call(h, agent.token, "start_conversion", { work_id: a.work, source_id: "s" })).toMatchObject({ language_note: expect.stringContaining("doesn't look like Chinese or English") });
    expect(await call(h, agent.token, "start_conversion", { work_id: c.work, source_id: "s" })).not.toHaveProperty("language_note");
    expect(await call(h, agent.token, "claim_conversion", { work_id: b.work, voice_id: "v" })).toHaveProperty("language_note");
  });
});

test("容器限了内存：按限额算；没限的、读不到的按整机", () => {
  const dir = mkdtempSync(join(tmpdir(), "tingvia-cgroup-"));
  expect(memoryLimit(8e9, dir)).toBe(8e9);
  writeFileSync(join(dir, "memory.max"), "max\n");
  expect(memoryLimit(8e9, dir)).toBe(8e9);
  writeFileSync(join(dir, "memory.max"), "1073741824\n");
  expect(memoryLimit(8e9, dir)).toBe(1073741824);
  rmSync(join(dir, "memory.max"));
  mkdirSync(join(dir, "memory"));
  writeFileSync(join(dir, "memory/memory.limit_in_bytes"), "9223372036854771712\n");
  expect(memoryLimit(8e9, dir)).toBe(8e9);
  writeFileSync(join(dir, "memory/memory.limit_in_bytes"), "536870912\n");
  expect(memoryLimit(8e9, dir)).toBe(536870912);
  rmSync(dir, { recursive: true });
});
