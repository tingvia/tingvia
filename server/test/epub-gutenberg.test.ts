import { expect, test } from "bun:test";
import { buildChapters, type BookFile } from "../src/tts/chapters";
import { withoutGutenberg } from "../src/tts/gutenberg";

const file = (href: string, texts: string[], entries: BookFile["entries"] = []): BookFile => ({ href, paragraphs: texts.map((text) => ({ text, level: 0, linked: 0, links: 0 })), entries, marked: false });
const texts = (files: BookFile[]) => withoutGutenberg(files).map((f) => f.paragraphs.map((p) => p.text));
const START = "*** START OF THE PROJECT GUTENBERG EBOOK 紅樓夢 ***";

test("老的 Gutenberg 书：声明、开始和结束标记、许可证不念，正文一段不少", () => {
  const files = [
    file("1", ["前面别人写的话", "The Project Gutenberg EBook of 紅樓夢, by 曹雪芹", "Title: 紅樓夢", START, "第一回 甄士隱", "此開卷第一回也。"], [{ at: 0, title: "第一回", depth: 1 }, { at: 1, title: "The Project Gutenberg EBook of 紅樓夢", depth: 1 }, { at: 5, title: "小节", depth: 2 }]),
    file("2", ["第二回", "正文。", "End of the Project Gutenberg EBook of 紅樓夢", "*** END OF THIS PROJECT GUTENBERG EBOOK 紅樓夢 ***", "Updated editions will replace the previous one."]),
    file("3", ["Section 2. Information about the Mission of Project Gutenberg-tm"]),
    file("4", ["另一篇，没提到它。"]),
  ];
  expect(texts(files)).toEqual([["前面别人写的话", "第一回 甄士隱", "此開卷第一回也。"], ["第二回", "正文。"], [], ["另一篇，没提到它。"]]);
  expect(withoutGutenberg(files)[0]!.entries.map((e) => [e.title, e.at])).toEqual([["第一回", 0], ["小节", 2]]);
  // 目录项指在声明上、说的是这一回的：改成指到正文开头
  expect(withoutGutenberg([file("1", [START, "第一回"], [{ at: 0, title: "第一回", depth: 1 }])])[0]!.entries).toEqual([{ at: 0, title: "第一回", depth: 1 }]);
  // 声明和标记挤在一段里
  expect(texts([file("1", [`The Project Gutenberg EBook of X This eBook is for the use of anyone ${START} Produced by A`, "正文"])])).toEqual([["正文"]]);
});

test("版本说明和编号不念；拿不准的都留着", () => {
  expect(texts([file("1", ["There are several editions of this ebook in the Project Gutenberg collection. Various characteristics", "Click on any of the filenumbers below to quickly view each ebook.", "19002", "(Black and White illustrations)", "ALICE'S ADVENTURES", "1865"])])).toEqual([["ALICE'S ADVENTURES", "1865"]]);
  // 整本书和标记挤在一段里、正文里说到 Gutenberg、没有声明开头的前几段
  const kept = [["前言：谈谈 Project Gutenberg。", "The Project Gutenberg eBook project began in 1971."], [`${START} ${"正文".repeat(300)}`]];
  expect(texts(kept.map((t, i) => file(String(i), t)))).toEqual(kept);
  expect(texts([file("1", ["译者的话。", "提到 Project Gutenberg 的一段。", START, "正文"])])).toEqual([["译者的话。", "提到 Project Gutenberg 的一段。", "正文"]]);
  // 几本合成一本：后面的书不能丢
  const END = "*** END OF THE PROJECT GUTENBERG EBOOK A ***";
  expect(texts([file("1", ["一", END, "許可證", START, "第二本"]), file("2", ["第二本里提到 Project Gutenberg。", "还有正文。"])])).toEqual([["一", "許可證", "第二本"], ["第二本里提到 Project Gutenberg。", "还有正文。"]]);
});

test("书前面的制作者署名不念，也不当章名；正文里的同样一句留着", () => {
  const body = Array.from({ length: 10 }, (_, i) => `第${i}段正文。`);
  expect(texts([file("1", ["Produced by Kuo Chao-Yu", "小引", ...body, "Produced by hand in 1920, the chair was fine."], [{ at: 0, title: "Produced by Kuo Chao-Yu", depth: 1 }])])).toEqual([["小引", ...body, "Produced by hand in 1920, the chair was fine."]]);
  expect(withoutGutenberg([file("1", ["Produced by A", "小引"], [{ at: 0, title: "Produced by A", depth: 1 }])])[0]!.entries).toEqual([]);
  expect(texts([file("1", ["E-text prepared by A and B", "This file was produced from images generously made available by C", "Credits: D", "Text"])])).toEqual([["Text"]]);
});

test("目录漏了章：拆开的后几段用正文里的小标题，没有就叫第 N 部分；几卷一样长的照旧用卷名编号", async () => {
  const prose = (word: string, chars: number) => Array.from({ length: Math.ceil(chars / 50) }, (_, i) => `${word}${i}，${"说了很多很多的话".repeat(6)}。`);
  const titles = async (files: BookFile[]) => (await buildChapters(files, "书")).map((c) => c.title);
  const long = [...prose("甲", 3000), "《二十四孝圖》", ...prose("乙", 12_000), "藤野先生", ...prose("丙", 3000)];
  // 诗、名单这样连着几行短句的不是小标题
  const poem = ["春眠不觉晓", "处处闻啼鸟", "夜来风雨声", "花落知多少"];
  const missing = [file("1", ["序", ...prose("子", 500)], [{ at: 0, title: "序", depth: 1 }]), file("2", ["小引", ...long, ...poem, ...prose("丁", 3000)], [{ at: 0, title: "小引", depth: 1 }])];
  expect(await titles(missing)).toEqual(["序", "小引", "《二十四孝圖》", "第 4 部分", "藤野先生"]);
  const volumes = ["卷一", "卷二", "卷三"].map((t, i) => file(t, [t, ...prose(t, 15_000)], [{ at: 0, title: t, depth: 1 }]));
  expect(await titles(volumes)).toEqual(["卷一", "卷一 (2)", "卷二", "卷二 (2)", "卷三", "卷三 (2)"]);
  const english = file("1", ["Introductory Note", ...Array.from({ length: 900 }, (_, i) => `Line ${i} of the long book that has no heading at all in it.`)], [{ at: 0, title: "INTRODUCTORY NOTE", depth: 1 }]);
  expect((await titles([english])).slice(0, 2)).toEqual(["INTRODUCTORY NOTE", "Part 2"]);
});
