import { createHash, type Hash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, rename, rm, stat } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { msg, type Msg } from "../i18n";
import { Gate } from "../lib/gate";
import { memoryLimit } from "../lib/memory";
import { SAMPLE_RATE, wav } from "./audio";
import { BUILTIN_VOICES, ffmpegFile, MODEL_FILES, runtimeFile, type RemoteFile } from "./builtin-files";
import { ENGINE_ARG } from "./engine";
import { TtsError, type SynthRequest, type SynthResult, type Synthesizer, type Voice } from "./providers";

// 内置语音：没有 Mac、没有别的合成来源时，用这台服务器的 CPU 慢慢合成（Kokoro，比 CosyVoice2 差一些，但 NAS 也跑得动）。
// 第一次用时下载约 400 MB；合成在单独的进程里（engine.ts），闲一分钟就退出。

export const BUILTIN_ID = "builtin";
export const BUILTIN_MODEL = "Kokoro-82M-v1.1-zh";
/** 模型加载后约占 1 GB，再小的机器会把别的服务挤掉 */
export const MIN_MEMORY = 1.8e9;
const IDLE_MS = 60_000;
/** 一句最长合成多久：慢的 NAS 上长句要一两分钟 */
const SENTENCE_TIMEOUT_MS = 10 * 60_000;
const START_TIMEOUT_MS = 3 * 60_000;

export type BuiltinStatus = {
  /** 不能用的原因；null 表示能用 */
  unsupported: Msg | null;
  state: "absent" | "downloading" | "ready";
  downloadedBytes: number;
  totalBytes: number;
};

type Pending = { resolve: (pcm: Uint8Array) => void; reject: (e: Error) => void };
type Engine = { language: string; proc: Bun.Subprocess<"pipe", "pipe", "ignore">; ready: Promise<void>; pending: Map<number, Pending>; dead: boolean };

export class BuiltinTts implements Synthesizer {
  private readonly platform = `${process.platform}-${process.arch}`;
  private readonly dir: string;
  private files: RemoteFile[];
  private progress: { bytes: number; job: Promise<void>; abort: AbortController; waiters: number } | null = null;
  private engine: Engine | null = null;
  private idle?: Timer;
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 1;

  constructor(
    dataDir: string,
    /** 用别的程序启动合成进程（TINGVIA_TTS_LAUNCHER）：Docker 镜像是 Alpine，运行库要 glibc，里面另带了一份 */
    private readonly launcher: string | null,
    private readonly log: (m: string) => void = () => {},
  ) {
    this.dir = join(dataDir, "tts-engine");
    const runtime = runtimeFile(this.platform);
    this.files = runtime ? [runtime, ...MODEL_FILES] : [];
  }

  status(): BuiltinStatus {
    const totalBytes = this.files.reduce((n, f) => n + f.size, 0);
    const state = this.progress ? "downloading" : this.files.length > 0 && this.files.every((f) => existsSync(this.installed(f))) ? "ready" : "absent";
    return { unsupported: this.unsupported(), state, totalBytes, downloadedBytes: state === "ready" ? totalBytes : (this.progress?.bytes ?? 0) };
  }

  private unsupported(): Msg | null {
    if (this.files.length === 0) return msg("内置语音不支持这种处理器或系统（{platform}）", { platform: this.platform });
    if (needsGlibc(this.launcher))
      return msg("内置语音不支持这种处理器或系统（{platform}）", { platform: `${this.platform}, musl` });
    if (memoryLimit() < MIN_MEMORY) return msg("内存不够：内置语音要求至少 2 GB 内存");
    return null;
  }

  private installed = (f: RemoteFile) => installedPath(this.dir, f);

  // ───────────── 下载 ─────────────

  /** 缺的文件都下好；几处同时要时共用一次下载。signal 只表示这一处不等了，没人等时才真的停 */
  async ensure(signal?: AbortSignal): Promise<void> {
    const s = this.status();
    if (s.unsupported) throw new TtsError(s.unsupported, false);
    if (s.state === "ready") return;
    // 刚中止的那次还在收尾：等它停干净再重新下，不能跟着它一起失败
    const old = this.progress;
    if (!old || old.abort.signal.aborted) {
      const abort = new AbortController();
      const p = { bytes: 0, abort, waiters: 0, job: Promise.resolve() };
      this.progress = p;
      p.job = (old ? old.job.catch(() => {}).then(() => this.download(p)) : this.download(p)).finally(() => {
        if (this.progress === p) this.progress = null;
      });
      p.job.catch(() => {});
    }
    const p = this.progress!;
    p.waiters++;
    try {
      await raceAbort(p.job, signal);
    } catch (e) {
      if (signal?.aborted || e instanceof TtsError) throw e;
      throw new TtsError(msg("下载语音模型失败：{error}", { error: (e as Error).message }), true);
    } finally {
      if (--p.waiters === 0) p.abort.abort();
    }
  }

  private async download(p: { bytes: number; abort: AbortController }) {
    this.log("[tingvia] Downloading the built-in voice model");
    await installFiles(this.dir, this.files, p.abort.signal, (n) => (p.bytes = n));
    this.log("[tingvia] Built-in voice model downloaded");
  }

  // ───────────── 合成 ─────────────

  async voices(_signal?: AbortSignal, lang = "en"): Promise<Voice[]> {
    return BUILTIN_VOICES.map((v) => ({ id: v.id, name: lang.startsWith("zh") ? v.zh : v.en, language: v.language, gender: v.gender }));
  }

  /** 一次一句，排队来（模型只有一份，同时算也不会更快） */
  synthesize(req: SynthRequest, signal?: AbortSignal): Promise<SynthResult> {
    const run = this.queue.then(() => this.speak(req, signal));
    this.queue = run.catch(() => {});
    return run;
  }

  private async speak(req: SynthRequest, signal?: AbortSignal): Promise<SynthResult> {
    signal?.throwIfAborted();
    const voice = BUILTIN_VOICES.find((v) => v.id === req.voice);
    if (!voice) throw new TtsError(msg("没有这个声音：{voice}", { voice: req.voice }), false);
    await this.ensure(signal);
    clearTimeout(this.idle);
    const language = req.language.startsWith("zh") ? "zh" : "en";
    if (this.engine && (this.engine.dead || this.engine.language !== language)) this.stopEngine();
    const engine = (this.engine ??= this.start(language));
    try {
      await limit(engine.ready, START_TIMEOUT_MS, signal);
      const id = this.nextId++;
      const answer = new Promise<Uint8Array>((resolve, reject) => engine.pending.set(id, { resolve, reject }));
      engine.proc.stdin.write(JSON.stringify({ id, text: req.text, sid: voice.sid }) + "\n");
      engine.proc.stdin.flush();
      const pcm = await limit(answer, SENTENCE_TIMEOUT_MS, signal).finally(() => engine.pending.delete(id));
      return { audio: wav(pcm), duration: pcm.length / 2 / SAMPLE_RATE };
    } catch (e) {
      // 取消：正在算的那句停不下来，结束进程最干脆，CPU 马上还回去
      this.stopEngine();
      if (signal?.aborted || e instanceof TtsError) throw e;
      throw new TtsError(msg("内置语音出错：{error}", { error: (e as Error).message }), true);
    } finally {
      this.idle = setTimeout(() => this.stopEngine(), IDLE_MS);
      this.idle.unref?.();
    }
  }

  private start(language: string): Engine {
    const runtime = join(this.installed(this.files[0]!), "package");
    const args = [runtime, join(this.dir, "kokoro-v1.1-zh"), language, String(Math.min(4, availableParallelism()))];
    const cmd = [...selfCommand(this.launcher), ENGINE_ARG, ...args];
    const proc = Bun.spawn(cmd, { stdin: "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true });
    const pending = new Map<number, Pending>();
    let up!: () => void;
    let failed!: (e: Error) => void;
    const ready = new Promise<void>((a, b) => ((up = a), (failed = b)));
    ready.catch(() => {});
    const engine: Engine = { language, proc, ready, pending, dead: false };
    const die = (e: Error) => {
      engine.dead = true;
      failed(e);
      for (const p of pending.values()) p.reject(e);
    };
    void (async () => {
      let rest = "";
      const decoder = new TextDecoder();
      for await (const chunk of proc.stdout) {
        rest += decoder.decode(chunk, { stream: true });
        const lines = rest.split("\n");
        rest = lines.pop()!;
        for (const line of lines) {
          let m: { ready?: boolean; id?: number; audio?: string; error?: string };
          try {
            m = JSON.parse(line);
          } catch {
            continue; // 运行库自己往标准输出打的字
          }
          const p = m.id == null ? undefined : pending.get(m.id);
          if (m.ready) up();
          else if (p) m.audio ? p.resolve(new Uint8Array(Buffer.from(m.audio, "base64"))) : p.reject(new Error(m.error ?? "no audio"));
          else if (m.id == null && m.error) failed(new Error(m.error));
        }
      }
      const code = await proc.exited;
      die(new Error(proc.signalCode ? `engine killed (${proc.signalCode}); is there enough memory?` : `engine exited (${code})`));
    })().catch((e) => die(e as Error));
    return engine;
  }

  /** 手上没有句子要合成就先退出，把内存让给别的活 */
  release() {
    if (this.engine?.pending.size === 0) this.stopEngine();
  }

  private stopEngine() {
    clearTimeout(this.idle);
    const e = this.engine;
    this.engine = null;
    if (e) {
      e.dead = true;
      e.proc.kill("SIGKILL");
    }
  }

  stop() {
    this.progress?.abort.abort();
    this.stopEngine();
  }
}

/** 再启动一次自己：单文件二进制直接跑；源码运行是 bun src/index.ts。index.ts 看到后面的参数就只跑合成或听写 */
export function selfCommand(launcher: string | null): string[] {
  if (launcher) return launcher.split(" ");
  return import.meta.url.includes("$bunfs") || import.meta.url.includes("~BUN") ? [process.execPath] : [process.execPath, join(import.meta.dir, "../index.ts")];
}

/** 运行库要 glibc，这台是 musl（Alpine），又没有另带一份 */
export const needsGlibc = (launcher: string | null) => !launcher && process.platform === "linux" && existsSync(`/lib/ld-musl-${process.arch === "x64" ? "x86_64" : "aarch64"}.so.1`);

/** 文件装好后的位置：运行库解开成目录，其余原样 */
export const installedPath = (dir: string, f: RemoteFile) => join(dir, f.path.replace(/\.tgz$/, ""));

/** 内置语音和「文字跟着录音走」共用运行库，一次只装一批，免得两边同时写一个文件 */
const installing = new Gate(1);

/** 缺的文件依次下好、装好。onBytes：一共有了多少字节（算上本来就有的） */
export function installFiles(dir: string, files: RemoteFile[], signal: AbortSignal, onBytes: (n: number) => void): Promise<void> {
  return installing.run(async () => {
    let bytes = 0;
    for (const f of files) {
      signal.throwIfAborted();
      const target = installedPath(dir, f);
      if (!existsSync(target)) {
        const path = join(dir, f.path);
        await fetchFile(f, path, signal, (n) => onBytes(bytes + n));
        if (f.path.endsWith(".tgz")) {
          await rm(`${target}.tmp`, { recursive: true, force: true });
          await untar(gunzipSync(await Bun.file(path).bytes()), `${target}.tmp`);
          await rename(`${target}.tmp`, target);
          await rm(path, { force: true });
        }
      }
      onBytes((bytes += f.size));
    }
  });
}

/** 按平台下载的 ffmpeg：装好后的路径（可能还没下） */
export const downloadedFfmpeg = (dataDir: string) => join(dataDir, "tts-engine", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
export const canDownloadFfmpeg = () => ffmpegFile(`${process.platform}-${process.arch}`) != null;

export async function downloadFfmpeg(dataDir: string, signal?: AbortSignal): Promise<string> {
  const target = downloadedFfmpeg(dataDir);
  if (existsSync(target)) return target;
  const f = ffmpegFile(`${process.platform}-${process.arch}`)!;
  const gz = join(dirname(target), f.path);
  try {
    await fetchFile(f, gz, signal);
    await Bun.write(`${target}.tmp`, gunzipSync(await Bun.file(gz).bytes()));
    await chmod(`${target}.tmp`, 0o755);
    await rename(`${target}.tmp`, target);
    await rm(gz, { force: true });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new TtsError(msg("下载 ffmpeg 失败：{error}", { error: (e as Error).message }), true);
  }
  return target;
}

/** 上一个文件从第几个地址下成的：官方源连不上时，后面的文件不用每个都先等它超时 */
let preferred = 0;

/**
 * 下载一个文件：地址轮流试（国内连不上官方源时换镜像；连得上但只有几 KB/s 也换），断了从断点接着下，下完核对校验值才改成正式的名字。
 * 每个地址都试过两遍之后不再嫌慢，免得网速本来就低的一直下不完。
 */
export async function fetchFile(f: RemoteFile, path: string, signal?: AbortSignal, onBytes: (n: number) => void = () => {}, slow = { ms: 10_000, bytes: 1_000_000 }) {
  const part = `${path}.part`;
  await mkdir(dirname(path), { recursive: true });
  let last: Error = new Error("no source");
  for (let attempt = 0; attempt < f.urls.length * 3; attempt++) {
    signal?.throwIfAborted();
    if (attempt >= f.urls.length) await Bun.sleep(1000 * attempt);
    const index = (preferred + attempt) % f.urls.length;
    try {
      let have = await stat(part).then((s) => s.size, () => 0);
      const stall = new AbortController();
      let timer = setTimeout(() => stall.abort(new Error("timed out")), 20_000);
      let since = have;
      const pace = f.urls.length > 1 && attempt < f.urls.length * 2
        ? setInterval(() => {
            if (have - since < slow.bytes) stall.abort(new Error("too slow"));
            since = have;
          }, slow.ms)
        : undefined;
      try {
        const res = await fetch(f.urls[index]!, { headers: have > 0 ? { Range: `bytes=${have}-` } : {}, signal: signal ? AbortSignal.any([signal, stall.signal]) : stall.signal });
        if (res.status === 416) {
          await rm(part, { force: true });
          throw new Error("HTTP 416");
        }
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        if (res.status !== 206) have = 0;
        const { open } = await import("node:fs/promises");
        const out = await open(part, have > 0 ? "a" : "w");
        try {
          for await (const chunk of res.body) {
            clearTimeout(timer);
            timer = setTimeout(() => stall.abort(new Error("timed out")), 30_000);
            await out.write(chunk);
            onBytes((have += chunk.length));
          }
        } finally {
          await out.close();
        }
      } finally {
        clearTimeout(timer);
        clearInterval(pace);
      }
      const hash: Hash = createHash(f.algorithm);
      for await (const chunk of Bun.file(part).stream()) hash.update(chunk);
      if (hash.digest(f.algorithm === "sha512" ? "base64" : "hex") !== f.hash) {
        await rm(part, { force: true });
        throw new Error("checksum mismatch");
      }
      await rename(part, path);
      preferred = index;
      return;
    } catch (e) {
      if (signal?.aborted) throw e;
      last = e as Error;
    }
  }
  throw last;
}

/** 解开 npm 包（ustar）：只要普通文件，路径不许跑出目录 */
export async function untar(tar: Uint8Array, dir: string) {
  const text = (o: number, n: number) => Buffer.from(tar.subarray(o, o + n)).toString("utf8").replace(/\0.*$/s, "");
  for (let o = 0; o + 512 <= tar.length && tar[o] !== 0; ) {
    const size = parseInt(text(o + 124, 12).trim() || "0", 8);
    const prefix = text(o + 345, 155);
    const name = (prefix ? `${prefix}/` : "") + text(o, 100);
    const type = tar[o + 156];
    if ((type === 0x30 || type === 0) && !name.split(/[\\/]/).includes("..") && !name.startsWith("/")) {
      const path = join(dir, name);
      await mkdir(dirname(path), { recursive: true });
      await Bun.write(path, tar.subarray(o + 512, o + 512 + size));
    }
    o += 512 + Math.ceil(size / 512) * 512;
  }
}

/** signal 一到就不等了（那件事本身不停） */
export function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

function limit<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  let timer: Timer;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timed out")), ms)));
  return raceAbort(Promise.race([p, late]), signal).finally(() => clearTimeout(timer));
}
