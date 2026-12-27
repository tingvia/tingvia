import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gate } from "../lib/gate";
import { estimateSeconds } from "./text";

// 音频处理：合成来源返回的音频统一成 24 kHz 单声道 16 位 PCM（时长按采样数算，精确到采样），
// 一章的句子拼成一个 PCM 文件，再用 ffmpeg 编成这一章自己的 m4a（AAC）。没有整本的大文件。

export const SAMPLE_RATE = 24_000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;

/** PCM 的时长（秒） */
export const pcmSeconds = (bytes: number) => bytes / BYTES_PER_SECOND;

/** 指定长度的静音 PCM */
export function silence(seconds: number): Uint8Array {
  const samples = Math.round(seconds * SAMPLE_RATE);
  return new Uint8Array(samples * 2);
}

/** PCM 包成 WAV（试听用：浏览器能直接播） */
export function wav(pcm: Uint8Array, sampleRate = SAMPLE_RATE): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + pcm.length, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

/** 已经是 24 kHz 单声道 16 位 PCM 的 WAV：直接取出数据；其他格式返回 null（交给 ffmpeg 转） */
export function pcmFromWav(buf: Uint8Array): Uint8Array | null {
  if (buf.length < 12) return null;
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => String.fromCharCode(buf[o]!, buf[o + 1]!, buf[o + 2]!, buf[o + 3]!);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let p = 12;
  let fmtOk = false;
  while (p + 8 <= buf.length) {
    const id = tag(p);
    const size = v.getUint32(p + 4, true);
    if (id === "fmt ") {
      if (p + 24 > buf.length) return null;
      const format = v.getUint16(p + 8, true);
      const channels = v.getUint16(p + 10, true);
      const rate = v.getUint32(p + 12, true);
      const bits = v.getUint16(p + 22, true);
      fmtOk = (format === 1 || format === 0xfffe) && channels === 1 && rate === SAMPLE_RATE && bits === 16;
    } else if (id === "data") {
      if (!fmtOk) return null;
      // 流式输出的 WAV 不知道总长，数据长度写成 0 或 0xFFFFFFFF：取到文件末尾
      const end = size === 0 || size === 0xffffffff || p + 8 + size > buf.length ? buf.length : p + 8 + size;
      const data = buf.subarray(p + 8, end);
      return data.subarray(0, data.length - (data.length % 2));
    }
    p += 8 + size + (size % 2);
  }
  return null;
}

/** TINGVIA_FFMPEG 指定的（要存在），否则 PATH 里的 ffmpeg；都没有返回 null */
export function findFfmpeg(override?: string | null): string | null {
  if (override) return existsSync(override) ? override : Bun.which(override);
  return Bun.which("ffmpeg");
}

/** 任意格式的音频（mp3、aac、opus、别的采样率的 WAV …）用 ffmpeg 转成 PCM */
export async function toPcm(ffmpeg: string, input: Uint8Array): Promise<Uint8Array> {
  const direct = pcmFromWav(input);
  if (direct) return direct;
  const proc = Bun.spawn([ffmpeg, "-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "-acodec", "pcm_s16le", "-ac", "1", "-ar", String(SAMPLE_RATE), "pipe:1"], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  proc.stdin.write(input);
  await proc.stdin.end();
  const [out, err, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`ffmpeg could not decode the audio: ${err.trim().split("\n").at(-1) ?? code}`);
  return new Uint8Array(out);
}

// ───────────── 别的机器交来的声音 ─────────────

/** 一句最长多少秒（一句至多 120 个汉字或 300 个字母）：解码到这里就停，几 MB 的压缩静音不会撑爆内存 */
const MAX_UPLOAD_SECONDS = 180;
/** 同时最多解码几个：几台机器一起交时 NAS 也不卡 */
const decoding = new Gate(2);

/** 按文件头认格式，只认这四种 */
export function audioFormat(b: Uint8Array): "wav" | "flac" | "mp3" | "mov" | null {
  const tag = (o: number, n = 4) => String.fromCharCode(...b.subarray(o, o + n));
  if (tag(0) === "RIFF" && tag(8) === "WAVE") return "wav";
  if (tag(0) === "fLaC") return "flac";
  if (tag(4) === "ftyp") return "mov";
  // ID3，或者 MPEG 帧头（层号为 0 的是 AAC）
  if (tag(0, 3) === "ID3" || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0 && (b[1]! & 0x06) !== 0)) return "mp3";
  return null;
}

/**
 * 解成 PCM；不行就返回原因（英文，给写脚本的人看）。
 * 内容不可信：格式由我们指定，不让 ffmpeg 自己猜——播放列表、拼接脚本这类「格式」能让它去读别的文件和网址。
 */
export async function decodeUpload(ffmpeg: string | null, input: Uint8Array): Promise<Uint8Array | string> {
  if (input.length === 0) return "the body is empty";
  const format = audioFormat(input);
  if (!format) return "not a WAV, FLAC, MP3 or M4A file";
  const direct = format === "wav" ? pcmFromWav(input) : null;
  if (direct) return direct.subarray(0, MAX_UPLOAD_SECONDS * BYTES_PER_SECOND);
  if (!ffmpeg) return "send WAV, 24 kHz, mono, 16-bit";
  return decoding.run(async () => {
    // M4A 的索引可能在文件末尾，管道里没法回头找，所以先落盘
    const file = join(tmpdir(), `tingvia-${crypto.randomUUID()}`);
    try {
      await Bun.write(file, input);
      const proc = Bun.spawn(
        [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file,pipe", "-f", format, "-i", `file:${file}`, "-map", "0:a:0", "-t", String(MAX_UPLOAD_SECONDS), "-f", "s16le", "-acodec", "pcm_s16le", "-ac", "1", "-ar", String(SAMPLE_RATE), "pipe:1"],
        { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 30_000, killSignal: "SIGKILL", windowsHide: true },
      );
      const [out, code] = await Promise.all([new Response(proc.stdout).bytes(), proc.exited]);
      return code === 0 ? out : "the audio can't be decoded";
    } finally {
      await rm(file, { force: true });
    }
  });
}

/** 声音像不像这句话：空的、全静音、长短差得离谱的返回原因 */
export function checkSpeech(pcm: Uint8Array, text: string): string | null {
  const seconds = pcmSeconds(pcm.length);
  if (seconds < 0.05) return "the audio is empty";
  const v = new DataView(pcm.buffer, pcm.byteOffset, pcm.length);
  let peak = 0;
  for (let i = 0; i + 1 < pcm.length && peak < 100; i += 2) peak = Math.max(peak, Math.abs(v.getInt16(i, true)));
  if (peak < 100) return "the audio is silent";
  const expected = estimateSeconds(text);
  const got = `${seconds.toFixed(1)} s of audio for about ${expected.toFixed(1)} s of text`;
  if (seconds > expected * 5 + 5) return `too long: ${got}`;
  if (expected >= 2 && seconds < expected * 0.2) return `too short: ${got}`;
  return null;
}

/** 跑 ffmpeg，失败时带上最后一行报错 */
export async function runFfmpeg(ffmpeg: string, args: string[], signal?: AbortSignal): Promise<void> {
  const proc = Bun.spawn([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", ...args], { stdout: "ignore", stderr: "pipe", signal, windowsHide: true });
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`ffmpeg failed: ${err.trim().split("\n").at(-1) ?? `exit ${code}`}`);
}

/** 一章的 PCM 编成 AAC 的 m4a，写入元数据（标题、第几章、AI 合成标识）。comment 之外的自定义键要 use_metadata_tags 才会写入 */
export const encodeM4a = (ffmpeg: string, pcm: string, meta: Record<string, string>, out: string, signal?: AbortSignal) =>
  runFfmpeg(
    ffmpeg,
    [
      "-f", "s16le", "-ar", String(SAMPLE_RATE), "-ac", "1", "-i", pcm,
      ...Object.entries(meta).flatMap(([k, v]) => ["-metadata", `${k}=${v}`]),
      "-c:a", "aac", "-b:a", "64k", "-ac", "1",
      "-movflags", "+faststart+use_metadata_tags",
      "-f", "mp4", out,
    ],
    signal,
  );
