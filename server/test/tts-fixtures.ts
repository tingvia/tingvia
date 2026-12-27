// 「生成有声版」测试用的假合成来源和 EPUB 生成器
import { SAMPLE_RATE, wav } from "../src/tts/audio";
import { TtsError, type SynthRequest, type SynthResult, type Synthesizer, type Voice } from "../src/tts/providers";
import { msg } from "../src/i18n";

/**
 * 假的合成来源：每个字 secondsPerChar 秒的静音 WAV（24 kHz 单声道），词时间按 Intl.Segmenter 的词平均分。
 * 可以加延迟、让前几次调用失败，记下每次合成的文字。
 */
export class FakeSynth implements Synthesizer {
  calls: string[] = [];
  delayMs = 0;
  /** 返回 Error 就让这次调用失败 */
  failWith: ((call: number, req: SynthRequest) => Error | null) | null = null;
  withWords = true;

  constructor(readonly secondsPerChar = 0.02) {}

  async synthesize(req: SynthRequest, signal?: AbortSignal): Promise<SynthResult> {
    const n = this.calls.length;
    this.calls.push(req.text);
    if (this.delayMs) await sleep(this.delayMs, signal);
    const err = this.failWith?.(n, req);
    if (err) throw err;
    const duration = Math.max(0.1, Math.round(req.text.length * this.secondsPerChar * SAMPLE_RATE) / SAMPLE_RATE);
    const pcm = new Uint8Array(Math.round(duration * SAMPLE_RATE) * 2);
    const seg = [...new Intl.Segmenter(req.language, { granularity: "word" }).segment(req.text)].filter((s) => s.isWordLike);
    const step = duration / Math.max(1, seg.length);
    return {
      audio: wav(pcm),
      duration,
      words: this.withWords ? seg.map((s, i) => ({ start: i * step, end: (i + 1) * step, text: s.segment, offset: s.index, length: s.segment.length })) : undefined,
    };
  }

  async voices(): Promise<Voice[]> {
    return [
      { id: "fake-zh", name: "Fake 中文", language: "zh", gender: "female" },
      { id: "fake-en", name: "Fake English", language: "en", gender: "male" },
    ];
  }
}

export const authError = () => new TtsError(msg("Key 不对或没有权限（{status}）：{detail}", { status: 401, detail: "Incorrect API key" }), false);
export const flaky = () => new TtsError(msg("语音服务出错（{status}）：{detail}", { status: 503, detail: "busy" }), true);

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(signal.reason);
    });
  });
}

// ───────────── EPUB ─────────────

export type FixtureChapter = { file: string; title: string; body: string };

/** 一本最小的 EPUB 3：nav 目录 + 每章一个 XHTML（body 是 XHTML 片段） */
export function makeEpub(chapters: FixtureChapter[], opts: { title?: string; language?: string; author?: string; toc?: string; /** META-INF/encryption.xml 里列着的文件 */ encrypted?: string[] } = {}): Uint8Array {
  const files: [string, string][] = [
    ["mimetype", "application/epub+zip"],
    ["META-INF/container.xml", `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`],
    ...(opts.encrypted
      ? [["META-INF/encryption.xml", `<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">${opts.encrypted.map((f) => `<enc:EncryptedData><enc:EncryptionMethod Algorithm="x"/><enc:CipherData><enc:CipherReference URI="${f}"/></enc:CipherData></enc:EncryptedData>`).join("")}</encryption>`] as [string, string]]
      : []),
    [
      "OEBPS/content.opf",
      `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:test</dc:identifier>
    <dc:title>${opts.title ?? "测试书"}</dc:title>
    <dc:creator>${opts.author ?? "测试作者"}</dc:creator>
    <dc:language>${opts.language ?? "zh-CN"}</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    ${chapters.map((c, i) => `<item id="c${i}" href="${c.file}" media-type="application/xhtml+xml"/>`).join("\n    ")}
  </manifest>
  <spine><itemref idref="nav"/>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join("")}</spine>
</package>`,
    ],
    [
      "OEBPS/nav.xhtml",
      `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol>${opts.toc ?? chapters.map((c) => `<li><a href="${c.file}#top">${c.title}</a></li>`).join("")}</ol></nav></body></html>`,
    ],
    ...chapters.map(
      (c): [string, string] => [
        `OEBPS/${c.file}`,
        `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${c.title}</title><style>p{}</style></head><body>${c.body}</body></html>`,
      ],
    ),
  ];
  return zip(files.map(([name, text]) => [name, new TextEncoder().encode(text)]));
}

/** 不压缩的 ZIP */
function zip(entries: [string, Uint8Array][]): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const n = enc.encode(name);
    const crc = Bun.hash.crc32(data);
    const local = new Uint8Array(30 + n.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, n.length, true);
    local.set(n, 30);
    const cd = new Uint8Array(46 + n.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, n.length, true);
    cv.setUint32(42, offset, true);
    cd.set(n, 46);
    chunks.push(local, data);
    central.push(cd);
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...chunks, ...central, end];
  const out = new Uint8Array(all.reduce((s, c) => s + c.length, 0));
  let p = 0;
  for (const c of all) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

/** 测试用的书：两章，第一章有脚注、注音、页码，第二章两段 */
export const SAMPLE_CHAPTERS: FixtureChapter[] = [
  {
    file: "ch1.xhtml",
    title: "第一章 雨夜",
    body: `<h1>第一章 雨夜</h1><p>那天晚上下着雨。他推开门，<ruby>走<rt>zǒu</rt></ruby>了进去<a epub:type="noteref" href="#n1">1</a>！</p><span epub:type="pagebreak" title="2"/><p>屋里很暗&amp;很安静……没有人说话。</p><aside epub:type="footnote" id="n1"><p>这是脚注，不该读出来。</p></aside>`,
  },
  {
    file: "ch2.xhtml",
    title: "第二章 天亮",
    body: `<section><h2>第二章 天亮</h2><p>第二天早上，雨停了。</p><div><p>太阳出来了。鸟在叫。</p></div></section>`,
  },
];
