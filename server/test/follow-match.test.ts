import { describe, expect, test } from "bun:test";
import { countRead, recordedSpans } from "../src/follow";
import { BookIndex, decodeByteTokens, matchRecording, numberWords, type Lang, type MatchResult } from "../src/follow/match";
import { makeSentences, random, speak } from "./follow-fixtures";

// 录音和电子书对上的难例：漏读、乱序、配错书、一个文件多章、一章多文件、片头、极短句。原则是宁可留空，不能高亮错

async function match(book: string[], lines: string[], lang: Lang = "zh") {
  const said = speak(lines, lang);
  const result = await matchRecording(await BookIndex.build(book, lang), said.tokens);
  return { ...said, ...result };
}

/** 高亮的每一句，念的真是这一句；开始时间差不超过 0.5 秒 */
function expectRight(r: MatchResult & { starts: number[] }, book: string[], lines: string[]) {
  for (const m of r.matches) {
    const at = r.starts.findIndex((s, i) => Math.abs(s - m.start) < 0.5 && lines[i] === book[m.sentence]);
    if (at < 0) throw new Error(`第 ${m.sentence} 句「${book[m.sentence]}」高亮在 ${m.start} 秒，那里念的不是它`);
  }
  for (let i = 1; i < r.matches.length; i++) expect(r.matches[i]!.start).toBeGreaterThanOrEqual(r.matches[i - 1]!.end);
}
const found = (r: MatchResult) => r.matches.map((m) => m.sentence);
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);

for (const lang of ["zh", "en"] as const) {
  describe(lang === "zh" ? "中文" : "英文", () => {
    const book = makeSentences(120, 7, lang);

    test("照着念：每句都对上，时间准，句子之间留着空档", async () => {
      const r = await match(book, book, lang);
      expectRight(r, book, book);
      expect(found(r)).toEqual(range(0, 120));
      expect(r.coverage).toBeGreaterThan(0.99);
      expect(r.matches[5]!.start - r.matches[4]!.end).toBeGreaterThan(0.1);
    });

    test("跳过一大段、零星漏掉几句：漏掉的不高亮，前后不受影响", async () => {
      const lines = book.filter((_, i) => !(i >= 40 && i < 70) && i !== 10 && i !== 90);
      const r = await match(book, lines, lang);
      expectRight(r, book, lines);
      expect(found(r)).toEqual([...range(0, 10), ...range(11, 40), ...range(70, 90), ...range(91, 120)]);
    });

    test("顺序和书不一样：各自对上，按录音的先后排", async () => {
      const lines = [...book.slice(80), ...book.slice(0, 40), ...book.slice(40, 80)];
      const r = await match(book, lines, lang);
      expectRight(r, book, lines);
      expect(found(r)).toEqual([...range(80, 120), ...range(0, 80)]);
    });

    test("片头、中间的广告、片尾：不高亮", async () => {
      const ad = makeSentences(30, 99, lang);
      const lines = [...ad.slice(0, 10), ...book.slice(0, 60), ...ad.slice(10, 20), ...book.slice(60), ...ad.slice(20)];
      const r = await match(book, lines, lang);
      expectRight(r, book, lines);
      expect(found(r).length).toBeGreaterThanOrEqual(118);
    });

    test("配错书：一句都不高亮", async () => {
      const r = await match(makeSentences(400, 1234, lang), book, lang);
      expect(r.matches).toEqual([]);
      expect(r.coverage).toBe(0);
    });

    test("有些段落换了说法（另一个版本）：只高亮一样的", async () => {
      const other = makeSentences(120, 555, lang);
      const lines = book.map((s, i) => (i % 10 < 3 ? other[i]! : s));
      const r = await match(book, lines, lang);
      expectRight(r, book, lines);
      expect(found(r).length).toBeGreaterThan(75);
    });

    test("听错两成的字：大多还对得上，没有高亮错", async () => {
      const next = random(5);
      const noise = [...makeSentences(40, 77, lang).join("")].filter((c) => /\p{L}/u.test(c));
      const said = speak(book, lang);
      const heard = said.tokens.map(([c, t]): [string, number] => (c !== "▁" && next() < (lang === "zh" ? 0.2 : 0.08) ? [noise[Math.floor(next() * noise.length)]!, t] : [c, t]));
      const r = await matchRecording(await BookIndex.build(book, lang), heard);
      expectRight({ ...r, starts: said.starts }, book, book);
      expect(r.matches.length).toBeGreaterThan(90);
    });
  });
}

describe("短句", () => {
  test("夹在对得上的两句中间才高亮；前后漏读、单独出现的不高亮", async () => {
    const long = makeSentences(40, 3);
    const book = long.flatMap((s, i) => (i % 4 === 1 ? [s, "好。"] : [s]));
    const all = await match(book, book);
    expectRight(all, book, book);
    expect(all.matches.length).toBeGreaterThan(47);
    // 后面那句漏读了：这个「好」不能确定是不是这一处
    const at = book.indexOf("好。", 20);
    const lines = book.filter((_, i) => i !== at + 1);
    const r = await match(book, lines);
    expectRight(r, book, lines);
    expect(found(r)).not.toContain(at);
    expect((await match(book, ["好。", "好。"])).matches).toEqual([]);
  });

  test("同一句话书里出现很多次：高亮在念到的那一处", async () => {
    const long = makeSentences(60, 21);
    const book = long.flatMap((s, i) => (i % 6 === 2 ? [s, "他说什么也没有看见。"] : [s]));
    const r = await match(book, book.slice(30));
    expect(found(r)).toEqual(range(30, book.length));
  });
});

describe("文字", () => {
  test("繁体的书、简体的听写、同音错字、数字", async () => {
    const book = ["長城內外，惟餘莽莽，大河上下頓失滔滔。", "他們在1923年離開了那個地方，再也沒有回來過。", "後來聽說學校裡還開著燈，書聲不斷傳出來。"];
    const heard = ["长城内外为余莽莽大河上下顿失涛涛", "他们在一九二三年离开了哪个地方再也没有回来过", "后来听说学校里还开着灯书声不断传出来"];
    expect(found(await matchRecording(await BookIndex.build(book, "zh"), speak(heard).tokens))).toEqual([0, 1, 2]);
  });

  test("英文数字的念法", () => {
    expect(["0", "13", "40", "101", "1895", "20000", "1000001", "007"].map(numberWords)).toEqual([
      "zero",
      "thirteen",
      "forty",
      "onehundredandone",
      "onethousandeighthundredandninetyfive",
      "twentythousand",
      "onemillionandone",
      "seven",
    ]);
  });

  test("中文模型的字节编码：听坏的半个字丢掉，后面的字还在", () => {
    // 「他」是 e4 bb 96
    expect(decodeByteTokens([["▁ƌŖİ", 1]])).toHaveLength(1);
    const [good] = decodeByteTokens([["▁ƌŖİ", 1]]);
    expect(decodeByteTokens([["<unk>", 0], ["▁ƌŖ", 0.5], ["▁ƌŖİ", 1]])).toEqual([good!]);
  });

  test("书里同一篇收了两份（一份修订过）：对得上，也不会为补空隙占几百 MB", async () => {
    const next = random(300);
    const word = () => Array.from({ length: 3 + Math.floor(next() * 6) }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join("");
    const make = (n: number) => Array.from({ length: n }, () => Array.from({ length: 12 }, word).join(" ") + ".");
    const one = make(100);
    const [head, tail] = [make(2), make(2)];
    // 修订版每句改一个词：录音前后各多两句，和修订版连成一条链，中间那段却归了原版
    const revised = one.map((s) => s.split(" ").map((w, i) => (i === 5 ? [...w].reverse().join("") : w)).join(" "));
    const index = await BookIndex.build([...one, ...make(20), ...head, ...revised, ...tail], "en");
    const words = [...head, ...one, ...tail].join(" ").split(" ");
    // 记下最大的一次分配
    const Real = Int32Array;
    let biggest = 0;
    globalThis.Int32Array = new Proxy(Real, {
      construct(target, args: [number]) {
        if (typeof args[0] === "number") biggest = Math.max(biggest, args[0]);
        return Reflect.construct(target, args);
      },
    });
    const r = await matchRecording(index, words.map((w, i) => [` ${w}`, i * 0.35])).finally(() => (globalThis.Int32Array = Real));
    expect(biggest).toBeLessThan(6e6);
    expect(r.matches.length).toBeGreaterThanOrEqual(100);
  });

  test("没有字的录音、没有字的书", async () => {
    expect(await matchRecording(await BookIndex.build(["你好。"], "zh"), [])).toEqual({ matches: [], coverage: 0, heard: 0 });
    expect((await matchRecording(await BookIndex.build([], "zh"), speak(["今天天气很好我们去公园"]).tokens)).matches).toEqual([]);
  });
});

describe("章节", () => {
  const sentences = [0, 0, 0, 1, 1, 1, 2, 2].map((chapter) => ({ chapter, text: "一句大约有十个字的话。" }));
  const at = (...list: [sentence: number, start: number][]) => list.map(([sentence, start]) => ({ sentence, start, end: start + 2 }));

  test("一个录音几章、章的顺序和书不同、同一章念两次", () => {
    expect(recordedSpans(at([3, 10], [4, 13], [0, 20], [1, 23], [3, 40], [4, 43], [5, 46]), sentences)).toEqual([
      { chapter: 1, start: 10, end: 15 },
      { chapter: 0, start: 20, end: 25 },
      { chapter: 1, start: 40, end: 48 },
    ]);
  });

  test("夹在别的章里的零星一句不算一段", () => {
    expect(recordedSpans(at([3, 10], [4, 13], [7, 16], [5, 19]), sentences)).toEqual([{ chapter: 1, start: 10, end: 21 }]);
    expect(recordedSpans(at([7, 16]), sentences)).toEqual([{ chapter: 2, start: 16, end: 18 }]);
  });

  test("没对上的只算真念到了的：录音跳过去的不算", () => {
    expect(countRead(at([0, 0], [2, 5]), sentences)).toBe(3);
    expect(countRead(at([0, 0], [6, 2.5]), sentences)).toBe(2);
  });
});
