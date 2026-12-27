import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { msg, type Msg } from "../i18n";
import { memoryLimit } from "../lib/memory";
import { installedPath, installFiles, MIN_MEMORY, needsGlibc, selfCommand } from "../tts/builtin";
import { runtimeFile, type RemoteFile } from "../tts/builtin-files";
import { TtsError } from "../tts/providers";
import { ASR_ARG } from "./engine";
import type { Lang, Token } from "./match";
import { SPEECH_MODELS, VAD_FILE } from "./model-files";

/** 用几个线程：试验里 2 个就够快（10 小时的书在 N100 上一个多小时），剩下的留给播放和转码 */
const THREADS = 2;
/** 这么久没有一点动静就当它卡死了。一小段最长 20 秒，再慢的机器也用不了一分钟；长时间没人说话（配乐）时只有解码 */
const STALL_MS = 10 * 60_000;

/** 听到的一小段：字和时间，听到第几秒了 */
export type Heard = { tokens: Token[]; at: number };

/** 一个录音听不了：msg 是给用户看的话；message 是原文，只进日志（录音的路径换成文件名） */
export class ListenError extends Error {
  constructor(
    readonly msg: Msg,
    detail: string,
  ) {
    super(detail);
  }
}

/** ffmpeg 报的错 → 用户看得懂的话。heard：出错前听到了第几秒 */
export function listenError(detail: string, path: string, heard = 0): ListenError {
  const has = (re: RegExp) => re.test(detail);
  const m = has(/No such file or directory/i)
    ? msg("找不到这个录音文件，可能移走了，或者磁盘没有连上")
    : has(/Permission denied|Operation not permitted/i)
      ? msg("服务端没有权限读这个录音文件")
      : heard > 0 || has(/Input\/output error/i)
        ? msg("这个录音读到一半断了，文件可能不完整，或者磁盘断开了")
        : has(/matches no streams|Failed to set value '0:a:0'/i)
          ? msg("这个文件里没有声音")
          : has(/Decoder .*not found|no decoder|Unknown decoder|Unsupported codec|could not find codec|not (yet )?implemented|not supported/i)
            ? msg("服务端不支持这个录音的格式")
            : msg("这个录音文件打不开，可能已经损坏");
  return new ListenError(m, detail.replaceAll(path, basename(path)).replace(/\s*\n\s*/g, "; "));
}

/** 把录音听写成带时间的字。测试里换成假的 */
export interface Recognizer {
  /** 不能用的原因；null 表示能用 */
  unsupported(): Msg | null;
  /** 这种语言的模型都下好了 */
  ready(lang: Lang): boolean;
  prepare(lang: Lang, signal: AbortSignal): Promise<void>;
  /** 从第 from 秒听到结尾，一小段一小段地交出来；返回录音总共几秒。signal 一到就结束进程；听不了抛 ListenError */
  listen(job: { path: string; lang: Lang; from: number; ffmpeg: string }, onHeard: (h: Heard) => void, signal: AbortSignal): Promise<number>;
}

export class SpeechRecognizer implements Recognizer {
  private readonly dir: string;
  private readonly platform = `${process.platform}-${process.arch}`;
  private readonly runtime: RemoteFile | null = runtimeFile(this.platform);

  constructor(
    dataDir: string,
    private readonly launcher: string | null,
    private readonly log: (m: string) => void = () => {},
  ) {
    this.dir = join(dataDir, "tts-engine");
  }

  unsupported(): Msg | null {
    if (!this.runtime) return msg("「文字跟着录音走」不支持这种处理器或系统（{platform}）", { platform: this.platform });
    if (needsGlibc(this.launcher)) return msg("「文字跟着录音走」不支持这种处理器或系统（{platform}）", { platform: `${this.platform}, musl` });
    if (memoryLimit() < MIN_MEMORY) return msg("内存不够：「文字跟着录音走」要求至少 2 GB 内存");
    return null;
  }

  private files = (lang: Lang): RemoteFile[] => [...(this.runtime ? [this.runtime] : []), VAD_FILE, ...SPEECH_MODELS[lang].files];

  ready(lang: Lang): boolean {
    return this.files(lang).every((f) => existsSync(installedPath(this.dir, f)));
  }

  async prepare(lang: Lang, signal: AbortSignal): Promise<void> {
    if (this.ready(lang)) return;
    this.log(`[tingvia] Downloading the listening model (${SPEECH_MODELS[lang].name})`);
    try {
      await installFiles(this.dir, this.files(lang), signal, () => {});
    } catch (e) {
      if (signal.aborted) throw e;
      throw new TtsError(msg("下载模型失败：{error}", { error: (e as Error).message }), true);
    }
    this.log("[tingvia] Listening model downloaded");
  }

  async listen(job: { path: string; lang: Lang; from: number; ffmpeg: string }, onHeard: (h: Heard) => void, signal: AbortSignal): Promise<number> {
    signal.throwIfAborted();
    const args = [join(installedPath(this.dir, this.runtime!), "package"), join(this.dir, SPEECH_MODELS[job.lang].dir), installedPath(this.dir, VAD_FILE), job.lang, String(THREADS), job.ffmpeg];
    const proc = Bun.spawn([...selfCommand(this.launcher), ASR_ARG, ...args], { stdin: "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true });
    const kill = () => proc.kill("SIGKILL");
    signal.addEventListener("abort", kill, { once: true });
    let stalled = false;
    let started = false;
    const watch = () =>
      setTimeout(() => {
        stalled = true;
        kill();
      }, STALL_MS);
    let timer = watch();
    try {
      let rest = "";
      const decoder = new TextDecoder();
      for await (const chunk of proc.stdout) {
        clearTimeout(timer);
        timer = watch();
        rest += decoder.decode(chunk, { stream: true });
        const lines = rest.split("\n");
        rest = lines.pop()!;
        for (const line of lines) {
          let m: { ready?: boolean; tokens?: Token[]; at?: number; done?: boolean; error?: string };
          try {
            m = JSON.parse(line);
          } catch {
            continue; // 运行库自己往标准输出打的字
          }
          if (m.error) throw started ? listenError(m.error, job.path, m.at) : new ListenError(msg("听写程序启动不了，详细原因在服务端日志里"), m.error);
          if (m.ready) {
            started = true;
            proc.stdin.write(JSON.stringify({ path: job.path, from: job.from }) + "\n");
            proc.stdin.flush();
          } else if (m.done) return m.at!;
          else if (m.tokens) onHeard({ tokens: m.tokens, at: m.at! });
        }
      }
      signal.throwIfAborted();
      const code = await proc.exited;
      throw stalled
        ? new ListenError(msg("听这个录音时太久没有反应，已经停下，可以再试一次"), "timed out")
        : new ListenError(msg("听写程序中途退出了，可能是内存不够，可以再试一次"), proc.signalCode ? `engine killed (${proc.signalCode})` : `engine exited (${code})`);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", kill);
      kill();
      await proc.exited;
    }
  }
}
