// 「文字跟着录音走」测试用：随机编的书、假的听写
import type { Msg } from "../src/i18n";
import type { Lang, Token } from "../src/follow/match";
import { listenError, type Heard, type Recognizer } from "../src/follow/recognizer";
import { BYTES } from "../src/follow/tables";

const COMMON = "的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处";
/** 同一个种子每次都一样的随机数 */
export function random(seed: number) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** 编出来的英文词表：够大，两句话不会碰巧很像 */
const WORDS = (() => {
  const next = random(42);
  const pick = (s: string) => s.split(" ")[Math.floor(next() * s.split(" ").length)]!;
  const syllable = () => pick("b c d f g h l m n p r s t w st tr ch sh br") + pick("a e i o u ea oo ai") + pick("n r l t s d m ck nd st");
  return Array.from({ length: 1500 }, () => syllable() + (next() < 0.5 ? syllable() : ""));
})();

/** 编 n 句话，每句 min–max 个字（英文是词） */
export function makeSentences(n: number, seed: number, lang: Lang = "zh", min = 8, max = 24): string[] {
  const next = random(seed);
  return Array.from({ length: n }, () => {
    const len = min + Math.floor(next() * (max - min + 1));
    if (lang === "en") {
      const s = Array.from({ length: Math.ceil(len / 2) }, () => WORDS[Math.floor(next() * WORDS.length)]!).join(" ");
      return `${s[0]!.toUpperCase()}${s.slice(1)}.`;
    }
    return `${Array.from({ length: len }, () => COMMON[Math.floor(next() * COMMON.length)]!).join("")}。`;
  });
}

const SECONDS = { zh: 0.25, en: 0.07 };
/** 句子之间停多久 */
const PAUSE = 0.6;

/** 念出来：一句一小段，返回听到的字和每句真正从几秒开始 */
export function speak(lines: string[], lang: Lang = "zh", from = 0) {
  let at = from;
  const heard: Heard[] = [];
  const starts: number[] = [];
  for (const line of lines) {
    starts.push(at);
    const tokens: Token[] = [];
    for (const c of line) {
      if (/[\p{L}\p{N}]/u.test(c)) {
        tokens.push([c, at]);
        at += SECONDS[lang];
      } else if (c === " ") tokens.push(["▁", at]);
    }
    heard.push({ tokens, at });
    at += PAUSE;
  }
  return { heard, tokens: heard.flatMap((h) => h.tokens), starts, end: at };
}

/** 中文模型给的字节编码 */
const encode = (tokens: Token[]): Token[] => tokens.flatMap(([c, t]) => [...new TextEncoder().encode(c)].map((b): Token => [[...BYTES][b]!, t]));

/** 假的听写：录音文件的内容就是要念的话，一行一句。一行 "!坏了" 表示读到这里出错 */
export class FakeRecognizer implements Recognizer {
  calls: { path: string; from: number }[] = [];
  blocked: Msg | null = null;
  /** 念完几句后停住，等 release()，用来测暂停、重启 */
  holdAfter = Infinity;
  private go = Promise.withResolvers<void>();
  /** 停住了 */
  held = Promise.withResolvers<void>();

  unsupported = () => this.blocked;
  ready = () => true;
  async prepare() {}

  release() {
    this.holdAfter = Infinity;
    this.go.resolve();
    this.go = Promise.withResolvers();
    this.held = Promise.withResolvers();
  }

  async listen(job: { path: string; lang: Lang; from: number }, onHeard: (h: Heard) => void, signal: AbortSignal): Promise<number> {
    this.calls.push({ path: job.path, from: job.from });
    const lines = (await Bun.file(job.path).text()).split("\n").filter(Boolean);
    const { heard, starts, end } = speak(lines, job.lang);
    let n = 0;
    for (const [i, h] of heard.entries()) {
      if (starts[i]! < job.from) continue;
      if (lines[i]!.startsWith("!")) throw listenError(`[in#0 @ 0x1] Error opening input: Invalid data found when processing input\nError opening input file ${job.path}.`, job.path);
      if (n++ >= this.holdAfter) {
        this.held.resolve();
        await Promise.race([this.go.promise, new Promise((r) => signal.addEventListener("abort", r, { once: true }))]);
      }
      signal.throwIfAborted();
      onHeard(job.lang === "zh" ? { ...h, tokens: encode(h.tokens) } : h);
      await Bun.sleep(0);
    }
    return end;
  }
}
