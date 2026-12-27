import { expect, test } from "bun:test";
import { join } from "node:path";
import { sentences } from "../src/tts/text";

// 和 App（TingviaKit 的 SpeechText.sentences）共用的分句用例
const { cases } = (await Bun.file(join(import.meta.dir, "../../spec/sentences/cases.json")).json()) as { cases: { name: string; input: string; max?: number; expect: string[] }[] };

test.each(cases.map((c) => [c.name, c] as const))("分句：%s", (_, c) => {
  const got = sentences(c.input, c.max);
  expect(got.map((s) => s.text)).toEqual(c.expect);
  for (const s of got) expect(c.input.slice(s.start, s.end)).toBe(s.text);
});
