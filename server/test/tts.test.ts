import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { eq } from "drizzle-orm";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { createApp } from "../src/app";
import { setSetting } from "../src/db";
import { sha256 } from "../src/lib/crypto";
import { secondsPerAudioHour } from "../src/tts";
import { assets, bookContents, devices, episodes, generatedAudio, ttsJobs } from "../src/db/schema";
import { msg } from "../src/i18n";
import { TtsError } from "../src/tts/providers";
import { relocateGenerated } from "../src/tts/attach";
import { extractEpub, paragraphsOf } from "../src/tts/epub";
import { estimateWords, sentences } from "../src/tts/text";
import { pcmFromWav, wav } from "../src/tts/audio";
import { authError, FakeSynth, flaky, makeEpub, SAMPLE_CHAPTERS } from "./tts-fixtures";

// 「生成有声版」：EPUB 提取、逐句合成、暂停 / 继续 / 取消、重启续做、合并、时间轴、挂载、
// 扫描器不删生成的音频。合成来源用假的（静音 + 假词时间）；合并要用 ffmpeg，没有 ffmpeg 的机器跳过这些用例。

const BASE = "http://tingvia.test";
const PASSWORD = "test-password-123";
const hasFfmpeg = Bun.which("ffmpeg") != null;
const withFfmpeg = hasFfmpeg ? test : test.skip;

let root: string;
let media: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let cookie = "";
let fake: FakeSynth;

const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

async function boot(env: Record<string, string> = {}) {
  ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: join(root, "data"), TINGVIA_ADMIN_PASSWORD: PASSWORD, TINGVIA_LIBRARIES: media, ...env }), () => {});
  setSetting(ctx.db, "accessMode", "public");
  fake = new FakeSynth();
  ctx.tts.synthFactory = () => fake;
  ctx.tts.retryDelayMs = 1;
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
const client = (path: string, init: RequestInit = {}) => app.request(`${BASE}/api/v1${path}`, init);
const post = (path: string, body: unknown = {}) => admin(path, { method: "POST", body: JSON.stringify(body) });

async function scan() {
  return (await json(post(`/libraries/${ctx.libraries.list()[0]!.id}/scan?wait=1`))).result;
}

/** 媒体库里放一部只有 EPUB 的作品，扫描，返回作品详情和 EPUB 资源 */
async function libraryBook(folder = "雨夜", chapters = SAMPLE_CHAPTERS) {
  mkdirSync(join(media, folder), { recursive: true });
  writeFileSync(join(media, folder, "雨夜.epub"), makeEpub(chapters));
  await scan();
  const w = (await json(client("/works"))).items.find((x: any) => x.title === folder);
  const d = await json(client(`/works/${w.id}`));
  return { work: d, epub: d.episodes[0].assets.find((a: any) => a.mediaType === "epub") };
}

async function addSource() {
  return json(post("/tts/sources", { name: "测试来源", kind: "openai", baseUrl: "http://fake.local/v1", apiKey: "sk-test-1234", model: "tts-1", voice: "fake-zh" }));
}

const job = (id: string) => ctx.tts.get(id)!;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "tingvia-tts-"));
  media = join(root, "media");
  mkdirSync(media);
  await boot();
});

afterEach(async () => {
  await ctx.tts.stop();
  rmSync(root, { recursive: true, force: true });
});

describe("文字提取和分句", () => {
  test("EPUB：按阅读顺序分章，章节名取目录，跳过目录页、脚注、注音、页码，位置带前后文", async () => {
    const path = join(root, "book.epub");
    writeFileSync(path, makeEpub(SAMPLE_CHAPTERS));
    const book = await extractEpub(path);
    expect(book.title).toBe("测试书");
    expect(book.language).toBe("zh");
    expect(book.chapters.map((c) => [c.href, c.title])).toEqual([
      ["OEBPS/ch1.xhtml", "第一章 雨夜"],
      ["OEBPS/ch2.xhtml", "第二章 天亮"],
    ]);
    const ch1 = book.chapters[0]!.sentences;
    expect(ch1.map((s) => s.text)).toEqual(["第一章 雨夜", "那天晚上下着雨。", "他推开门，走了进去！", "屋里很暗&很安静……", "没有人说话。"]);
    expect(ch1.map((s) => s.para)).toEqual([0, 1, 1, 2, 2]);
    expect(ch1[2]).toMatchObject({ before: "那天晚上下着雨。", after: "" });
    expect(book.chapters[1]!.sentences.map((s) => s.text)).toEqual(["第二章 天亮", "第二天早上，雨停了。", "太阳出来了。", "鸟在叫。"]);
    expect(book.totalChars).toBeGreaterThan(40);
  });

  test("分句规则和 App 一致：英文句点、引号、超长句在逗号处切开", () => {
    expect(sentences("He said “hi.” Then left. Pi is 3.14 and e.g. this stays.").map((s) => s.text)).toEqual([
      "He said “hi.”",
      "Then left.",
      "Pi is 3.14 and e.g. this stays.",
    ]);
    const long = "这是一个很长的句子，" + "里面有很多很多的字".repeat(20) + "。";
    const parts = sentences(long, 50);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.text.length <= 50)).toBe(true);
    expect(parts.map((p) => p.text).join("")).toBe(long);
    // 软断点在上限的后三分之二里才用：逗号离开头太近时硬切
    expect(sentences("前面一句话，" + "字".repeat(10) + "，" + "字".repeat(40) + "。", 30)[0]!.text).toBe("前面一句话，" + "字".repeat(10) + "，");
    // 偏移是 UTF-16：和原文对得上
    for (const p of sentences("𠀀字。好！")) expect("𠀀字。好！".slice(p.start, p.end)).toBe(p.text);
  });

  test("没有词时间时按字数估算：单调、不超过句子时长、偏移指向原文的词", () => {
    const text = "今天天气很好，我们去公园散步。";
    const w = estimateWords(text, "zh", 3);
    expect(w.length).toBeGreaterThan(3);
    for (let i = 0; i < w.length; i++) {
      const [s, e, o, l] = w[i]!;
      expect(e).toBeGreaterThan(s);
      expect(e).toBeLessThanOrEqual(3);
      if (i > 0) expect(s).toBeGreaterThanOrEqual(w[i - 1]![1]);
      expect(text.slice(o, o + l).length).toBe(l);
    }
    expect(w.at(-1)![1]).toBeCloseTo(3, 2);
  });

  test("段落拆分：块级元素断开，行内元素不断开，实体解码", () => {
    expect(paragraphsOf("<body><p>A <b>bold</b> word &#8212; ok</p><div>B<br/>C</div></body>").paragraphs.map((p) => p.text)).toEqual(["A bold word — ok", "B", "C"]);
  });

  test("WAV：只认 24 kHz 单声道 16 位，流式输出的长度未知也能读", () => {
    const pcm = new Uint8Array(480).fill(7);
    expect(pcmFromWav(wav(pcm))).toEqual(pcm);
    const streamed = wav(pcm);
    new DataView(streamed.buffer).setUint32(40, 0xffffffff, true);
    expect(pcmFromWav(streamed)).toEqual(pcm);
    expect(pcmFromWav(wav(pcm, 44100))).toBeNull();
  });
});

describe("语音服务", () => {
  test("添加、修改不回显 Key、删除；测试连接返回声音", async () => {
    const s = await addSource();
    expect(s).toMatchObject({ name: "测试来源", kind: "openai", hasKey: true, keyHint: "1234" });
    expect(JSON.stringify(s)).not.toContain("sk-test");
    const list = await json(admin("/tts/sources"));
    expect(list.items.length).toBe(1);
    expect(list.ffmpeg).toBe(true); // 没装的会自动下载
    expect(list.builtin).toMatchObject({ id: "builtin", kind: "builtin", state: "absent", unsupported: null });
    // 不给 apiKey = 不改
    const patched = await json(admin(`/tts/sources/${s.id}`, { method: "PATCH", body: JSON.stringify({ name: "改名" }) }));
    expect(patched).toMatchObject({ name: "改名", hasKey: true });
    const tested = await json(post("/tts/sources/test", { id: s.id, name: "改名", baseUrl: "http://fake.local/v1" }));
    expect(tested.voices.map((v: any) => v.id)).toEqual(["fake-zh", "fake-en"]);
    expect((await json(admin(`/tts/sources/${s.id}/voices`))).items.length).toBe(2);
    expect((await post("/tts/sources", { name: "x", baseUrl: "ftp://nope" })).status).toBe(400);
    expect((await admin(`/tts/sources/${s.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await json(admin("/tts/sources"))).items).toEqual([]);
  });

  test("测试连接失败时说清楚原因（按请求语言）", async () => {
    const s = await addSource();
    fake.failWith = () => authError();
    const res = await admin("/tts/sources/test", { method: "POST", body: JSON.stringify({ id: s.id, name: "x", baseUrl: "http://fake.local/v1" }), headers: { "accept-language": "zh-CN" } });
    expect(res.status).toBe(502);
    expect(((await res.json()) as any).error.message).toBe("Key 不对或没有权限（401）：Incorrect API key");
  });

  test("OpenAI 兼容接口：请求格式、报错转换（对着本地假服务）", async () => {
    const seen: any[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/audio/speech") {
          const body: any = await req.json();
          seen.push({ auth: req.headers.get("authorization"), body });
          if (body.voice === "bad") return Response.json({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } }, { status: 429 });
          return new Response(wav(new Uint8Array(4800)), { headers: { "content-type": "audio/wav" } });
        }
        return new Response("no", { status: 404 });
      },
    });
    try {
      const { OpenAISynthesizer } = await import("../src/tts/providers");
      const s = new OpenAISynthesizer({ baseUrl: `http://127.0.0.1:${server.port}/v1/`, apiKey: "sk-x", model: "gpt-4o-mini-tts" });
      const r = await s.synthesize({ text: "你好。", language: "zh", voice: "nova" });
      expect(pcmFromWav(r.audio)!.length).toBe(4800);
      expect(seen[0]).toEqual({ auth: "Bearer sk-x", body: { model: "gpt-4o-mini-tts", input: "你好。", voice: "nova", response_format: "wav" } });
      // 没有 /audio/voices：用 OpenAI 的固定列表
      expect((await s.voices()).map((v) => v.id)).toContain("alloy");
      const err: any = await s.synthesize({ text: "x", language: "en", voice: "bad" }).catch((e) => e);
      expect(err.retryable).toBe(false);
      expect(err.msg.render("zh")).toBe("语音服务的额度用完了：You exceeded your current quota");
    } finally {
      server.stop(true);
    }
  });

  test("自己的 Mac（tts-worker）：请求格式、声音按语言取名、Key 不对说清楚；来源记下所用模型", async () => {
    const seen: any[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        if (req.headers.get("authorization") !== "Bearer k1") return Response.json({ error: { message: "Wrong key" } }, { status: 401 });
        const path = new URL(req.url).pathname;
        if (path === "/v1/voices") return Response.json({ voices: [{ id: "clara", name: req.headers.get("accept-language") === "zh" ? "知微" : "Clara", language: "zh", gender: "female" }] });
        if (path !== "/v1/synthesize") return new Response("no", { status: 404 });
        seen.push(await req.json());
        return Response.json({ audio: Buffer.from(wav(new Uint8Array(4800))).toString("base64"), duration: 0.1 });
      },
    });
    try {
      const { WorkerSynthesizer } = await import("../src/tts/providers");
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const s = new WorkerSynthesizer({ baseUrl, apiKey: "k1" });
      const r = await s.synthesize({ text: "你好。", language: "zh", voice: "clara" });
      expect(pcmFromWav(r.audio)!.length).toBe(4800);
      expect(r.duration).toBe(0.1);
      expect(seen[0]).toEqual({ text: "你好。", language: "zh", voice: "clara", format: "wav" });
      expect((await s.voices(undefined, "zh"))[0]).toEqual({ id: "clara", name: "知微", language: "zh", gender: "female" });
      expect((await s.voices())[0]!.name).toBe("Clara");
      const err: any = await new WorkerSynthesizer({ baseUrl, apiKey: "bad" }).voices().catch((e) => e);
      expect(err.msg.render("zh")).toBe("Key 不对或没有权限（401）：Wrong key");
      expect(await json(post("/tts/sources", { kind: "worker", name: "书房的 Mac", baseUrl, apiKey: "k1" }))).toMatchObject({ kind: "worker", model: "CosyVoice2-0.5B" });
    } finally {
      server.stop(true);
    }
  });
});

/** 一段真的音频（1 秒静音） */
const tone = (path: string) => Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", "1", "-c:a", "aac", path]);
const workOf = (id: string) => json(client(`/works/${id}`));
/** 真正的一集（不含装着整部作品的文档的容器） */
const items = (d: any) => d.episodes.filter((e: any) => e.role === "item");
const generate = (assetId: string, sourceId: string, voice = "fake-zh") => json(post("/tts/jobs", { assetId, sourceId, voice, voiceName: voice === "fake-zh" ? "Fake 中文" : undefined }));

/** 一本自己写目录的 EPUB：files 是阅读顺序，toc 是 nav 里的 <ol> */
async function chaptersOf(files: Record<string, string>, toc: string, title = "测试书") {
  const path = join(root, "toc.epub");
  writeFileSync(path, makeEpub(Object.entries(files).map(([file, body]) => ({ file, title: file, body })), { title, toc }));
  return (await extractEpub(path)).chapters;
}
const li = (href: string, title: string, inner = "") => `<li><a href="${href}">${title}</a>${inner && `<ol>${inner}</ol>`}</li>`;
const body = (s: string, n = 5) => `<p>${s.repeat(n)}</p>`;
const brief = (list: Awaited<ReturnType<typeof chaptersOf>>) => list.map((c) => [c.title, c.href.replace("OEBPS/", ""), c.anchor?.highlight ?? null]);

describe("分章（真书里遇到的各种目录）", () => {
  test("一章被拆成两个文件：后半截并回来，每句记着自己的文件；目录项指到文件中间就在那里断开", async () => {
    const list = await chaptersOf(
      {
        "a.xhtml": `<h2 id="c1">第一章</h2>${body("前半。")}`,
        "b.xhtml": `${body("后半。")}<h2 id="c2">第二章</h2>${body("第二章的话。")}`,
        "c.xhtml": `<h2>第三章</h2>${body("第三章的话。")}`,
      },
      li("a.xhtml#c1", "第一章") + li("b.xhtml#c2", "第二章") + li("c.xhtml", "第三章"),
    );
    expect(brief(list)).toEqual([["第一章", "a.xhtml", null], ["第二章", "b.xhtml", "第二章"], ["第三章", "c.xhtml", null]]);
    expect(list[0]!.sentences.map((s) => [s.text, s.href]).slice(5, 7)).toEqual([["前半。", undefined], ["后半。", "OEBPS/b.xhtml"]]);
    expect(list[1]!.sentences[0]!.href).toBeUndefined();
    // 两个文件的段落不会当成同一段
    expect(list[0]!.sentences[5]!.para).not.toBe(list[0]!.sentences[6]!.para);
  });

  test("只有标题的「卷一」并进下一章；没有目录项但自己有标题的文件单独成章", async () => {
    const list = await chaptersOf(
      {
        "p.xhtml": "<h1>卷一</h1>",
        "a.xhtml": `<h2>初见</h2>${body("话。")}`,
        "x.xhtml": `<h2>番外</h2>${body("番外的话。")}`,
        "q.xhtml": `<h1 id="p2">卷二</h1><h2 id="c2">重逢</h2>${body("又见面了。")}`,
      },
      li("p.xhtml", "卷一", li("a.xhtml", "初见")) + li("q.xhtml#p2", "卷二", li("q.xhtml#c2", "重逢")),
    );
    expect(brief(list)).toEqual([["卷一 · 初见", "a.xhtml", null], ["番外", "x.xhtml", null], ["卷二 · 重逢", "q.xhtml", null]]);
    expect(list[0]!.sentences[0]).toMatchObject({ text: "卷一", href: "OEBPS/p.xhtml" });
  });

  test("小节并进它的章；整章太长时各自成章；目录里的「第 N 章」不会被并掉", async () => {
    const section = (id: string, n: number) => `<h3 id="${id}">${id} 节</h3>${body(`${id} 的话有这么长。`, n)}`;
    const toc = li("a.xhtml", "导论", li("a.xhtml#甲", "甲 节") + li("a.xhtml#乙", "乙 节")) + li("b.xhtml", "结语");
    const files = (n: number) => ({ "a.xhtml": `<h2>导论</h2>${body("开头。")}${section("甲", n)}${section("乙", n)}`, "b.xhtml": `<h2>结语</h2>${body("完。")}` });
    expect(brief(await chaptersOf(files(5), toc)).map((x) => x[0])).toEqual(["导论", "结语"]);
    expect(brief(await chaptersOf(files(1500), toc))).toEqual([["导论", "a.xhtml", null], ["甲 节", "a.xhtml", "甲 节"], ["乙 节", "a.xhtml", "乙 节"], ["结语", "b.xhtml", null]]);
    const volume = li("a.xhtml", "上册", li("a.xhtml#甲", "第一章") + li("a.xhtml#乙", "第二章")) + li("b.xhtml", "结语");
    expect(brief(await chaptersOf(files(5), volume)).map((x) => x[0])).toEqual(["上册", "第一章", "第二章", "结语"]);
  });

  test("目录没用：按「第 N 回」分，正文里的「第一回是……」不算", async () => {
    const list = await chaptersOf(
      { "1.xhtml": `<p>第一回　風起</p>${body("甲。")}<p>第二回：雲湧，雷動</p>${body("乙。")}`, "2.xhtml": `${body("乙續。")}<p>第一回是這樣的，那時我還小</p><p>第三回 ———————— 雨落</p>${body("丙。")}` },
      li("1.xhtml", "全文"),
    );
    expect(brief(list)).toEqual([["第一回 風起", "1.xhtml", null], ["第二回：雲湧，雷動", "1.xhtml", "第二回：雲湧，雷動"], ["第三回 雨落", "2.xhtml", expect.stringContaining("第三回")]]);
    expect(list[1]!.sentences.some((s) => s.text.startsWith("第一回是這樣的"))).toBe(true);
  });

  test("回目埋在长段落中间：在回目前断开，正文里提到「第一回」的不断", async () => {
    const list = await chaptersOf(
      { "1.xhtml": `<p>第一回 風起 雲湧</p><p>${"話說從前有座山。".repeat(20)}此事第一回 已說過。且聽下回分解． 第二回 ———————— 花落 水流 話說次日。${"又一日。".repeat(20)}</p>` },
      li("1.xhtml", "全文"),
    );
    expect(list.map((c) => c.title.slice(0, 9))).toEqual(["第一回 風起 雲湧", "第二回 花落 水流"]);
    expect(list[1]!.anchor!.highlight).toContain("第二回");
    expect(list[0]!.sentences.at(-1)!.text).toBe("且聽下回分解．");
  });

  test("文件里的目录表、Project Gutenberg 的声明和许可证不读；前言、序照样是一章", async () => {
    const names = ["第一章 風", "第二章 花", "第三章 雪", "第四章 月", "第五章 夜"];
    const list = await chaptersOf(
      {
        "a.xhtml": `<header id="pg-header"><h2>The Project Gutenberg eBook</h2><p>License text.</p></header><h1>测试书</h1><p>目录</p>${names.map((n, i) => `<p><a href="#c${i}">${n}</a></p>`).join("")}<h2 id="pre">序</h2>${body("为什么写这本书。")}${names.map((n, i) => `<h2 id="c${i}">${n}</h2>${body(`${i} 号的话。`)}`).join("")}<section id="pg-footer"><h2 id="pg-end">THE FULL LICENSE</h2><p>Legal.</p></section>`,
      },
      li("a.xhtml", "测试书") + li("a.xhtml#pre", "序") + names.map((n, i) => li(`a.xhtml#c${i}`, n)).join("") + li("a.xhtml#pg-end", "THE FULL LICENSE"),
    );
    expect(list.map((c) => c.title)).toEqual(["序", ...names]);
    // 标题在目录表里先出现过一次：用正文第一句独一无二的话作分界
    expect(list[1]!.anchor!.highlight).toBe("第一章 風");
    expect(list.flatMap((c) => c.sentences.map((s) => s.text)).join()).not.toMatch(/License|Legal|Gutenberg/);
  });

  test("正文里讲 Tables、Footnotes 的小节不当成插图目录和注释；真的注释（有返回链接）不读；带图注的卷名页并进下一章", async () => {
    const prose = (what: string) => Array.from({ length: 3 }, (_, i) => `<p>${`Paragraph ${i} explains how ${what} work in a digital book. `.repeat(3)}</p>`).join("");
    const list = await chaptersOf(
      {
        "v.xhtml": "<h1>Volume I</h1><p>Titlepage Volume One</p>",
        "a.xhtml": `<h2>Chapter 1</h2>${prose("pages")}<h3 id="t">Tables</h3>${prose("tables")}<h3 id="f">Footnotes</h3>${prose("notes")}`,
        "b.xhtml": `<h2>Chapter 2</h2>${prose("images")}<h2 id="n">Footnotes</h2>${prose("SECRET").replaceAll("</p>", ' <a href="#x">return</a></p>')}`,
      },
      li("v.xhtml", "Volume I") + li("a.xhtml", "Chapter 1", li("a.xhtml#t", "Tables") + li("a.xhtml#f", "Footnotes")) + li("b.xhtml", "Chapter 2") + li("b.xhtml#n", "Footnotes"),
      "Best Practices",
    );
    expect(list.map((c) => c.title)).toEqual(["Volume I · Chapter 1", "Chapter 2"]);
    const text = list[0]!.sentences.map((s) => s.text).join(" ");
    expect(text).toContain("how tables work");
    expect(text).toContain("how notes work");
    expect(list[1]!.sentences.some((s) => s.text.includes("SECRET"))).toBe(false);
  });

  test("几万字挤在一段里也会拆开", async () => {
    const list = await chaptersOf({ "a.xhtml": `<h2>全文</h2><p>${Array.from({ length: 4000 }, (_, i) => `这是第${i}句话。`).join("")}</p>` }, li("a.xhtml", "全文"));
    expect(list.length).toBeGreaterThan(1);
    expect(list[1]!.anchor!.highlight).toMatch(/^这是第\d+句话。$/);
    expect(list[1]!.anchor!.before).not.toBe("");
  });
});

test("封面、扉页、版权页、目录页不算一章；正文里的短章照样算", async () => {
  const path = join(root, "front.epub");
  const page = (file: string, title: string, body: string) => ({ file, title, body });
  writeFileSync(
    path,
    makeEpub([
      page("cover.xhtml", "封面", "<p>雨夜</p>"),
      page("title.xhtml", "扉页", "<h1>雨夜</h1><p>某某 著</p>"),
      page("c.xhtml", "版权信息", `<p>${"本书由某某出版社出版。".repeat(30)}</p>`),
      page("toc.xhtml", "目录", `<p>${"第一章。第二章。".repeat(80)}</p>`),
      ...SAMPLE_CHAPTERS,
      page("end.xhtml", "尾声", "<p>完。</p>"),
    ]),
  );
  expect((await extractEpub(path)).chapters.map((c) => c.title)).toEqual(["第一章 雨夜", "第二章 天亮", "尾声"]);
  // 只有这种页面的小册子：都留着
  writeFileSync(path, makeEpub([page("cover.xhtml", "封面", "<p>一页纸。</p>")]));
  expect((await extractEpub(path)).chapters.length).toBe(1);
});

describe("生成有声版", () => {
  withFfmpeg("按章转：每章是真正的一集，带时间轴和 AI 合成标识；老 App 看到的集和以前一样", async () => {
    const { work, epub } = await libraryBook();
    expect(work).toMatchObject({ episodeCount: 1, itemCount: 0, conversion: null });
    expect(work.episodes[0]).toMatchObject({ role: "documents", text: null });
    expect(epub).toMatchObject({ role: "primary", scope: "work", isBook: true });
    expect(epub.timelineUrl).toBeUndefined();
    expect(work.contents.map((c: any) => [c.title, c.href, c.anchor, c.episodeId, c.state])).toEqual([
      ["第一章 雨夜", "OEBPS/ch1.xhtml", null, null, "none"],
      ["第二章 天亮", "OEBPS/ch2.xhtml", null, null, "none"],
    ]);
    const s = await addSource();
    expect(await json(admin(`/tts/estimate/${epub.id}`))).toMatchObject({ chapters: 2, language: "zh" });
    const j = await generate(epub.id, s.id);
    expect(j).toMatchObject({ status: expect.stringMatching(/queued|running/), totalChapters: 2, workTitle: "雨夜", fileName: "雨夜.epub", voiceName: "Fake 中文" });
    // 同一份文档不能同时有两个任务
    expect((await post("/tts/jobs", { assetId: epub.id, sourceId: s.id, voice: "fake-zh" })).status).toBe(409);
    await ctx.tts.idle();
    const done = (await json(admin("/tts/jobs"))).items[0];
    expect(done).toMatchObject({ status: "done", doneChapters: 2, error: null });
    expect(done.chapters.map((c: any) => c.state)).toEqual(["ready", "ready"]);
    expect(done.doneChars).toBe(done.totalChars);
    // 每句一次请求，不多不少
    expect(fake.calls.length).toBe(9);

    const detail = await workOf(work.id);
    expect(detail).toMatchObject({ episodeCount: 3, itemCount: 2, conversion: null });
    // 原来那一集一点没变，后面跟着两章
    expect(detail.episodes[0]).toEqual(work.episodes[0]);
    const chapters = items(detail);
    expect(chapters.map((e: any) => [e.index, e.title, e.text, e.assets.length])).toEqual([
      [1, "第一章 雨夜", { documentId: epub.id, href: "OEBPS/ch1.xhtml", chapter: 0 }, 1],
      [2, "第二章 天亮", { documentId: epub.id, href: "OEBPS/ch2.xhtml", chapter: 1 }, 1],
    ]);
    expect(detail.contents.map((c: any) => [c.state, c.episodeId])).toEqual(chapters.map((e: any) => ["ready", e.id]));
    const audio = chapters[1].assets[0];
    expect(audio).toMatchObject({
      role: "primary",
      mediaType: "audio",
      mimeType: "audio/mp4",
      timelineGroup: "main",
      scope: "episode",
      isBook: false,
      aiGenerated: true,
      voice: "Fake 中文",
      timelineUrl: `/api/v1/assets/${audio.id}/timeline`,
    });
    expect(chapters[1].duration).toBe(audio.duration);

    // 数据目录搬过：启动时把旧的绝对路径改过来
    const g = ctx.db.select().from(generatedAudio).where(eq(generatedAudio.assetId, audio.id)).get()!;
    const file = ctx.db.select().from(assets).where(eq(assets.id, audio.id)).get()!.filePath;
    ctx.db.update(generatedAudio).set({ dir: "/old/place" }).where(eq(generatedAudio.assetId, audio.id)).run();
    ctx.db.update(assets).set({ filePath: "/old/place/002.m4a" }).where(eq(assets.id, audio.id)).run();
    relocateGenerated(ctx.db, dirname(dirname(g.dir)));
    expect(ctx.db.select().from(assets).where(eq(assets.id, audio.id)).get()!.filePath).toBe(file);

    // 后台：声音 / 电子书 / 附件三块，资源上注明来源和声音
    const ad = await json(admin(`/works/${work.id}`));
    expect(ad.sound).toMatchObject({ kind: "generated", files: 2, convertible: true, reason: null, generated: { worker: "测试来源", voice: "Fake 中文", model: "tts-1" } });
    expect(ad.ebook).toMatchObject({ assetId: epub.id, fileName: "雨夜.epub" });
    expect(ad.attachments).toEqual({ work: [], episode: [] });
    expect(ad.episodes[1]).toMatchObject({ origin: "generated", assets: [{ origin: "generated", generated: { documentAssetId: epub.id, sourceName: "测试来源", voice: "Fake 中文" } }] });

    // 时间轴按章：从 0 开始，位置是 EPUB 里的地址 + 前后文
    const tl = await client(`/assets/${chapters[0].assets[0].id}/timeline`, { headers: { "accept-encoding": "gzip" } });
    expect(tl.headers.get("content-encoding")).toBe("gzip");
    const timeline = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await tl.arrayBuffer()))));
    expect(timeline).toMatchObject({ version: 1, documentAssetId: epub.id, format: "epub" });
    expect(timeline.segments.length).toBe(5);
    expect(timeline.segments[2]).toMatchObject({ text: "他推开门，走了进去！", locator: { href: "OEBPS/ch1.xhtml", text: { before: "那天晚上下着雨。", highlight: "他推开门，走了进去！", after: "" } } });
    let last = 0;
    for (const seg of timeline.segments) {
      expect(seg.start).toBeGreaterThanOrEqual(last);
      // 假来源：每个字 0.02 秒
      expect(seg.end - seg.start).toBeCloseTo(Math.max(0.1, seg.text.length * 0.02), 2);
      last = seg.end;
    }
    expect(timeline.duration).toBeCloseTo(chapters[0].duration, 2);
    const second = await json(client(audio.timelineUrl.replace("/api/v1", "")));
    expect(second.segments.length).toBe(4);
    expect(second.segments[0].start).toBeLessThan(1);
    expect((await client(`/assets/${chapters[0].assets[0].id}/timeline`, { headers: { "if-none-match": tl.headers.get("etag")! } })).status).toBe(304);
    expect((await client(`/assets/${epub.id}/timeline`)).status).toBe(404);

    // 音频本身：能播，元数据里写明 AI 合成
    expect((await client(`/assets/${audio.id}/stream`, { headers: { range: "bytes=0-3" } })).status).toBe(206);
    const probe = Bun.spawnSync(["ffprobe", "-v", "error", "-show_entries", "format=duration:format_tags", "-of", "json", file]);
    const info = JSON.parse(probe.stdout.toString());
    expect(Number(info.format.duration)).toBeCloseTo(audio.duration, 1);
    expect(info.format.tags).toMatchObject({ title: "第二章 天亮", ai_generated: "true", tts_voice: "fake-zh", comment: expect.stringContaining("AI-generated") });

    // 中间文件已清理，只剩产物
    expect(readdirSync(ctx.tts.dir(ctx.tts.get(j.id)!)).sort()).toEqual(["001.json", "001.m4a", "002.json", "002.m4a", "plan.json"]);
  });

  withFfmpeg("转好一章就能听一章：目录里每章的状态和整体进度", async () => {
    const { work, epub } = await libraryBook();
    const s = await addSource();
    ctx.tts.concurrency = 1;
    fake.delayMs = 30;
    const j = await generate(epub.id, s.id);
    while (job(j.id).doneChapters < 1 || fake.calls.length < 7) await Bun.sleep(5);
    const now = await workOf(work.id);
    expect(now.contents.map((c: any) => c.state)).toEqual(["ready", "working"]);
    expect(now.conversion).toMatchObject({ status: "running", done: 1, total: 2, worker: "测试来源", voice: "Fake 中文" });
    expect(items(now).map((e: any) => e.title)).toEqual(["第一章 雨夜"]);
    await post(`/tts/jobs/${j.id}/pause`);
    const paused = await workOf(work.id);
    expect(paused.conversion.status).toBe("paused");
    expect(paused.contents.map((c: any) => c.state)).toEqual(["ready", "waiting"]);
    // 取消：已经能听的章也拿掉
    await post(`/tts/jobs/${j.id}/cancel`);
    const gone = await workOf(work.id);
    expect(gone.conversion).toBeNull();
    expect(gone.contents.map((c: any) => c.state)).toEqual(["none", "none"]);
    expect(items(gone)).toEqual([]);
    // 再生成：集 id 不变
    fake.delayMs = 0;
    await generate(epub.id, s.id);
    await ctx.tts.idle();
    expect(items(await workOf(work.id))[0].id).toBe(items(now)[0].id);
  });

  withFfmpeg("换声音重新生成：旧的留到新的全部完成，再一次换过去，集 id 不变", async () => {
    const { work, epub } = await libraryBook();
    const s = await addSource();
    const first = await generate(epub.id, s.id);
    await ctx.tts.idle();
    const before = items(await workOf(work.id));
    ctx.tts.concurrency = 1;
    fake.calls = [];
    fake.delayMs = 30;
    const second = await generate(epub.id, s.id, "fake-en");
    while (job(second.id).doneChapters < 1) await Bun.sleep(5);
    const during = await workOf(work.id);
    expect(items(during)).toEqual(before);
    expect(during.contents.map((c: any) => c.state)).toEqual(["ready", "ready"]);
    expect(during.conversion).toMatchObject({ done: 1, voice: "fake-en" });
    await ctx.tts.idle();
    const after = items(await workOf(work.id));
    expect(after.map((e: any) => e.id)).toEqual(before.map((e: any) => e.id));
    expect(after.map((e: any) => [e.assets.length, e.assets[0].voice])).toEqual([[1, "fake-en"], [1, "fake-en"]]);
    expect(after[0].assets[0].id).not.toBe(before[0].assets[0].id);
    expect(existsSync(ctx.tts.dir(job(first.id)))).toBe(false);
    // 取消重新生成：以前的不受影响
    const third = await generate(epub.id, s.id);
    while (job(third.id).doneChapters < 1) await Bun.sleep(5);
    await post(`/tts/jobs/${third.id}/cancel`);
    expect(items(await workOf(work.id))).toEqual(after);
  });

  withFfmpeg("重新扫描不会删掉转好的章；文档消失时一起删除，放回来一起恢复；改了文件夹名也跟着", async () => {
    // 另放一部作品：媒体库整个变空会被当成离线，不做任何改动
    mkdirSync(join(media, "别的书"));
    writeFileSync(join(media, "别的书", "a.epub"), makeEpub(SAMPLE_CHAPTERS.slice(1)));
    const { work, epub } = await libraryBook();
    const s = await addSource();
    await generate(epub.id, s.id);
    await ctx.tts.idle();
    const before = items(await workOf(work.id));

    // 媒体目录没变：重新扫描、甚至强制重读元数据，都还在
    expect((await scan()).removed).toBe(0);
    await json(post(`/libraries/${ctx.libraries.list()[0]!.id}/scan?wait=1`, { reprobe: true }));
    expect(items(await workOf(work.id))).toEqual(before);

    // 文档拿走：跟着变墓碑
    renameSync(join(media, "雨夜", "雨夜.epub"), join(root, "雨夜.epub"));
    await scan();
    expect((await workOf(work.id)).deleted ?? (await client(`/works/${work.id}`)).status).toBeTruthy();
    const states = () => ctx.db.select().from(episodes).where(eq(episodes.origin, "generated")).all().map((e) => e.deletedAt != null);
    expect(states()).toEqual([true, true]);

    // 放回来（30 天内）：id 不变
    renameSync(join(root, "雨夜.epub"), join(media, "雨夜", "雨夜.epub"));
    await scan();
    expect(states()).toEqual([false, false]);
    expect(items(await workOf(work.id)).map((e: any) => [e.id, e.assets[0].id])).toEqual(before.map((e: any) => [e.id, e.assets[0].id]));
    renameSync(join(media, "雨夜"), join(media, "雨夜（精校）"));
    await scan();
    const moved = (await json(client("/works"))).items.find((x: any) => x.title.startsWith("雨夜"));
    expect(items(await workOf(moved.id)).map((e: any) => e.id)).toEqual(before.map((e: any) => e.id));
  });

  withFfmpeg("作品已经有自己的音频：不能转，后台说清楚原因", async () => {
    mkdirSync(join(media, "混合"), { recursive: true });
    writeFileSync(join(media, "混合", "混合.epub"), makeEpub(SAMPLE_CHAPTERS));
    tone(join(media, "混合", "第一集.m4a"));
    tone(join(media, "混合", "第二集.m4a"));
    await scan();
    const w = (await json(client("/works"))).items.find((x: any) => x.title === "混合");
    expect(w).toMatchObject({ episodeCount: 3, itemCount: 2 });
    const d = await json(admin(`/works/${w.id}`));
    expect(d.sound).toMatchObject({ kind: "own", files: 2, convertible: false, reason: { code: "has_media" } });
    // 有自己的录音也给目录
    expect(d.contents.length).toBe(2);
    const own = d.episodes.flatMap((e: any) => e.assets).find((a: any) => a.mediaType === "audio");
    expect(own).toMatchObject({ aiGenerated: false, timelineUrl: null, voice: null });
    const s = await addSource();
    const res = await post("/tts/jobs", { assetId: d.ebook.assetId, sourceId: s.id, voice: "fake-zh" });
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("has_media");
  });

  test("多本 EPUB 没有电子书：设成电子书才能转", async () => {
    mkdirSync(join(media, "合集"));
    writeFileSync(join(media, "合集", "甲.epub"), makeEpub(SAMPLE_CHAPTERS));
    writeFileSync(join(media, "合集", "乙.epub"), makeEpub(SAMPLE_CHAPTERS));
    await scan();
    const w = (await json(client("/works"))).items.find((x: any) => x.title === "合集");
    const d = await json(admin(`/works/${w.id}`));
    expect(d.ebook).toBeNull();
    expect(d.contents).toBeNull();
    const s = await addSource();
    const id = d.episodes[0].assets[0].id;
    expect((await json(post("/tts/jobs", { assetId: id, sourceId: s.id, voice: "fake-zh" }))).error.code).toBe("not_book");
    const set = await json(admin(`/works/${w.id}/documents`, { method: "PUT", body: JSON.stringify({ changes: [{ assetId: id, place: "book" }] }) }));
    expect(set.ebook.assetId).toBe(id);
    expect(set.contents.length).toBe(2);
  });

  test("坏的 EPUB：详情照常返回，没有目录；换成好的再扫描就有了", async () => {
    mkdirSync(join(media, "坏书"));
    writeFileSync(join(media, "坏书", "坏书.epub"), "这不是 zip");
    await scan();
    const w = (await json(client("/works"))).items.find((x: any) => x.title === "坏书");
    const res = await client(`/works/${w.id}`);
    expect(res.status).toBe(200);
    expect((await json(res)).contents).toBeNull();
    // 记下来了，不会每次请求都再解析
    expect(ctx.db.select().from(bookContents).all().map((r) => r.chapters)).toEqual([null]);
    writeFileSync(join(media, "坏书", "坏书.epub"), makeEpub(SAMPLE_CHAPTERS));
    await scan();
    expect((await workOf(w.id)).contents.length).toBe(2);
    // 之后只查库，不碰文件
    ctx.tts.contents.waitMs = 0;
    expect((await workOf(w.id)).contents.length).toBe(2);
  });

  test("目录解析得慢：先不给目录，解析完刷新作品", async () => {
    mkdirSync(join(media, "慢书"));
    writeFileSync(join(media, "慢书", "慢书.epub"), makeEpub(SAMPLE_CHAPTERS));
    await scan();
    const w = (await json(client("/works"))).items.find((x: any) => x.title === "慢书");
    // 前面还有别的书在解析
    (ctx.tts.contents as any).tail = Bun.sleep(100);
    ctx.tts.contents.waitMs = 10;
    expect((await workOf(w.id)).contents).toBeNull();
    while (ctx.db.select().from(bookContents).all().length === 0) await Bun.sleep(5);
    await Bun.sleep(5);
    const after = await workOf(w.id);
    expect(after.contents.length).toBe(2);
    expect(after.updatedAt > w.updatedAt).toBe(true);
  });

  withFfmpeg("暂停后从断点继续：已合成的句子不重做；服务端重启后接着做", async () => {
    const { epub } = await libraryBook();
    const s = await addSource();
    fake.delayMs = 30;
    ctx.tts.concurrency = 1;
    const j = await json(post("/tts/jobs", { assetId: epub.id, sourceId: s.id, voice: "fake-zh" }));
    while (job(j.id).doneChars === 0 || fake.calls.length < 3) await Bun.sleep(5);
    const paused = await json(post(`/tts/jobs/${j.id}/pause`));
    expect(paused.status).toBe("paused");
    const doneBefore = job(j.id).doneChars;
    expect(doneBefore).toBeGreaterThan(0);
    expect(doneBefore).toBeLessThan(job(j.id).totalChars);
    const callsBefore = fake.calls.length;

    // 模拟重启：标成 running（像进程被杀时那样），新的上下文 start() 后放回队列接着做
    ctx.db.update(ttsJobs).set({ status: "running" }).where(eq(ttsJobs.id, j.id)).run();
    await ctx.tts.stop();
    const before = fake;
    await boot();
    fake.calls = [];
    ctx.tts.start();
    await Bun.sleep(1);
    await ctx.tts.idle();
    expect(job(j.id).status).toBe("done");
    // 新的一轮只合成了剩下的句子（暂停时正在合成的那一句会重做）
    expect(fake.calls.length).toBe(9 - (callsBefore - 1));
    expect(new Set([...before.calls.slice(0, callsBefore - 1), ...fake.calls]).size).toBe(9);

    // 继续：paused → queued
    expect((await json(post(`/tts/jobs/${j.id}/resume`))).status).toBe("done");
  });

  withFfmpeg("转到一半服务端升级、分句规则变了：照开始时写下的 plan.json 接着转，不混用两种切法", async () => {
    const { epub } = await libraryBook();
    const s = await addSource();
    fake.delayMs = 30;
    ctx.tts.concurrency = 1;
    const j = await json(post("/tts/jobs", { assetId: epub.id, sourceId: s.id, voice: "fake-zh" }));
    while (fake.calls.length < 2) await Bun.sleep(5);
    await post(`/tts/jobs/${j.id}/pause`);
    // 装作任务是老版本建的：第二章的句子切得和现在不一样
    const file = join(ctx.tts.dir(job(j.id)), "plan.json");
    const plan = await Bun.file(file).json();
    const old = plan.chapters[1].sentences.flatMap((x: any) => [{ ...x, text: x.text.slice(0, 2), after: x.text.slice(2) }, { ...x, text: x.text.slice(2), before: x.before + x.text.slice(0, 2) }]);
    plan.chapters[1].sentences = old;
    await Bun.write(file, JSON.stringify(plan));
    await post(`/tts/jobs/${j.id}/resume`);
    await ctx.tts.idle();
    expect(job(j.id).status).toBe("done");
    expect(fake.calls.slice(-old.length)).toEqual(old.map((x: any) => x.text));
    const rows = ctx.db.select().from(generatedAudio).all().sort((a, b) => a.chapter - b.chapter);
    const timeline = await json(client(`/assets/${rows[1]!.assetId}/timeline`));
    expect(timeline.segments.map((x: any) => x.text)).toEqual(old.map((x: any) => x.text));
  });

  withFfmpeg("取消：中间文件删掉，不挂任何资源；之后可以重新生成", async () => {
    const { epub } = await libraryBook();
    const s = await addSource();
    fake.delayMs = 30;
    const j = await json(post("/tts/jobs", { assetId: epub.id, sourceId: s.id, voice: "fake-zh" }));
    while (fake.calls.length < 2) await Bun.sleep(5);
    expect((await json(post(`/tts/jobs/${j.id}/cancel`))).status).toBe("cancelled");
    expect(existsSync(ctx.tts.dir(job(j.id)))).toBe(false);
    expect(ctx.db.select().from(generatedAudio).all()).toEqual([]);
    fake.delayMs = 0;
    expect((await post("/tts/jobs", { assetId: epub.id, sourceId: s.id, voice: "fake-zh" })).status).toBe(201);
    await ctx.tts.idle();
    expect(ctx.db.select().from(generatedAudio).all().length).toBe(2);
  });

  withFfmpeg("出错：暂时性错误重试，Key 不对立即停下并显示原因；改好后继续", async () => {
    const { epub } = await libraryBook();
    const s = await addSource();
    // 第 2、3 次调用 503，重试后成功
    fake.failWith = (n) => (n === 1 || n === 2 ? flaky() : null);
    const j1 = await json(post("/tts/jobs", { assetId: epub.id, sourceId: s.id, voice: "fake-zh" }));
    await ctx.tts.idle();
    expect(job(j1.id).status).toBe("done");

    fake.calls = [];
    fake.failWith = (n) => (n >= 4 ? authError() : null);
    ctx.tts.concurrency = 1;
    const j2 = await json(post("/tts/jobs", { assetId: epub.id, sourceId: s.id, voice: "fake-en" }));
    await ctx.tts.idle();
    expect(fake.calls.length).toBe(5); // 不重试
    const failed = (await json(admin("/tts/jobs", { headers: { "accept-language": "en" } }))).items.find((x: any) => x.id === j2.id);
    expect(failed).toMatchObject({ status: "error", error: "The key is wrong or lacks permission (401): Incorrect API key" });

    fake.failWith = null;
    expect((await json(post(`/tts/jobs/${j2.id}/resume`))).status).toMatch(/queued|running/);
    await ctx.tts.idle();
    expect(job(j2.id).status).toBe("done");
    // 重新生成替换了旧的，旧产物目录删掉
    expect(ctx.db.select().from(generatedAudio).all().map((g) => g.voice)).toEqual(["fake-en", "fake-en"]);
    expect(existsSync(ctx.tts.dir(job(j1.id)))).toBe(false);
  });

  withFfmpeg("连不上电脑：状态是 offline，不是出错；连上后继续", async () => {
    const { work, epub } = await libraryBook();
    const s = await addSource();
    fake.failWith = () => new TtsError(msg("连不上语音服务：{error}", { error: "ECONNREFUSED" }), true);
    const j = await generate(epub.id, s.id);
    await ctx.tts.idle();
    expect((await workOf(work.id)).conversion).toMatchObject({ status: "offline", done: 0, total: 2 });
    expect((await json(admin("/tts/jobs"))).items[0]).toMatchObject({ status: "error", offline: true });
    fake.failWith = null;
    await post(`/tts/jobs/${j.id}/resume`);
    await ctx.tts.idle();
    expect((await workOf(work.id)).itemCount).toBe(2);
  });

  withFfmpeg("后台可以删除有声书（媒体库作品也可以），产物目录一起删；转好的章不能单独改", async () => {
    const { work, epub } = await libraryBook();
    const s = await addSource();
    await generate(epub.id, s.id);
    await ctx.tts.idle();
    const g = ctx.db.select().from(generatedAudio).get()!;
    const chapter = items(await workOf(work.id))[0];
    expect((await admin(`/assets/${g.assetId}`, { method: "PATCH", body: JSON.stringify({ role: "primary" }) })).status).toBe(409);
    expect((await admin(`/episodes/${chapter.id}`, { method: "PATCH", body: JSON.stringify({ title: "x" }) })).status).toBe(409);
    expect((await admin(`/episodes/${chapter.id}`, { method: "DELETE" })).status).toBe(409);
    // 已经转了的电子书不能换成别的
    expect((await admin(`/works/${work.id}/documents`, { method: "PUT", body: JSON.stringify({ changes: [{ assetId: epub.id, place: "work" }] }) })).status).toBe(409);
    expect((await admin(`/assets/${g.assetId}`, { method: "DELETE" })).status).toBe(204);
    expect(existsSync(g.dir)).toBe(false);
    expect((await workOf(work.id)).episodes.map((e: any) => [e.role, e.assets.length])).toEqual([["documents", 1]]);
    // 媒体库文件还是不能删
    expect((await admin(`/assets/${epub.id}`, { method: "DELETE" })).status).toBe(409);
  });

  withFfmpeg("上传的作品：删掉 EPUB（或它所在的集），转好的章一起删除", async () => {
    const s = await addSource();
    for (const target of ["asset", "episode"] as const) {
      const w = await json(post("/works", { title: "上传的书" }));
      const ep = await json(post(`/works/${w.id}/episodes`, { title: "全文" }));
      const up = await json(admin(`/episodes/${ep.episodes[0].id}/assets?fileName=book.epub`, { method: "PUT", body: makeEpub(SAMPLE_CHAPTERS) }));
      expect(up.ebook).toMatchObject({ fileName: "book.epub" });
      await generate(up.ebook.assetId, s.id);
      await ctx.tts.idle();
      expect((await workOf(w.id)).itemCount).toBe(2);
      expect((await admin(target === "asset" ? `/assets/${up.ebook.assetId}` : `/episodes/${ep.episodes[0].id}`, { method: "DELETE" })).status).toBe(204);
      expect(await workOf(w.id)).toMatchObject({ itemCount: target === "asset" ? 1 : 0, contents: null });
    }
  });

  withFfmpeg("后台试听转好的章：要登录、支持 Range；用户自己的文件、删掉的章都是 404", async () => {
    const { epub } = await libraryBook();
    mkdirSync(join(media, "录音"));
    tone(join(media, "录音", "a.m4a"));
    await scan();
    const s = await addSource();
    const { id: jobId } = await generate(epub.id, s.id);
    await ctx.tts.idle();
    const id = ctx.db.select().from(generatedAudio).get()!.assetId;
    const path = `/assets/${id}/stream`;
    const full = await admin(path);
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("audio/mp4");
    const bytes = new Uint8Array(await full.arrayBuffer());
    const part = await admin(path, { headers: { range: "bytes=4-7" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 4-7/${bytes.length}`);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(bytes.slice(4, 8));
    expect((await admin(path, { headers: { range: `bytes=${bytes.length}-` } })).status).toBe(416);
    expect((await admin(path, { method: "HEAD" })).status).toBe(200);
    // <audio> 带不了自定义请求头，只有 Cookie 也要能放
    expect((await app.request(`${BASE}/admin/api${path}`, { headers: { cookie } })).status).toBe(200);

    // 没登录、拿设备令牌来的
    const url = `${BASE}/admin/api${path}`;
    expect((await app.request(url)).status).toBe(401);
    const token = "device-token-for-test";
    ctx.db.insert(devices).values({ id: "dev", name: "手机", tokenHash: sha256(token), createdAt: Date.now() } as any).run();
    setSetting(ctx.db, "accessMode", "private");
    expect((await client(path, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await app.request(url, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    expect((await app.request(`${url}?access_token=${token}`)).status).toBe(401);

    const own = ctx.db.select().from(assets).where(eq(assets.fileName, "a.m4a")).get()!.id;
    for (const other of [own, epub.id, "nope"]) expect((await admin(`/assets/${other}/stream`)).status).toBe(404);
    // 产物目录以外的路径不放
    const file = ctx.db.select().from(assets).where(eq(assets.id, id)).get()!.filePath;
    writeFileSync(join(root, "outside.m4a"), "x");
    ctx.db.update(assets).set({ filePath: join(root, "outside.m4a") }).where(eq(assets.id, id)).run();
    expect((await admin(path)).status).toBe(404);
    ctx.db.update(assets).set({ filePath: file }).where(eq(assets.id, id)).run();
    await ctx.tts.remove(jobId);
    expect((await admin(path)).status).toBe(404);
  });

  test("作品列表的 convertible 和详情一致：没有电子书、有自己的录音、已经转了的", async () => {
    const book = makeEpub(SAMPLE_CHAPTERS);
    for (const [dir, files] of Object.entries({ 只有书: ["a.epub"], 书和录音: ["书和录音.epub", "1.mp3"], 只有录音: ["1.mp3"], 只有文稿: ["a.pdf"], 两本: ["甲.epub", "乙.epub"], 坏的: ["坏的.epub"] })) {
      mkdirSync(join(media, dir));
      for (const f of files) writeFileSync(join(media, dir, f), f.endsWith(".epub") && dir !== "坏的" ? book : "x");
    }
    await scan();
    const parsed = () => ctx.db.select().from(bookContents).all().length;
    const list = (await json(admin("/works"))).items;
    // 不为列表解析 EPUB
    expect(parsed()).toBe(0);
    const yes = list.filter((w: any) => w.convertible).map((w: any) => w.title).sort();
    expect(yes).toEqual(["只有书", "坏的"].sort());
    for (const w of list) expect([w.title, (await json(admin(`/works/${w.id}`))).sound.convertible]).toEqual([w.title, w.convertible]);
    if (!hasFfmpeg) return;
    // 转好以后还能换声音重新转
    const w = list.find((x: any) => x.title === "只有书");
    const s = await addSource();
    await generate((await json(admin(`/works/${w.id}`))).ebook.assetId, s.id);
    await ctx.tts.idle();
    expect((await json(admin("/works"))).items.find((x: any) => x.id === w.id).convertible).toBe(true);
  });

  test("实测速度：重启、暂停过的按每个字换算；做得太少的不算", () => {
    // 整本 1000 字、500 秒音频；一次跑完用了 250 秒 → 1 小时成品要 1800 秒
    expect(secondsPerAudioHour({ doneChars: 1000, audioSeconds: 500, runChars: 1000, runMs: 250_000 })).toBe(1800);
    // 同样的速度，重启后只做了后 400 字（100 秒）：结果一样
    expect(secondsPerAudioHour({ doneChars: 1000, audioSeconds: 500, runChars: 400, runMs: 100_000 })).toBe(1800);
    // 重启后只剩两句：主要是启动时间，不算
    expect(secondsPerAudioHour({ doneChars: 1000, audioSeconds: 500, runChars: 20, runMs: 30_000 })).toBeNull();
    expect(secondsPerAudioHour({ doneChars: 0, audioSeconds: 0, runChars: 0, runMs: 0 })).toBeNull();
  });

  withFfmpeg("来源列表带实测速度：没转过是 null；取最近测得准的一次；暂停再继续也对", async () => {
    const { epub } = await libraryBook();
    const s = await addSource();
    const speeds = async () => {
      const r = await json(admin("/tts/sources"));
      return [r.items[0].secondsPerAudioHour, r.builtin.secondsPerAudioHour];
    };
    expect(await speeds()).toEqual([null, null]);
    // 每个字 2 秒音频：全书约两分钟
    fake = new FakeSynth(2);
    fake.delayMs = 40;
    ctx.tts.concurrency = 1;
    const j = await generate(epub.id, s.id);
    while (fake.calls.length < 3) await Bun.sleep(5);
    await post(`/tts/jobs/${j.id}/pause`);
    expect(await speeds()).toEqual([null, null]);
    await post(`/tts/jobs/${j.id}/resume`);
    await ctx.tts.idle();
    const done = job(j.id);
    expect(done.runChars).toBeLessThan(done.doneChars);
    // 累计时长算上句间静音，和成品的总长一致
    const total = ctx.db.select().from(assets).where(eq(assets.origin, "generated")).all().reduce((n, a) => n + a.duration!, 0);
    expect(done.audioSeconds).toBeCloseTo(total, 1);
    const [speed] = await speeds();
    expect(speed).toBe(secondsPerAudioHour(done)!);
    expect(speed).toBeGreaterThan(0);
    // 之后一次只做了一点点：还用上一次的
    ctx.db.insert(ttsJobs).values({ ...done, id: "short", runChars: 1, runMs: 60_000, updatedAt: Date.now() + 1000 }).run();
    expect(await speeds()).toEqual([speed, null]);
  });

  test("试听：合成文档开头几句，原样返回音频", async () => {
    const { epub } = await libraryBook();
    const s = await addSource();
    const res = await post("/tts/preview", { assetId: epub.id, sourceId: s.id, voice: "fake-zh" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/wav");
    expect(fake.calls.length).toBe(1);
    expect(fake.calls[0]!.startsWith("第一章 雨夜那天晚上下着雨。")).toBe(true);
    expect(ctx.tts.list()).toEqual([]);
  });

  test("没有可读文字、不是 EPUB：说清楚原因", async () => {
    const { epub } = await libraryBook("空书", [{ file: "a.xhtml", title: "封面", body: `<p><img src="c.jpg"/></p>` }]);
    const s = await addSource();
    const res = await admin("/tts/jobs", { method: "POST", body: JSON.stringify({ assetId: epub.id, sourceId: s.id, voice: "v" }), headers: { "accept-language": "zh" } });
    if (hasFfmpeg) {
      expect(res.status).toBe(422);
      expect(((await res.json()) as any).error).toEqual({ code: "no_text", message: "这个 EPUB 里没有可朗读的文字" });
    }
    const code = async () => ((await (await admin(`/tts/estimate/${epub.id}`)).json()) as any).error.code;
    expect(await code()).toBe("no_text");
    writeFileSync(join(media, "空书/雨夜.epub"), "这不是 EPUB");
    expect(await code()).toBe("unreadable");
    expect((await post("/tts/jobs", { assetId: "nope", sourceId: s.id, voice: "v" })).status).toBe(404);
  });

  test("没有 ffmpeg（TINGVIA_FFMPEG 指向不存在的文件）：后台提示，不能开始任务", async () => {
    await ctx.tts.stop();
    await boot({ TINGVIA_FFMPEG: join(root, "no-such-ffmpeg") });
    expect((await json(admin("/tts/sources"))).ffmpeg).toBe(false);
    const { epub } = await libraryBook();
    const s = await addSource();
    const res = await admin("/tts/jobs", { method: "POST", body: JSON.stringify({ assetId: epub.id, sourceId: s.id, voice: "v" }), headers: { "accept-language": "zh" } });
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toEqual({
      code: "ffmpeg_missing",
      message: "服务端没有安装 ffmpeg，无法合并音频。Docker 镜像已自带；其他部署方式请先安装 ffmpeg（或用 TINGVIA_FFMPEG 指定路径）",
    });
  });
});
