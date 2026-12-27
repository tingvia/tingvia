import { describe, expect, test } from "bun:test";
import { alignRecording } from "../web/src/listenRead/align";
import { newBrowse, reduceBrowse, savesPosition, settlesAt, type Browse, type BrowseEvent } from "../web/src/listenRead/browse";
import { bookSpot, chapterTarget, listenTarget, openingBookSpot, openingListenTarget, relocate, resumeTarget, type Reading } from "../web/src/listenRead/convert";
import { hrefKey, matchSentence, squash } from "../web/src/listenRead/location";
import { bookOf, chapterAt, chapterOfReading, chapterOnAir, chapterStarts, contentsRows, hasSound, isLinked, items, nextUp, previousEpisode, workAttachments } from "../web/src/listenRead/structure";
import { indexOfLocation, nearestAt, parseTimeline, sentenceAt, speakingAt, type Timeline } from "../web/src/listenRead/timeline";
import type { Progress } from "../web/src/player/progressRule";
import { Zip } from "../web/src/reader/epub/zip";
import type { Asset, BookChapter, Episode, WorkDetail } from "../web/src/types";
import { makeEpub, SAMPLE_CHAPTERS } from "./tts-fixtures";

// 网页收听的听读合一：不用开浏览器就能测的纯逻辑

// ───────────── 造数据 ─────────────

const asset = (id: string, more: Partial<Asset> = {}): Asset => ({
  id, role: "primary", mediaType: "audio", mimeType: "audio/mp4", title: null, fileName: `${id}.m4a`, fileSize: 1, duration: 100, chapters: null, timelineGroup: null,
  streamUrl: `/${id}`, downloadUrl: `/${id}`, scope: "episode", isBook: false, timelineUrl: `/${id}/timeline`, aiGenerated: true, ...more,
});
const book = asset("book", { mediaType: "epub", fileName: "书.epub", scope: "work", isBook: true, timelineUrl: undefined, aiGenerated: undefined });
const episode = (id: string, index: number, assets: Asset[], more: Partial<Episode> = {}): Episode => ({ id, index, title: id, description: null, duration: 100, role: "item", text: null, assets, ...more });
const container = episode("docs", 1, [book, asset("map", { mediaType: "pdf", scope: "work", aiGenerated: undefined })], { role: "documents" });
const generated = (chapter: number, audio = `a${chapter}`) => episode(`e${chapter}`, chapter + 1, [asset(audio)], { text: { documentId: "book", href: `c${chapter}.xhtml`, chapter } });
const work = (episodes: Episode[], contents: BookChapter[] | null, more: Partial<WorkDetail> = {}): WorkDetail => ({
  id: "w", title: "书", subtitle: null, author: null, narrator: null, kind: "ebook", tags: [], seriesName: null, seriesIndex: null, coverUrl: null,
  episodeCount: episodes.length, itemCount: 0, updatedAt: "", description: null, episodes, contents, conversion: null, ...more,
});
/** n 章，ready 里的转好了 */
const book4 = (ready: number[], n = 4) =>
  work([container, ...ready.map((c) => generated(c))], Array.from({ length: n }, (_, i): BookChapter => ({ title: `第${i + 1}章`, href: `c${i}.xhtml`, anchor: null, chars: 10, episodeId: ready.includes(i) ? `e${i}` : null, state: ready.includes(i) ? "ready" : "waiting" })));

const lines: Timeline = [
  { start: 0, end: 1, text: "晚上，下雨。", href: "c0.xhtml", before: "" },
  { start: 1.25, end: 2, text: "他笑了。", href: "c0.xhtml", before: "晚上，下雨。" },
  { start: 2.25, end: 4, text: "门开着，外面很黑。", href: "c0.xhtml", before: "" },
  { start: 4.25, end: 5, text: "他笑了。", href: "c0.xhtml", before: "门开着，外面很黑。" },
];
const timelines = async (a: Asset) => (a.id === "a0" ? lines : null);
const none = async () => null;
const heard = (episodeId: string, position: number, updatedAt: number, more: Partial<Progress> = {}): Progress => ({ workId: "w", episodeId, assetId: episodeId.replace("e", "a"), position, duration: 100, updatedAt, ...more });
const read = (href: string, highlight: string | null, updatedAt: number): Reading => ({ documentId: "book", workId: "w", updatedAt, location: { href, text: highlight ? { highlight } : undefined } });

// ───────────── 结构 ─────────────

describe("作品结构", () => {
  test("容器不算一集：目录、上一集、下一集都跳过，哪怕 index 和第 1 章一样", () => {
    const w = book4([0, 1]);
    expect(items(w).map((e) => e.id)).toEqual(["e0", "e1"]);
    expect(bookOf(w)?.id).toBe("book");
    expect(workAttachments(w).map((a) => a.id)).toEqual(["map"]);
    expect(previousEpisode(w, "e0")).toBeNull();
    expect(previousEpisode(w, "e1")?.id).toBe("e0");
    expect(contentsRows(w).map((r) => [r.number, r.episode?.id ?? null])).toEqual([[1, "e0"], [2, "e1"], [3, null], [4, null]]);
  });

  test("没转好的章不跳过，停在它前面；最后一章之后才算完", () => {
    const w = book4([0, 2, 3]);
    expect(nextUp(w, "e0")).toEqual({ kind: "unready", chapter: 1, title: "第2章" });
    expect(nextUp(w, "e2")).toMatchObject({ kind: "episode", episode: { id: "e3" } });
    expect(nextUp(w, "e3")).toEqual({ kind: "end" });
    expect(nextUp(w, "不在了")).toEqual({ kind: "end" });
  });

  test("目录没读出来（contents 是 null）：按集的顺序放；还在转就不算听完", () => {
    const w = { ...book4([0, 1]), contents: null };
    expect(nextUp(w, "e0")).toMatchObject({ episode: { id: "e1" } });
    expect(nextUp(w, "e1")).toEqual({ kind: "end" });
    const converting = { ...w, conversion: { status: "running", done: 2, total: 4, etaSeconds: null, worker: "", voice: "" } as const };
    expect(nextUp(converting, "e1")).toEqual({ kind: "unready", chapter: null, title: null });
    expect(contentsRows(w).map((r) => r.episode?.id)).toEqual(["e0", "e1"]);
  });

  test("用户自己的录音：没有录音的章不算没转好，直接接下一集；转好后又加的录音排在前面", () => {
    const own = (id: string) => episode(id, 1, [asset(id, { aiGenerated: undefined, timelineUrl: null })]);
    const w = work([own("x"), container, own("y")], book4([]).contents);
    expect(nextUp(w, "x")).toMatchObject({ episode: { id: "y" } });
    // 中间夹着容器：按顺序重新数
    expect(contentsRows(w).map((r) => r.number)).toEqual([1, 2]);
    const both = { ...book4([0]), episodes: [own("x"), ...book4([0]).episodes] };
    expect(contentsRows(both).map((r) => r.episode?.id ?? null)).toEqual(["x", "e0", null, null, null]);
  });

  test("书里的位置 → 章：跨文件归到前面最近的章，同一个文件里看分界句和标题，对不上不猜", () => {
    const w = book4([]);
    expect(chapterAt(w, { href: "/c1.xhtml#x" })).toBe(1);
    expect(chapterAt(w, { href: "c1b.xhtml" }, ["cover.xhtml", "c0.xhtml", "c1.xhtml", "c1b.xhtml", "c2.xhtml"])).toBe(1);
    expect(chapterAt(w, { href: "cover.xhtml" }, ["cover.xhtml", "c0.xhtml"])).toBeNull();
    const one = work([container], ["甲", "乙", "丙"].map((title, i) => ({ title, href: "all.xhtml", anchor: i ? { highlight: `${title}章开头。` } : null, chars: 1, episodeId: null, state: "none" })));
    expect(chapterAt(one, { href: "all.xhtml", text: { highlight: "乙章开头。后面" } })).toBe(1);
    expect(chapterAt(one, { href: "all.xhtml", title: "丙" })).toBe(2);
    expect(chapterAt(one, { href: "all.xhtml", text: { highlight: "哪里都没有" } })).toBeNull();
  });
});

// ───────────── 真书的分章 ─────────────

describe("一章跨几个文件，一个文件里有几章", () => {
  // f0 封面；甲章从 f1 开头跨到 f2；f2 后半是乙章；丙章从 f2 靠后开始，跨 f3，到 f4 中间；丁章从 f4 中间开始；戊章从 f5 开头开始
  const order = ["f0", "f1", "f2", "f3", "f4", "f5"].map((f) => `OEBPS/${f}.html`);
  const chapter = (title: string, f: number, highlight?: string, before = ""): BookChapter => ({ title, href: `OEBPS/f${f}.html`, anchor: highlight ? { before, highlight } : null, chars: 10, episodeId: null, state: "none" });
  const contents = [chapter("甲", 1), chapter("卷二 · 乙", 2, "乙章第一句。"), chapter("丙", 2, "丙章第一句。"), chapter("丁", 4, "丁章第一句。"), chapter("戊", 5)];
  const w = work([container], contents);
  const at = (f: number, highlight?: string, title?: string) => ({ href: `OEBPS/f${f}.html`, text: highlight ? { highlight } : undefined, title });
  const lines = (...texts: string[]) => texts.map((text) => ({ text, before: "" }));

  test("不看文字就能定的：整个文件属于前面最近的章", () => {
    expect([0, 1, 3, 5].map((f) => chapterAt(w, at(f), order))).toEqual([null, 0, 2, 4]);
    // 不知道阅读顺序就不猜
    expect(chapterAt(w, at(3))).toBeNull();
  });

  test("文件前半截是上一章的：分界句、逐句时间、章名能分清，否则不猜", () => {
    expect(chapterAt(w, at(2, "乙章第一句。"), order)).toBe(1);
    expect(chapterAt(w, at(4, "他点点头。"), order)).toBeNull();
    expect(chapterAt(w, at(4, "他点点头。"), order, (c) => c === 2)).toBe(2);
    expect(chapterAt(w, at(4, "他点点头。", "丙"), order)).toBe(2);
    expect(chapterAt(w, at(2, "他点点头。", "乙"), order)).toBe(1);
  });

  test("打开着的文件：按句子数，每章从第几句开始", () => {
    const f2 = lines("甲章结尾。", "他点点头。", "乙章第一句。", "他点点头。", "丙章第一句。", "他点点头。");
    expect(chapterStarts(w, order[2]!, order, f2)).toEqual([{ chapter: 0, from: 0 }, { chapter: 1, from: 2 }, { chapter: 2, from: 4 }]);
    expect(chapterStarts(w, order[3]!, order, lines("一句。"))).toEqual([{ chapter: 2, from: 0 }]);
    expect(chapterStarts(w, order[5]!, order, lines("戊章。"))).toEqual([{ chapter: 4, from: 0 }]);
    expect(chapterStarts(w, order[0]!, order, lines("封面。"))).toEqual([]);
    expect(chapterStarts(w, order[2]!, order, lines("乙章第一句。"))).toBeNull();
  });

  test("标题在文件里出现过两次：分界用的是正文的句子，标题算进这一章；分界句重复时看前文、按顺序", () => {
    const same = work([container], [chapter("一", 1), chapter("二", 1, "共同的开头。", "二"), chapter("三", 1, "共同的开头。", "三")]);
    const page = [{ text: "一", before: "" }, { text: "二", before: "" }, { text: "共同的开头。", before: "二" }, { text: "三", before: "" }, { text: "共同的开头。", before: "三" }];
    expect(chapterStarts(same, order[1]!, order, page)).toEqual([{ chapter: 0, from: 0 }, { chapter: 1, from: 1 }, { chapter: 2, from: 3 }]);
  });

  test("听 ↔ 读跨文件：句子在章的后几个文件里也对得上；没给阅读顺序就靠存下来的章", async () => {
    const audio = episode("e", 1, [asset("a")], { text: { documentId: "book", href: "OEBPS/f2.html", chapter: 2 } });
    const spoken = work([container, audio], contents);
    const t: Timeline = [{ start: 0, end: 1, text: "丙章第一句。", href: "OEBPS/f2.html" }, { start: 5, end: 6, text: "中间。", href: "OEBPS/f3.html" }, { start: 9, end: 10, text: "丙章结尾。", href: "OEBPS/f4.html" }];
    const get = async () => t;
    expect(await bookSpot(spoken, { episodeId: "e", position: 5.5 }, get)).toMatchObject({ chapter: 2, location: { href: "OEBPS/f3.html" } });
    expect(await listenTarget(spoken, at(3, "中间。"), get, { order })).toMatchObject({ position: 5, chapter: 2, precision: "sentence" });
    expect(await listenTarget(spoken, at(4, "丙章结尾。"), get, { order })).toMatchObject({ position: 9 });
    expect(await listenTarget(spoken, at(4, "丁章第一句。"), get, { order })).toMatchObject({ kind: "unready", chapter: 3 });
    const reading: Reading = { documentId: "book", workId: "w", updatedAt: 9, chapter: 2, location: at(3, "中间。", "丙") };
    expect(chapterOfReading(spoken, reading)).toBe(2);
    expect(await openingListenTarget(spoken, undefined, reading, get)).toMatchObject({ position: 5 });
    // 分章变了：存下来的章不算数
    expect(chapterOfReading(spoken, { ...reading, chapter: 1 })).toBeNull();
  });
});

test("自己的录音和合成的章各放各的，不互相接着放", () => {
  const own = (id: string, index: number) => episode(id, index, [asset(id, { aiGenerated: undefined, timelineUrl: null })]);
  const w = { ...book4([0, 1], 2), episodes: [own("x", 1), own("y", 2), ...book4([0, 1], 2).episodes] };
  expect(nextUp(w, "x")).toMatchObject({ episode: { id: "y" } });
  expect(nextUp(w, "y")).toEqual({ kind: "end" });
  expect(previousEpisode(w, "e0")).toBeNull();
  expect(previousEpisode(w, "e1")?.id).toBe("e0");
  expect(nextUp(w, "e1")).toEqual({ kind: "end" });
});

// ───────────── 逐句时间 ─────────────

describe("逐句时间", () => {
  test("坏句子跳过，不认识的格式、没有能用的句子当作没有", () => {
    const seg = { start: 1, end: 2, text: "好。", locator: { href: "a", text: { before: "前" } } };
    expect(parseTimeline({ format: "epub", segments: [seg, { start: "x" }, null, { ...seg, start: 0.5, end: 0.8 }] })?.map((s) => s.start)).toEqual([0.5, 1]);
    for (const bad of [null, {}, { format: "pdf", segments: [seg] }, { segments: [] }, "<html>"]) expect(parseTimeline(bad)).toBeNull();
  });

  test("秒 → 句：停顿算前一句；句 → 秒：同样的话靠前文分", () => {
    expect([-1, 0, 1.1, 1.24, 3, 99].map((t) => sentenceAt(lines, t))).toEqual([0, 0, 0, 1, 2, 3]);
    expect(indexOfLocation(lines, { href: "c0.xhtml", text: { highlight: "他 笑了。", before: "外面很黑。" } })).toBe(3);
    expect(indexOfLocation(lines, { href: "c0.xhtml", text: { highlight: "没有这句" } })).toBeNull();
    expect(indexOfLocation(lines, { href: "c1.xhtml", text: { highlight: "他笑了。" } })).toBeNull();
    expect(matchSentence({ highlight: "很黑" }, lines)).toBe(2);
    expect(matchSentence({ highlight: "着。门开着，外面很黑。他笑" }, lines)).toBe(2);
    expect(hrefKey("/OEBPS/ch%201.xhtml#a")).toBe("OEBPS/ch 1.xhtml");
  });

  /** 每句录音对到页面上哪些字 */
  const onPage = (t: Timeline, href: string, page: { text: string; before?: string }[], from = 0) =>
    alignRecording(t, href, page, () => 0, () => from).map((s) => s && page.slice(s.first, s.last + 1).map((x, k) => squash(x.text).slice(k ? 0 : s.from, k === s.last - s.first ? s.to : undefined)).join("|"));
  const starts = (t: Timeline, href: string, page: { text: string; before?: string }[], from = 0) => alignRecording(t, href, page, () => 0, () => from).map((s) => s?.first ?? -1);

  test("对到页面上的句子：重复的话按顺序，缺一句不会跳到很远，从本章开头找起", () => {
    const page = [{ text: "他笑了。", before: "上一章" }, ...lines];
    expect(starts(lines, "c0.xhtml", page, 1)).toEqual([1, 2, 3, 4]);
    expect(starts(lines, "别的.xhtml", page)).toEqual([-1, -1, -1, -1]);
    const far = [lines[0]!, ...Array.from({ length: 60 }, (_, i) => ({ text: `别的${i}` })), { text: "他笑了。", before: "很远" }, lines[2]!];
    expect(starts(lines, "c0.xhtml", far)).toEqual([0, -1, 62, -1]);
  });

  test("分句规则升级以前转好的：旧的一句是现在的几句、半句，跨着两句，都照样对得上", () => {
    const cut = (text: string, at: number[]) => at.map((a, i) => ({ start: i, end: i + 1, text: text.slice(a, at[i + 1]).trim(), href: "c0.xhtml", before: text.slice(Math.max(0, a - 40), a) }));
    const merged = "他笑了．她走了．天黑了。他笑了．門開著．";
    expect(onPage(cut(merged, [0, 12]), "c0.xhtml", cut(merged, [0, 4, 8, 12, 16]))).toEqual(["他笑了．|她走了．|天黑了。", "他笑了．|門開著．"]);
    expect(onPage([{ start: 0, end: 1, text: "他笑了．門關著．", href: "c0.xhtml", before: "" }], "c0.xhtml", cut(merged, [0, 4, 8, 12, 16]))).toEqual([null]);
    const long = "So she sat on, with closed eyes, and half believed herself in Wonderland, though she knew.";
    expect(onPage(cut(long, [0, 41]), "c0.xhtml", cut(long, [0, 33, 73]))).toEqual(["Soshesaton,withclosedeyes,|andhalf", "believedherselfinWonderland,|thoughsheknew."]);
    expect(onPage(cut(long, [0, 33, 73]), "c0.xhtml", cut(long, [0]))).toEqual(["Soshesaton,withclosedeyes,", "andhalfbelievedherselfinWonderland,", "thoughsheknew."]);
  });

  test("存的位置是旧切法的一句，跨着现在的两句：取它开头在的那句，有几处一样的看前文", () => {
    const page = ["甲说，天色", "已经晚了，我们", "走吧。", "乙说，天色", "已经晚了，我们", "回家。"].map((text) => ({ text }));
    expect(matchSentence({ highlight: "天色已经晚了，", before: "乙说，" }, page)).toBe(3);
    expect(matchSentence({ highlight: "天色 已经晚了，" }, page)).toBe(0);
    expect(matchSentence({ highlight: "天色已经亮了，" }, page)).toBeNull();
    // 新切法的一句开头在旧的半句里：从那半句开始，不跳到里面第一个完整的旧句子
    const old = ["甲说，今天晚上的天色", "已经很晚了，我们", "走吧。"].map((text) => ({ text }));
    expect(matchSentence({ highlight: "今天晚上的天色已经很晚了，我们走吧。" }, old)).toBe(0);
    // 旧切法单独成一句的「Mr.」，现在在一句中间：前文要连着句子里它前面的一起比
    const mrs = ["I met Mr. Hall there.", "He saw Mr. Holmes today."].map((text) => ({ text, before: "" }));
    expect(matchSentence({ highlight: "Mr.", before: "He saw " }, mrs)).toBe(1);
    // 反过来：段落开头的「Mr. Holmes」，在旧的逐句时间里是「Mr.」加后半句，不能停在第一个「Mr.」
    const cut = ["Mr.", "Hall left.", "Mr.", "Holmes stayed."].map((text) => ({ text, before: "" }));
    expect(matchSentence({ highlight: "Mr. Holmes stayed.", before: "" }, cut)).toBe(2);
  });
});

// ───────────── 换算 ─────────────

describe("听 ↔ 读", () => {
  test("打开时谁新用谁", async () => {
    const w = book4([0]);
    expect(await openingBookSpot(w, undefined, undefined, timelines)).toBeNull();
    expect(await openingBookSpot(w, heard("e0", 4.5, 10), read("c0.xhtml", "晚上，下雨。", 5), timelines)).toMatchObject({ precision: "sentence", chapter: 0, location: { text: { highlight: "他笑了。", before: "门开着，外面很黑。" } } });
    const reading = read("c0.xhtml", "门开着，外面很黑。", 20);
    expect(await openingBookSpot(w, heard("e0", 4.5, 10), reading, timelines)).toBeNull();
    expect(await openingListenTarget(w, heard("e0", 4.5, 10), reading, timelines)).toMatchObject({ kind: "recording", episodeId: "e0", position: 2.25 });
    expect(await openingListenTarget(w, heard("e0", 4.5, 30), reading, timelines)).toBeNull();
    // 读到没转好的章
    expect(await openingListenTarget(w, undefined, read("c1.xhtml", "天亮了。", 1), timelines)).toEqual({ kind: "unready", chapter: 1, title: "第2章" });
    // 目录外的文件、换了一本书：各走各的
    expect(await openingListenTarget(w, undefined, read("cover.xhtml", null, 1), timelines)).toBeNull();
    expect(await openingListenTarget(w, undefined, { ...reading, documentId: "旧书" }, timelines)).toBeNull();
  });

  test("没有逐句时间：只对到章，不退回章首", async () => {
    const w = book4([0, 1]);
    expect(await bookSpot(w, { episodeId: "e0", position: 40 }, none)).toMatchObject({ precision: "chapter", location: { href: "c0.xhtml" } });
    expect(await openingListenTarget(w, heard("e0", 40, 1), read("c0.xhtml", "他笑了。", 2), none)).toBeNull();
    expect(await openingBookSpot(w, heard("e0", 40, 3), read("c0.xhtml", "他笑了。", 2), none)).toBeNull();
    expect(await listenTarget(w, { href: "c0.xhtml" }, none, { saved: heard("e0", 40, 1) })).toMatchObject({ position: 40, precision: "chapter" });
    expect(await listenTarget(w, { href: "c1.xhtml" }, none, { saved: heard("e0", 40, 1) })).toMatchObject({ episodeId: "e1", position: 0 });
  });

  test("自己的录音没有对应的章：对不上", async () => {
    const w = work([container, episode("x", 2, [asset("x", { aiGenerated: undefined })])], book4([]).contents);
    expect(await bookSpot(w, { episodeId: "x", position: 1 }, timelines)).toBeNull();
    expect(await openingListenTarget(w, undefined, read("c0.xhtml", "他笑了。", 1), timelines)).toBeNull();
    // 看过书以后点继续收听：还是接着自己的录音
    expect(await resumeTarget(w, heard("x", 50, 1, { assetId: "x" }), read("c0.xhtml", "他笑了。", 2), timelines)).toMatchObject({ kind: "episode", episodeId: "x", at: 50 });
  });

  test("继续收听：停在没转好的章前面，转好后从那一章开头；快听完的从头；听完的重来", async () => {
    const waiting = heard("e0", 100, 1, { awaiting: true });
    expect(await resumeTarget(book4([0]), waiting, undefined, timelines)).toMatchObject({ kind: "unready", chapter: 1, after: "e0" });
    expect(await resumeTarget(book4([0, 1]), waiting, undefined, timelines)).toEqual({ kind: "episode", episodeId: "e1", at: 0 });
    expect(await openingBookSpot(book4([0]), waiting, undefined, timelines)).toMatchObject({ chapter: 1, location: { href: "c1.xhtml" } });
    expect(await resumeTarget(book4([0]), heard("e0", 97, 1), undefined, timelines)).toMatchObject({ at: 0 });
    expect(await resumeTarget(book4([0]), heard("e0", 50, 1), undefined, timelines)).toMatchObject({ at: 50, assetId: "a0" });
    expect(await resumeTarget(book4([0]), heard("e0", 0, 1, { finished: true }), undefined, timelines)).toBeNull();
    expect(await resumeTarget(book4([0]), heard("没了", 5, 1), undefined, timelines)).toBeNull();
  });

  test("重新生成后音频换了：按上次那句找新的秒数，找不到不超过新的时长", async () => {
    const w = book4([0]);
    const old = heard("e0", 60, 1, { assetId: "旧音频", sentence: { href: "c0.xhtml", text: { highlight: "门开着，外面很黑。" } } });
    expect(await resumeTarget(w, old, undefined, timelines)).toEqual({ kind: "episode", episodeId: "e0", at: 2.25 });
    expect(await relocate(60, undefined, asset("a0", { duration: 30 }), timelines)).toBe(29);
    expect(await relocate(60, old.sentence, asset("别的"), timelines)).toBe(60);
  });
});

// ───────────── 浏览 ─────────────

describe("跳着看不算进度", () => {
  const run = (s: Browse<string>, ...events: [BrowseEvent<string>, number][]) => events.reduce((x, [e, at]) => reduceBrowse(x, e, at * 1000), s);
  const jumped = { type: "jumped" } as const;
  const turned = (forward = true) => ({ type: "turned", forward }) as const;
  const tick = { type: "tick" } as const;

  test("正在放：只有点了才改进度，撤销只给一次", () => {
    let b = run(newBrowse("playing"), [jumped, 0]);
    expect(savesPosition(newBrowse("playing"))).toBe(false);
    expect([b.browsing, b.bar, settlesAt(b)]).toEqual([true, true, null]);
    b = run(b, [turned(), 1], [turned(), 2], [turned(), 3], [tick, 999]);
    expect(b.browsing).toBe(true);
    b = run(b, [{ type: "dismissed" }, 999]);
    expect([b.browsing, b.bar, savesPosition(b)]).toEqual([true, false, false]);
    b = run(b, [jumped, 1000]);
    expect(b.bar).toBe(true);
    b = run(b, [{ type: "listened", previous: "原来" }, 1001]);
    expect([b.browsing, b.undo]).toEqual([false, "原来"]);
    expect(run(b, [{ type: "undoGone" }, 1002]).undo).toBeNull();
    // 自己翻走也算浏览
    b = run(b, [turned(), 1003]);
    expect(b.browsing).toBe(true);
    expect(run(b, [{ type: "returned" }, 1004]).browsing).toBe(false);
  });

  test("暂停着：顺着翻 2 页或停 30 秒转为正常，往回翻、切走重新算", () => {
    let b = run(newBrowse<string>("paused"), [turned(), 0]);
    expect([b.browsing, savesPosition(b)]).toEqual([false, true]);
    b = run(b, [jumped, 0], [turned(), 1], [turned(false), 2], [turned(), 3]);
    expect([b.browsing, savesPosition(b)]).toEqual([true, false]);
    b = run(b, [turned(), 4]);
    expect([b.browsing, b.bar, savesPosition(b)]).toEqual([false, false, true]);
    b = run(b, [jumped, 10]);
    expect(settlesAt(b)).toBe(40_000);
    b = run(b, [tick, 39], [turned(false), 39], [tick, 41], [{ type: "active", active: false }, 50]);
    expect(settlesAt(b)).toBeNull();
    b = run(b, [tick, 500], [{ type: "active", active: true }, 500], [tick, 529]);
    expect(b.browsing).toBe(true);
    expect(run(b, [tick, 530]).browsing).toBe(false);
    // 边放边跳，后来停下：从停下起算
    b = run(newBrowse<string>("playing"), [jumped, 601], [{ type: "audio", audio: "paused" }, 700]);
    expect(settlesAt(b)).toBe(730_000);
  });

  test("没有任何音频：不进浏览，位置照存", () => {
    let b = run(newBrowse<string>("none"), [jumped, 0]);
    expect([b.browsing, savesPosition(b)]).toEqual([false, true]);
    b = run(b, [{ type: "audio", audio: "playing" }, 1], [jumped, 2], [{ type: "audio", audio: "none" }, 3]);
    expect([b.browsing, savesPosition(b)]).toEqual([false, true]);
  });
});

test("EPUB 按段读：只取目录和用到的文件；坏文件报错", async () => {
  const data = makeEpub(SAMPLE_CHAPTERS);
  let bytes = 0;
  const zip = await Zip.open(async (a, b) => ((bytes += b - a), new Uint8Array(data.slice(a, b))), data.length);
  expect(new TextDecoder().decode((await zip.bytes("mimetype"))!)).toBe("application/epub+zip");
  expect(new TextDecoder().decode((await zip.bytes("OEBPS/ch2.xhtml"))!)).toContain("第二章 天亮");
  expect(await zip.bytes("没有")).toBeNull();
  await expect(Zip.open(async (a, b) => new Uint8Array(100).slice(a, b), 100)).rejects.toThrow("not a zip");
});

// ───────────── 自己的录音和电子书对上（第 8 节） ─────────────

describe("自己的录音 + 电子书", () => {
  // x：片头 0–10，第 3 章 10–40，广告，第 1 章 50–90；y：第 1 章的后半截 5–30。第 2、4 章没录
  const own = (id: string) => episode(id, 1, [asset(id, { aiGenerated: undefined })]);
  const spans: Record<number, BookChapter["recorded"]> = { 0: [{ episodeId: "x", start: 50, end: 90 }, { episodeId: "y", start: 5, end: 30 }], 2: [{ episodeId: "x", start: 10, end: 40 }] };
  const contents = book4([]).contents!.map((c, i): BookChapter => ({ ...c, state: "none", recorded: spans[i] ?? [] }));
  const w = work([container, own("x"), own("y")], contents);
  const s = (start: number, end: number, c: number, text: string, before = "") => ({ start, end, text, href: `c${c}.xhtml`, before });
  const x: Timeline = [s(10, 12, 2, "三章开头。"), s(12.5, 15, 2, "他点点头。", "三章开头。"), s(36, 40, 2, "三章结尾。"), s(50, 53, 0, "一章开头。"), s(53.2, 56, 0, "他点点头。", "一章开头。")];
  const y: Timeline = [s(5, 8, 0, "一章后半。"), s(8.5, 10, 0, "他点点头。", "一章后半。")];
  const get = async (a: Asset) => (a.id === "x" ? x : a.id === "y" ? y : null);
  const listened = (episodeId: string, position: number, updatedAt: number) => heard(episodeId, position, updatedAt, { assetId: episodeId });

  test("一集几章、顺序和书不同、一章跨几集：这一秒在念第几章；目录仍按集列，连播按集", () => {
    expect([5, 10, 39, 45, 60, 95].map((t) => chapterOnAir(w, "x", t))).toEqual([null, 2, 2, null, 0, null]);
    expect(chapterOnAir(w, "y", 6)).toBe(0);
    expect([0, 1, 2, 3].map((c) => hasSound(w, c))).toEqual([true, false, true, false]);
    expect(isLinked(w)).toBe(true);
    expect(isLinked(work([container, own("x")], contents.map((c) => ({ ...c, recorded: undefined }))))).toBe(false);
    expect(contentsRows(w).map((r) => r.episode?.id)).toEqual(["x", "y"]);
    expect(nextUp(w, "x")).toMatchObject({ episode: { id: "y" } });
    expect(nextUp(w, "y")).toEqual({ kind: "end" });
  });

  test("自己的录音不看 episode.text", () => {
    const old = work([container, { ...own("x"), text: { documentId: "book", href: "c1.xhtml", chapter: 1 } }], contents);
    expect(chapterOnAir(old, "x", 5)).toBeNull();
    expect(hasSound(old, 1)).toBe(false);
  });

  test("空档：短于 1.5 秒留着上一句，长的没有句子；片头、最后一句之后也没有", () => {
    expect([5, 11, 12.3, 14, 15.1, 30, 36, 45, 53.1].map((t) => speakingAt(x, t))).toEqual([-1, 0, 0, 1, -1, -1, 2, -1, 3]);
    expect([57, 58].map((t) => speakingAt(x, t))).toEqual([4, -1]);
    // 合成的章开头那一点点静音照旧算第一句
    expect(speakingAt([{ start: 0.3, end: 1, text: "一。", href: "a", before: "" }], 0)).toBe(0);
    expect([nearestAt(x, 34), nearestAt(x, 16), nearestAt(x, 25, 5)]).toEqual([2, 1, null]);
  });

  test("听 → 看：空档里取同一章最近的一句，不串到隔壁章；片头离得远就对不上", async () => {
    expect(await bookSpot(w, { episodeId: "x", position: 34 }, get)).toMatchObject({ chapter: 2, precision: "sentence", location: { text: { highlight: "三章结尾。" } } });
    expect(await bookSpot(w, { episodeId: "x", position: 48 }, get)).toMatchObject({ chapter: 0, location: { text: { highlight: "一章开头。" } } });
    // 离最后一句 34 秒：只到章
    expect(await bookSpot(w, { episodeId: "x", position: 90 }, get)).toMatchObject({ chapter: 0, precision: "chapter" });
    expect(await bookSpot(w, { episodeId: "x", position: 95 }, get)).toBeNull();
    expect(await bookSpot(w, { episodeId: "x", position: 20 }, none)).toMatchObject({ chapter: 2, precision: "chapter" });
  });

  test("看 → 听：同样的话按章分；一章在两集里都找；对不上取旁边的句子，再不行到这一章在录音里的开头", async () => {
    const at = (c: number, highlight: string, before?: string) => ({ href: `c${c}.xhtml`, text: { highlight, before } });
    expect(await listenTarget(w, at(2, "他点点头。", "三章开头。"), get)).toMatchObject({ episodeId: "x", position: 12.5, precision: "sentence" });
    expect(await listenTarget(w, at(0, "他点点头。", "一章开头。"), get)).toMatchObject({ episodeId: "x", position: 53.2 });
    expect(await listenTarget(w, at(0, "一章后半。"), get)).toMatchObject({ episodeId: "y", position: 5 });
    expect(await listenTarget(w, at(2, "没录到的一句。"), get, { near: [at(2, "也没有。"), at(2, "三章结尾。")] })).toMatchObject({ position: 36, precision: "sentence" });
    expect(await listenTarget(w, at(2, "没录到的一句。"), get)).toMatchObject({ episodeId: "x", position: 10, precision: "chapter" });
    expect(await listenTarget(w, at(1, "没录的章。"), get)).toEqual({ kind: "unrecorded", chapter: 1, title: "第2章" });
    expect(chapterTarget(w, 0)).toMatchObject({ episodeId: "x", position: 50 });
    expect(chapterTarget(w, 3)).toMatchObject({ kind: "unrecorded" });
  });

  test("继续听永远接着自己的录音：对得到一句才换过去，只到章、没录的都从上次听到的地方放", async () => {
    const last = listened("x", 14, 1);
    const from = (r: Reading) => resumeTarget(w, last, r, get);
    expect(await from(read("c0.xhtml", "一章后半。", 2))).toMatchObject({ episodeId: "y", at: 5 });
    expect(await from(read("c0.xhtml", "对不上的一句。", 2))).toMatchObject({ episodeId: "x", at: 14 });
    expect(await from(read("c1.xhtml", "没录的章。", 2))).toMatchObject({ episodeId: "x", at: 14 });
    // 第 2 章另外有合成的声音：也不换过去
    const both = { ...w, episodes: [...w.episodes, generated(1)], contents: contents.map((c, i) => (i === 1 ? { ...c, episodeId: "e1", state: "ready" as const } : c)) };
    const made = async (a: Asset) => (a.id === "a1" ? [s(0, 2, 1, "没录的章。")] : get(a));
    expect(await resumeTarget(both, last, read("c1.xhtml", "没录的章。", 2), made)).toMatchObject({ episodeId: "x", at: 14 });
    // 上次听的就是合成的：照合成的接着
    expect(await resumeTarget(both, heard("e1", 1, 1), read("c1.xhtml", "没录的章。", 2), made)).toMatchObject({ episodeId: "e1", at: 0 });
  });

  test("页面上的句子：一章一章地配，乱序也不串；一章隔成两段接着往下", () => {
    const page = ["甲。", "他点点头。", "乙。", "丙。", "他点点头。"].map((text, i, all) => ({ text, before: all[i - 1] ?? "" }));
    const t: Timeline = [s(0, 1, 0, "丙。", "乙。"), s(2, 3, 0, "他点点头。", "丙。"), s(10, 11, 0, "甲。"), s(20, 21, 0, "乙。", "他点点头。")];
    expect(alignRecording(t, "c0.xhtml", page, (time) => (time < 5 ? 1 : 0), (c) => (c ? 3 : 0))).toMatchObject([3, 4, 0, 2].map((first) => ({ first })));
    const twice: Timeline = [s(0, 1, 0, "乙。", "他点点头。"), s(5, 6, 9, "广告。"), s(9, 10, 0, "他点点头。")];
    expect(alignRecording(twice, "c0.xhtml", page, (time) => (time > 3 && time < 8 ? null : 0), () => 0).map((x) => x?.first)).toEqual([2, undefined, 4]);
  });
});
