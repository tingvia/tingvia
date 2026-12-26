import { expect, test } from "bun:test";
import { buildChapters, type BookFile } from "../src/tts/chapters";
import { locateChapter } from "../src/tts/contents";
import { estimateWords, sentences } from "../src/tts/text";

const split = (s: string) => sentences(s).map((x) => x.text);

test("全角「．」和半角「｡」当句号；夹在字母、数字中间的不断", () => {
  expect(split("次日．寶玉來了")).toEqual(["次日．", "寶玉來了"]);
  expect(split("長１．５尺")).toEqual(["長１．５尺"]);
  expect(split("見Ａ．Ｂ兩處")).toEqual(["見Ａ．Ｂ兩處"]);
  expect(split("共1．5尺，A．b")).toEqual(["共1．5尺，A．b"]);
  expect(split("第３．寶玉")).toEqual(["第３．", "寶玉"]);
  expect(split("說道．．．寶玉")).toEqual(["說道．．．", "寶玉"]);
  expect(split("「去了．」寶玉道：「好！．」又笑")).toEqual(["「去了．」", "寶玉道：「好！．」", "又笑"]);
  expect(split("そう．カー．ネ．네．가｡나")).toEqual(["そう．", "カー．", "ネ．", "네．", "가｡", "나"]);
  // 「．」和「。」停得一样久
  expect(estimateWords("去了．來了", "zh", 10)).toEqual(estimateWords("去了。來了", "zh", 10));
});

const book = (texts: string[]): BookFile => ({ href: "1", paragraphs: texts.map((text) => ({ text, level: 0, linked: 0, links: 0 })), entries: [], marked: false });
const titles = async (texts: string[]) => (await buildChapters([book(texts)], null)).map((c) => c.title);

test("「第三回」独占一段、回目在下一段：章名补上；没把握的不补", async () => {
  const body = "卻說雨村忙回頭看時，不是別人。";
  expect(await titles(["第三回", "————————", "———-", "賈雨村夤緣复舊職 林黛玉拋父進京都", body, "第四回", "薄命女偏逢薄命郎 葫蘆僧亂判葫蘆案", body])).toEqual(["第三回 賈雨村夤緣复舊職 林黛玉拋父進京都", "第四回 薄命女偏逢薄命郎 葫蘆僧亂判葫蘆案"]);
  // 有标点、两句不一样长、隔着正文
  expect(await titles(["第三回", "詩云：一局輸贏 料不真也好", body, "第四回", "雨村忙回頭看時 不是別人乃是", body, "第五回", body, "薄命女偏逢薄命郎 葫蘆僧亂判葫蘆案"])).toEqual(["第三回", "第四回", "第五回"]);
});

test("规则升级后目录错开了，转好的章仍然认得", () => {
  const c = (title: string, href = "1") => ({ title, href, anchor: null, chars: 1 });
  // 前面去掉了一条：按标题找，不能认成下一章
  expect(locateChapter([c("一"), c("二"), c("三")], { chapter: 1, href: "1", title: "一" })).toBe(0);
  // 章名补上了回目：还是原来的序号
  expect(locateChapter([c("第三回 甲 乙"), c("第四回 丙 丁")], { chapter: 1, href: "1", title: "第四回" })).toBe(1);
  // 同名的几章：序号对就用序号
  expect(locateChapter([c("序"), c("序")], { chapter: 1, href: "1", title: "序" })).toBe(1);
  expect(locateChapter([c("一", "2")], { chapter: 0, href: "1", title: "一" })).toBeNull();
});
