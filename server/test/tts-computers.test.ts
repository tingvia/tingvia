import { connectCommand } from "../src/tts/program";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { audioFormat, checkSpeech, decodeUpload, SAMPLE_RATE, silence, wav } from "../src/tts/audio";
import { listComputers } from "../src/tts/computers";
import { FakeSynth, makeEpub, SAMPLE_CHAPTERS } from "./tts-fixtures";
import { BASE, harness, type Harness } from "./mcp-fixtures";

// 电脑主动来领句子

const ffmpeg = Bun.which("ffmpeg");
const withFfmpeg = test.skipIf(!ffmpeg);
const VOICES = [
  { id: "anna", name: "Anna", language: "en", gender: "female" },
  { id: "lin", name: "林", language: "zh", gender: "female" },
];

/** 听得见的声音，长度按字数 */
function tone(text: string, secondsPerChar = 0.05): Uint8Array<ArrayBuffer> {
  const n = Math.round(Math.max(0.3, text.length * secondsPerChar) * SAMPLE_RATE);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) pcm[i] = Math.sin(i * 0.05) * 6000;
  return new Uint8Array(wav(new Uint8Array(pcm.buffer)));
}

let h: Harness;
beforeEach(async () => {
  h = await harness();
  // 后台按中文要文字
  const request = h.app.request;
  h.app.request = ((url: string, init: RequestInit = {}) => request(url, { ...init, headers: { "accept-language": "zh", ...(init.headers as Record<string, string>) } })) as typeof request;
  h.ctx.tts.retryDelayMs = 1;
  h.ctx.tts.arriveMs = 2000;
});
afterEach(async () => {
  await h.ctx.tts.stop();
  rmSync(h.root, { recursive: true, force: true });
});

const api = (token: string | null, path: string, init: RequestInit = {}) =>
  h.app.request(`${BASE}/api/worker/v1${path}`, { ...init, headers: { ...(token && { authorization: `Bearer ${token}` }), ...(init.headers as Record<string, string>) } });
const send = (token: string | null, path: string, body: unknown = {}) => api(token, path, { method: "POST", body: JSON.stringify(body) });
const put = (token: string | null, id: string, audio: Uint8Array<ArrayBuffer> | string, headers: Record<string, string> = {}) => api(token, `/sentences/${id}`, { method: "PUT", body: audio, headers });

async function add(name = "书房的 Mac", hello = true): Promise<{ id: string; token: string }> {
  const r = await h.post("/tts/computers", { name });
  if (hello) expect((await send(r.token, "/hello", { program: "test", version: "1", model: "Fake-TTS", voices: VOICES })).status).toBe(200);
  return { id: r.computer.id, token: r.token };
}
async function book(title = "雨夜", chapters = SAMPLE_CHAPTERS): Promise<{ work: any; asset: string }> {
  h.file(`${title}/${title}.epub`, makeEpub(chapters, { title }));
  await h.scan();
  const work = await h.adminJson(`/works/${(await h.byTitle(title)).id}`);
  return { work, asset: work.ebook.assetId };
}
const start = (asset: string, sourceId: string, more: object = { voice: "lin" }) => h.post("/tts/jobs", { assetId: asset, sourceId, ...more });
const job = async (id: string): Promise<any> => (await h.adminJson("/tts/jobs")).items.find((j: any) => j.id === id);
const next = async (token: string, body: object = { wait: 1 }): Promise<any> => {
  const r = await send(token, "/next", body);
  return r.status === 204 ? null : r.json();
};
async function until(ok: () => boolean | Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("等太久了");
    await Bun.sleep(10);
  }
}
/** 一直领、一直交，直到 limit 句或没有了；返回交过的句子 */
async function work(token: string, limit = Infinity): Promise<any[]> {
  const done: any[] = [];
  for (;;) {
    const r = await send(token, "/next", { wait: 1, max: 2 });
    if (r.status === 204) {
      if (r.headers.get("tingvia-idle")) return done;
      continue;
    }
    for (const s of ((await r.json()) as any).sentences) {
      if (done.length >= limit) return done;
      const res = await put(token, s.id, tone(s.text));
      expect(res.status).toBe(200);
      done.push(s);
    }
  }
}

describe("添加电脑", () => {
  test("令牌只给一次、库里只有哈希；改名、断开；没连上来过的不能选", async () => {
    const res = await h.admin("/tts/computers", { method: "POST", body: JSON.stringify({ name: " 书房的 Mac " }) });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const r = (await res.json()) as any;
    expect(r.token).toMatch(/^tvc_/);
    expect(r.computer).toMatchObject({ name: "书房的 Mac", online: false, lastSeenAt: null, voices: [], jobs: 0, currentJobId: null });
    expect(r.connect[0].command).toBe(connectCommand(r.connect[0].url, r.token));
    const list = await h.adminJson("/tts/computers");
    expect(JSON.stringify(list)).not.toContain(r.token);
    expect(list.connect[0].command).toContain("{token}");
    expect(JSON.stringify(listComputers(h.ctx.db))).not.toContain(r.token);

    const { asset } = await book();
    expect((await start(asset, r.computer.id)).error.code).toBe("computer_never_connected");
    await send(r.token, "/hello", { voices: VOICES, model: "M" });
    expect((await h.adminJson("/tts/sources")).computers[0]).toMatchObject({ id: r.computer.id, online: true, model: "M", voices: VOICES });
    expect((await h.adminJson(`/tts/sources/${r.computer.id}/voices`)).items).toEqual(VOICES);
    expect((await start(asset, r.computer.id, { voice: "nobody" })).error.code).toBe("invalid_request");
    // 不能当成「设置」里的来源改、删
    expect((await h.admin(`/tts/sources/${r.computer.id}`, { method: "DELETE" })).status).toBe(404);

    expect(await h.adminJson(`/tts/computers/${r.computer.id}`, { method: "PATCH", body: JSON.stringify({ name: "客厅" }) })).toMatchObject({ name: "客厅" });
    expect((await h.admin(`/tts/computers/${r.computer.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await h.adminJson("/tts/computers")).items).toEqual([]);
    expect((await send(r.token, "/hello")).status).toBe(401);
    expect((await h.admin(`/tts/computers/${r.computer.id}`, { method: "DELETE" })).status).toBe(404);
  });
});

describe("领句子、交声音", () => {
  withFfmpeg("一台电脑转完一本：编号固定、只给文字，逐句时间按交来的声音算，每句只要一次", async () => {
    const { asset, work: w } = await book();
    const mac = await add();
    const j = await start(asset, mac.id);
    expect(j).toMatchObject({ sourceKind: "computer", sourceName: "书房的 Mac", voiceName: "林", model: "Fake-TTS" });
    const first = await next(mac.token, { max: 3, wait: 2 });
    expect(first.job).toBe(j.id);
    expect(first.sentences.length).toBe(3);
    expect(first.sentences[0]).toEqual({ id: `${j.id}_0_0`, text: "第一章 雨夜", language: "zh", voice: "lin" });
    expect(Object.keys(first).sort()).toEqual(["job", "sentences"]);
    for (const s of first.sentences) expect(await (await put(mac.token, s.id, tone(s.text), { "tingvia-words": "[[0,0.1,0,1]]" })).json()).toEqual({ accepted: true });
    // 重复交：不出错，也不改结果
    expect(await (await put(mac.token, first.sentences[0].id, tone("x"))).json()).toMatchObject({ accepted: false });
    const rest = await work(mac.token);
    const ids = [...first.sentences, ...rest].map((s: any) => s.id);
    expect(new Set(ids).size).toBe(9);
    expect(ids.length).toBe(9);
    await h.ctx.tts.idle();
    expect(await job(j.id)).toMatchObject({ status: "done", doneChapters: 2, error: null });
    const detail = await h.client(`/works/${w.id}`);
    const audio = detail.episodes.find((e: any) => e.role === "item").assets[0];
    expect(audio).toMatchObject({ aiGenerated: true, voice: "林" });
    const timeline = await h.client(audio.timelineUrl.replace("/api/v1", ""));
    expect(timeline.segments[0].words).toEqual([[0, 0.1, 0, 1]]);
    expect(timeline.segments[0].end).toBeCloseTo(6 * 0.05, 2);
    expect((await h.adminJson("/tts/computers")).items[0]).toMatchObject({ jobs: 0, currentJobId: null });
  });

  withFfmpeg("FLAC、MP3、M4A（索引在末尾）都收；停顿、别的采样率也行", async () => {
    const src = tone("一二三四五六七八九十一二三四五六七八九十");
    for (const [ext, args] of [["flac", []], ["mp3", []], ["m4a", ["-c:a", "aac"]], ["wav", ["-ar", "44100", "-ac", "2", "-c:a", "pcm_f32le"]]] as const) {
      const out = join(h.root, `x.${ext}`);
      const p = Bun.spawn([ffmpeg!, "-loglevel", "error", "-y", "-i", "pipe:0", ...args, out], { stdin: src });
      expect(await p.exited).toBe(0);
      const bytes = readFileSync(out);
      const pcm = await decodeUpload(ffmpeg, bytes);
      expect(typeof pcm).not.toBe("string");
      expect((pcm as Uint8Array).length / 2 / SAMPLE_RATE).toBeCloseTo(1, 0);
      expect(checkSpeech(pcm as Uint8Array, "一二三四五")).toBeNull();
    }
  });

  withFfmpeg("坏的声音退回并说明原因：空的、不是音频、播放列表、全静音、太长、太短；一直坏就停下", async () => {
    const { asset } = await book();
    const mac = await add();
    // 一次只放一句：每次领到的都是同一句
    h.ctx.tts.remoteConcurrency = 1;
    const j = await start(asset, mac.id);
    const reasons: string[] = [];
    // 一句最多试 1 + 3 次
    const bad = [new Uint8Array(0), "#EXTM3U\nfile:///etc/passwd\n", new Uint8Array(wav(silence(1))), tone("x".repeat(3000))];
    for (const b of bad) {
      const s = (await next(mac.token, { max: 1, wait: 3 })).sentences[0];
      expect(s.id).toBe(`${j.id}_0_0`);
      const res = await put(mac.token, s.id, b);
      expect(res.status).toBe(422);
      reasons.push(((await res.json()) as any).error.message);
    }
    expect(reasons.join("\n")).toMatch(/empty[\s\S]*not a WAV[\s\S]*silent[\s\S]*too long/);
    await h.ctx.tts.idle();
    expect(await job(j.id)).toMatchObject({ status: "error", offline: false, error: expect.stringContaining("too long") });
    expect(checkSpeech(tone("一").subarray(44), "很长的一句话".repeat(8))).toContain("too short");
    expect(audioFormat(new TextEncoder().encode("ffconcat version 1.0"))).toBeNull();
    // 压缩炸弹：解到上限就停
    const flac = join(h.root, "long.flac");
    await Bun.spawn([ffmpeg!, "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-t", "3600", flac]).exited;
    expect(((await decodeUpload(ffmpeg, readFileSync(flac))) as Uint8Array).length).toBeLessThanOrEqual(180 * SAMPLE_RATE * 2);
  }, 30_000); // 要反复跑 ffmpeg，机器忙时 5 秒不够

  test("超大的声音：看长度就拒绝，不写长度的读到上限就停", async () => {
    const { asset } = await book();
    const mac = await add();
    await start(asset, mac.id);
    const s = (await next(mac.token)).sentences[0];
    expect((await put(mac.token, s.id, "x", { "content-length": String(25 * 1024 * 1024) })).status).toBe(413);
    // 传到一半断了：不算 500，句子还能再交
    const broken = new ReadableStream({ pull: (c) => c.error(new Error("gone")) });
    expect((await api(mac.token, `/sentences/${s.id}`, { method: "PUT", body: broken })).status).toBe(400);
    let sent = 0;
    const endless = new ReadableStream({
      pull(c) {
        sent += 1024 * 1024;
        c.enqueue(new Uint8Array(1024 * 1024));
        if (sent > 60 * 1024 * 1024) c.close();
      },
    });
    const res = await api(mac.token, `/sentences/${s.id}`, { method: "PUT", body: endless, duplex: "half" } as RequestInit);
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(30 * 1024 * 1024);
    expect((await send(mac.token, "/hello", { model: "x".repeat(300 * 1024) })).status).toBe(413);
  });

  withFfmpeg("说合成不了：按规则重试，次数用完说明原因", async () => {
    h.ctx.tts.remoteConcurrency = 1;
    const { asset } = await book();
    const mac = await add();
    const j = await start(asset, mac.id);
    for (let i = 0; i < 4; i++) {
      const s = (await next(mac.token, { max: 1, wait: 3 })).sentences[0];
      expect((await send(mac.token, `/sentences/${s.id}/fail`, { error: "out of\nmemory" })).status).toBe(200);
    }
    await h.ctx.tts.idle();
    expect(await job(j.id)).toMatchObject({ status: "error", offline: false, error: expect.stringContaining("out of memory") });
  });

  test("租约：领走的不重复发，过期或重新 hello 就再发；晚交的照样收；一直没结果就停下", async () => {
    const { asset } = await book();
    const mac = await add();
    const j = await start(asset, mac.id);
    const { hub } = h.ctx.tts;
    const all = await next(mac.token, { max: 16 });
    expect(all.sentences.length).toBeGreaterThan(1);
    expect(await next(mac.token, { max: 16, wait: 0 })).toBeNull();
    hub.leaseMs = 60;
    await send(mac.token, "/hello");
    const [again] = (await next(mac.token, { max: 1 })).sentences;
    expect(again.id).toBe(all.sentences[0].id);
    // 等着的时候租约过期，不用重新问
    hub.leaseMs = 60_000;
    expect((await next(mac.token, { max: 16, wait: 2 })).sentences.length).toBeGreaterThan(0);
    if (ffmpeg) expect(await (await put(mac.token, again.id, tone(again.text))).json()).toEqual({ accepted: true });
    hub.maxGrants = 2;
    await send(mac.token, "/hello");
    for (let i = 0; i < 6 && (await job(j.id)).status === "running"; i++) {
      await next(mac.token, { max: 16, wait: 0 });
      await send(mac.token, "/hello");
    }
    await h.ctx.tts.idle();
    if (ffmpeg) expect(await job(j.id)).toMatchObject({ status: "error", offline: false });
  });

  test("对方挂断长轮询时不占租约；没活时等到有活马上返回；手上没书的带 Tingvia-Idle", async () => {
    const mac = await add();
    const idle = await send(mac.token, "/next", { wait: 0 });
    expect([idle.status, idle.headers.get("tingvia-idle")]).toEqual([204, "1"]);
    const gone = new AbortController();
    const dead = h.ctx.tts.hub.next(mac.id, 4, 5000, gone.signal);
    gone.abort();
    expect(await dead).toBeNull();
    const waiting = next(mac.token, { wait: 5 });
    await Bun.sleep(20);
    const { asset } = await book();
    const t = Date.now();
    await start(asset, mac.id);
    expect((await waiting).sentences.length).toBeGreaterThan(0);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("排队", () => {
  withFfmpeg("两台电脑各转一本，同一台一次一本；没指定的给先来的空闲电脑，声音按书的语言", async () => {
    const books = [];
    for (const t of ["甲", "乙", "丙"]) books.push(await book(t));
    const a = await add("A");
    const b = await add("B");
    const j1 = await start(books[0]!.asset, a.id);
    const j2 = await start(books[1]!.asset, a.id);
    const any = await start(books[2]!.asset, "any", {});
    expect(any).toMatchObject({ status: "queued", sourceKind: "any", sourceName: "任意一台电脑", voiceName: "自动选择" });
    expect((await next(a.token)).job).toBe(j1.id);
    expect((await job(j2.id)).status).toBe("queued");
    // A 忙着，不拿没指定的；B 空着，拿走
    expect((await job(any.id)).sourceKind).toBe("any");
    expect((await next(b.token)).job).toBe(any.id);
    expect(await job(any.id)).toMatchObject({ status: "running", sourceName: "B", voice: "lin", voiceName: "林", sourceKind: "computer" });
    expect((await job(j1.id)).status).toBe("running");
    await Promise.all([a, b].map((m) => send(m.token, "/hello")));
    await Promise.all([work(a.token), work(b.token)]);
    await h.ctx.tts.idle();
    for (const j of [j1, j2, any]) expect((await job(j.id)).status).toBe("done");
  });

  test("没有电脑时不能选「任意一台」；不会念这种语言的电脑不拿", async () => {
    const { asset } = await book();
    expect((await start(asset, "any", {})).error.code).toBe("no_computers");
    const en = await add("英文", false);
    await send(en.token, "/hello", { voices: [VOICES[0]] });
    const j = await start(asset, "any", {});
    expect(await next(en.token, { wait: 0 })).toBeNull();
    expect((await job(j.id)).sourceKind).toBe("any");
  });
});

describe("离线和接着转", () => {
  withFfmpeg("没动静就停在「在等电脑」；再来领自动接着转，已交的不重做；手上那句照样能交", async () => {
    const { asset, work: w } = await book();
    const mac = await add();
    h.ctx.tts.watchMs = 20;
    h.ctx.tts.start();
    const { hub } = h.ctx.tts;
    const j = await start(asset, mac.id);
    const before = await work(mac.token, 2);
    const held = (await next(mac.token, { max: 1 }))?.sentences[0] ?? null;
    // 刚启动的宽限和两分钟都过了
    hub.offlineMs = 1;
    await until(async () => (await job(j.id)).offline);
    expect(await job(j.id)).toMatchObject({ status: "error", offline: true, error: "在等电脑「书房的 Mac」" });
    expect((await h.client(`/works/${w.id}`)).conversion).toMatchObject({ status: "offline", worker: "书房的 Mac", voice: "林" });
    expect((await h.adminJson("/tts/computers")).items[0]).toMatchObject({ online: false, jobs: 1 });
    hub.offlineMs = 120_000;
    // 它不知道自己被当成离线了，直接交手上那句
    if (held) expect(await (await put(mac.token, held.id, tone(held.text))).json()).toEqual({ accepted: true });
    expect((await job(j.id)).offline).toBe(false);
    await send(mac.token, "/hello");
    const after = await work(mac.token);
    const seen = [...before, ...(held ? [held] : []), ...after].map((s) => s.id);
    expect(new Set(seen).size).toBe(9);
    // 只有断开时已经领走没交的可能重做，这里没有
    expect(seen.length).toBe(9);
    await h.ctx.tts.idle();
    expect((await job(j.id)).status).toBe("done");
  });

  test("用户暂停的不自动接着转，离线时也能暂停；排队的那台不在线时马上显示在等", async () => {
    const { asset } = await book();
    const mac = await add();
    const j = await start(asset, mac.id);
    await next(mac.token);
    expect(await h.post(`/tts/jobs/${j.id}/pause`)).toMatchObject({ status: "paused" });
    expect(await next(mac.token, { wait: 0 })).toBeNull();
    expect((await send(mac.token, "/next", { wait: 0 })).headers.get("tingvia-idle")).toBeNull();
    expect((await job(j.id)).status).toBe("paused");
    const { hub } = h.ctx.tts;
    hub.offlineMs = 0;
    expect(await h.post(`/tts/jobs/${j.id}/resume`)).toMatchObject({ offline: true });
    expect(await h.post(`/tts/jobs/${j.id}/pause`)).toMatchObject({ status: "paused", offline: false, error: null });
    hub.offlineMs = 120_000;
    await send(mac.token, "/hello");
    expect((await job(j.id)).status).toBe("paused");
  });

  withFfmpeg("断开电脑：它的书停下；换一台从头转，旧的章拿掉", async () => {
    const { asset, work: w } = await book();
    const a = await add("A");
    const b = await add("B");
    const j = await start(asset, a.id);
    await work(a.token, 6);
    await until(async () => (await job(j.id)).doneChapters === 1);
    expect((await h.adminJson(`/works/${w.id}`)).conversion).toMatchObject({ status: "running", sourceKind: "computer" });
    const polling = send(a.token, "/next", { wait: 20 });
    expect((await h.admin(`/tts/computers/${a.id}`, { method: "DELETE" })).status).toBe(204);
    expect([200, 204]).toContain((await polling).status);
    expect(await job(j.id)).toMatchObject({ offline: true, sourceKind: null, sourceName: "A", error: "电脑「A」已经断开，请换一台" });
    // 作品详情也说得出转它的那台没了；断开前是 computer
    expect((await h.adminJson(`/works/${w.id}`)).conversion).toMatchObject({ status: "offline", sourceKind: null, worker: "A" });
    expect(await h.post(`/tts/jobs/${j.id}/resume`)).toMatchObject({ offline: true });
    // 转好的那章还能听
    expect((await h.client(`/works/${w.id}`)).itemCount).toBe(1);

    const k = await start(asset, b.id, { voice: "lin", replace: true });
    expect(k).toMatchObject({ sourceName: "B", doneChapters: 0 });
    expect((await h.client(`/works/${w.id}`)).itemCount).toBe(0);
    await work(b.token);
    await h.ctx.tts.idle();
    expect((await job(k.id)).status).toBe("done");
    expect((await h.client(`/works/${w.id}`)).itemCount).toBe(2);
  });

  withFfmpeg("服务器去连的语音服务断了：过一会儿自己试，连上接着转；暂停的不动", async () => {
    const { asset } = await book();
    const fake = new FakeSynth();
    let down = true;
    const err = () => {
      const { TtsError } = require("../src/tts/providers");
      const { msg } = require("../src/i18n");
      return new TtsError(msg("连不上合成来源：{error}", { error: "ECONNREFUSED" }), true);
    };
    fake.failWith = () => (down ? err() : null);
    h.ctx.tts.synthFactory = () => ({ synthesize: (r, s) => fake.synthesize(r, s), voices: async () => (down ? Promise.reject(err()) : fake.voices()) });
    const s = await h.post("/tts/sources", { name: "旧的", kind: "worker", baseUrl: "http://192.168.1.9:8790", voice: "fake-zh" });
    const j = await start(asset, s.id, { voice: "fake-zh" });
    await h.ctx.tts.idle();
    expect((await job(j.id)).offline).toBe(true);
    await h.ctx.tts.probe();
    expect((await job(j.id)).offline).toBe(true);
    down = false;
    await h.ctx.tts.probe();
    await h.ctx.tts.idle();
    expect((await job(j.id)).status).toBe("done");
  });

  test("试听电脑的声音：它在线就问它要，不在线说明白", async () => {
    const { asset } = await book();
    const mac = await add();
    const preview = h.admin("/tts/preview", { method: "POST", body: JSON.stringify({ sourceId: mac.id, voice: "lin", assetId: asset }) });
    const s = await next(mac.token, { wait: 3 });
    expect(s.job).toBe("preview");
    expect((await put(mac.token, s.sentences[0].id, tone(s.sentences[0].text))).status).toBe(200);
    const r = await preview;
    expect([r.status, r.headers.get("content-type")]).toEqual([200, "audio/wav"]);
    h.ctx.tts.hub.offlineMs = 0;
    expect((await h.post("/tts/preview", { sourceId: mac.id, voice: "lin", assetId: asset })).error.message).toBe("这台电脑不在线");
  });
});

describe("安全", () => {
  const logs: string[] = [];
  const original = { log: console.log, error: console.error };
  beforeAll(() => {
    console.log = (...a) => void logs.push(a.map(String).join(" "));
    console.error = (...a) => void logs.push(a.map(String).join(" "));
  });
  afterAll(() => Object.assign(console, original));

  test("没有令牌、错的、断开的、没有权限的、后台 Cookie、设备令牌都不行；报错和日志里没有令牌", async () => {
    const mac = await add();
    const { asset } = await book();
    const j = await start(asset, mac.id);
    const s = (await next(mac.token)).sentences[0];
    const viewer = await h.connect(["organize"], "看看");
    const gone = await h.connect(["convert"], "走了");
    await h.admin(`/agents/${gone.id}`, { method: "DELETE" });
    const cases: [string | null, number][] = [[null, 401], ["tvc_wrong", 401], [`${mac.token}x`, 401], ["", 401], [gone.token, 401], [viewer.token, 403]];
    for (const [token, status] of cases) {
      for (const r of [await send(token, "/hello"), await send(token, "/next"), await put(token, s.id, tone(s.text)), await send(token, `/sentences/${s.id}/fail`)]) {
        expect(r.status).toBe(status);
        const text = await r.text();
        if (token) expect(text).not.toContain(token);
      }
    }
    const cookie = await h.app.request(`${BASE}/api/worker/v1/next`, { method: "POST", body: "{}", headers: { cookie: h.cookie, "x-tingvia-admin": "1" } });
    expect(cookie.status).toBe(401);
    expect((await h.app.request(`${BASE}/api/worker/v1/next?access_token=${mac.token}`, { method: "POST" })).status).toBe(401);
    // 电脑的令牌也进不了别处
    for (const path of ["/mcp", "/admin/api/works"]) expect((await h.app.request(BASE + path, { method: path === "/mcp" ? "POST" : "GET", headers: { authorization: `Bearer ${mac.token}` } })).status).toBe(401);
    expect((await job(j.id)).status).toBe("running");
    expect(logs.join("\n")).not.toContain("tvc_");
    expect(logs.join("\n")).not.toContain("tvk_");
  });

  test("别人的句子一律当没有：交不进去、也不能让它失败；编号乱写也一样", async () => {
    const a = await add("A");
    const b = await add("B");
    const { asset } = await book();
    const j = await start(asset, a.id);
    const s = (await next(a.token)).sentences[0];
    const agent = await h.connect(["convert"]);
    for (const token of [b.token, agent.token]) {
      for (const id of [s.id, `${j.id}_0_1`, "nothing", `${crypto.randomUUID()}_0_0`, "..%2F..%2Fetc%2Fpasswd", `${j.id}_0_0%00`]) {
        const r = [await put(token, id, tone(s.text)), await send(token, `/sentences/${id}/fail`, {})];
        expect(r.map((x) => x.status)).toEqual([404, 404]);
      }
      expect(await next(token, { wait: 0 })).toBeNull();
    }
    if (ffmpeg) expect(await (await put(a.token, s.id, tone(s.text))).json()).toEqual({ accepted: true });
    // 自己的书、但没有这一句
    h.ctx.tts.arriveMs = 100;
    expect(await (await put(a.token, `${j.id}_99_99`, tone("x"))).json()).toMatchObject({ accepted: false });
  });

  test("所有回答里都没有路径、书名、别的作品", async () => {
    await book("绝密的另一本");
    const { asset, work: w } = await book();
    const mac = await add();
    await start(asset, mac.id);
    const texts = [await (await send(mac.token, "/hello")).text(), JSON.stringify(await next(mac.token, { max: 16 })), await (await api(mac.token, "/works")).text(), await (await put(mac.token, "x", "y")).text()].join("\n");
    for (const secret of [h.root, "/", "epub", "绝密", w.id, asset].filter((x) => x !== "/")) expect(texts).not.toContain(secret);
  });

  withFfmpeg("解码的临时文件用完就删", async () => {
    const { tmpdir } = await import("node:os");
    const count = () => readdirSync(tmpdir()).filter((f) => /^tingvia-[0-9a-f]{8}-/.test(f)).length;
    const n = count();
    expect(await decodeUpload(ffmpeg, new TextEncoder().encode("fLaC garbage"))).toBe("the audio can't be decoded");
    expect(count()).toBe(n);
  });
});
