// 前端词条检查（tsc 已经保证 t() 的键都在 en.ts 里，这里补 tsc 查不到的）：
// 英文和中文的占位符一致、没有用不到的词条、源码里没有漏掉 t() 的中文。
// 管理后台（admin/i18n.test.ts）和网页收听（web/i18n.test.ts）各查自己的词表和源码
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Entry } from "./src/i18n/entry";

const HAN = /[\p{Script=Han}\u3000-\u303f\uff01-\uff5e]/u; // 汉字和中文标点
const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** 把源码拆成字符串字面量和其余部分（跳过注释、带 i18n-ignore 的行） */
function scan(text: string) {
  const strings: string[] = [];
  let code = "";
  const src = text
    .split("\n")
    .map((l) => (l.includes("i18n-ignore") ? "" : l))
    .join("\n");
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === "/" && src[i + 1] === "/") i = src.indexOf("\n", i) < 0 ? src.length : src.indexOf("\n", i);
    else if (c === "/" && src[i + 1] === "*") i = src.indexOf("*/", i + 2) + 1;
    else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
      strings.push(src.slice(i + 1, j));
      i = j;
    } else code += c;
  }
  return { strings, code };
}

export function checkDictionary(name: string, srcDir: string, en: Record<string, Entry>) {
  const files = readdirSync(srcDir, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith("en.ts"))
    .map((f) => join(srcDir, f));
  const sources = files.map((f) => ({ file: relative(srcDir, f), text: readFileSync(f, "utf8") }));
  const keys = new Set(Object.keys(en));

  describe(name, () => {
    test("英文和中文的占位符一致", () => {
      const bad: string[] = [];
      for (const [key, entry] of Object.entries(en)) {
        const want = vars(key.split("|")[0]!).join();
        for (const text of typeof entry === "string" ? [entry] : [entry.one, entry.other]) if (vars(text).join() !== want) bad.push(`${key} → ${text}`);
        if (typeof entry !== "string" && !vars(key).includes("n")) bad.push(`${key}：分单复数的词条要有 {n}`);
      }
      expect(bad).toEqual([]);
    });

    test("英文里没有残留中文", () => {
      const bad = Object.entries(en).filter(([, e]) => HAN.test(typeof e === "string" ? e : e.one + e.other)).map(([k]) => k);
      expect(bad).toEqual([]);
    });

    test("每个词条都有地方用到", () => {
      const all = sources.map((s) => s.text).join("\n");
      const unused = [...keys].filter((k) => !all.includes(JSON.stringify(k)));
      expect(unused).toEqual([]);
    });

    test("界面文字都走 t()（字符串里的中文必须是词条键，JSX 里不能直接写中文）", () => {
      const bad: string[] = [];
      for (const { file, text } of sources) {
        const { strings, code } = scan(text);
        for (const s of strings) if (HAN.test(s) && !keys.has(s)) bad.push(`${file}: "${s}"`);
        for (const line of code.split("\n")) if (HAN.test(line)) bad.push(`${file}: ${line.trim()}`);
      }
      expect(bad).toEqual([]);
    });
  });
}
