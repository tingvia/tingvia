import { createRequire } from "node:module";
import { constants, setPriority } from "node:os";
import { join } from "node:path";

// 「文字跟着录音走」的听写进程（recognizer.ts 启动）。和内置语音一样单独一个进程：退出就把内存全还了，
// 原生库崩溃不会带倒服务端，优先级最低。
//
// 启动参数：asr-engine <运行库目录> <模型目录> <vad 模型> <zh|en> <线程数> <ffmpeg>
// 协议：标准输入一行 {"path", "from"}（从第几秒开始听，接着上次的）；标准输出每行一个
//   {"ready":true}；{"tokens":[[字, 秒], …], "at": 听到第几秒}（一小段一行）；{"done":true, "at": 总秒数} 或 {"error", "at": 听到第几秒}。
// 标准输入关了（服务端退出）就结束自己；ffmpeg 的管道断了也会跟着退出。

export const ASR_ARG = "asr-engine";

const RATE = 16000;
const WINDOW = 512;
/** 每段前后各补 0.1 秒静音，句首句尾的字不容易丢 */
const PAD = RATE / 10;

export async function runRecognizer(args: string[]): Promise<never> {
  const [runtime, model, vadModel, language, threads, ffmpeg] = args as [string, string, string, string, string, string];
  try {
    setPriority(constants.priority.PRIORITY_LOW);
  } catch {}
  const send = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
  const quit = () => {
    process.kill(process.pid, "SIGKILL");
    process.exit(0);
  };
  let addon: any;
  let recognizer: unknown;
  let vad: unknown;
  try {
    addon = createRequire(import.meta.url)(join(runtime, "sherpa-onnx.node"));
    const file = join(model, "model.int8.onnx");
    recognizer = addon.createOfflineRecognizer({
      featConfig: { sampleRate: RATE, featureDim: 80 },
      modelConfig: {
        ...(language === "zh" ? { zipformerCtc: { model: file } } : { nemoCtc: { model: file } }),
        tokens: join(model, "tokens.txt"),
        numThreads: Number(threads),
        provider: "cpu",
        debug: false,
      },
      decodingMethod: "greedy_search",
    });
    vad = addon.createVoiceActivityDetector(
      {
        sileroVad: { model: vadModel, threshold: 0.4, minSilenceDuration: 0.3, minSpeechDuration: 0.25, maxSpeechDuration: 20, windowSize: WINDOW },
        sampleRate: RATE,
        numThreads: 1,
        provider: "cpu",
        debug: false,
      },
      60,
    );
  } catch (e) {
    send({ error: (e as Error).message });
    process.exit(1);
  }
  send({ ready: true });

  const listen = async (path: string, from: number) => {
    // -ss 放在 -i 后面：从头解码再丢掉前面的，慢一点但时间准（没有索引的 MP3 直接跳会偏）
    const proc = Bun.spawn(
      [ffmpeg, "-nostdin", "-v", "error", "-i", path, ...(from > 0 ? ["-ss", String(from)] : []), "-map", "0:a:0", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    const stderr = new Response(proc.stderr).text();
    const window = new Float32Array(WINDOW);
    let filled = 0;
    let heard = 0;
    const drain = async () => {
      while (!addon.voiceActivityDetectorIsEmpty(vad)) {
        const s = addon.voiceActivityDetectorFront(vad, false) as { start: number; samples: Float32Array };
        addon.voiceActivityDetectorPop(vad);
        const samples = new Float32Array(s.samples.length + PAD * 2);
        samples.set(s.samples, PAD);
        const stream = addon.createOfflineStream(recognizer);
        addon.acceptWaveformOffline(stream, { samples, sampleRate: RATE });
        await addon.decodeOfflineStreamAsync(recognizer, stream);
        const r = JSON.parse(addon.getOfflineStreamResultAsJson(stream)) as { tokens: string[]; timestamps: number[] };
        const start = from + s.start / RATE;
        send({
          tokens: r.tokens.map((t, i) => [t, round(Math.max(start, start + (r.timestamps[i] ?? 0) - PAD / RATE))]),
          at: round(start + s.samples.length / RATE),
        });
      }
    };
    let odd: number | null = null;
    for await (const chunk of proc.stdout) {
      // 一个采样两个字节，管道可能正好从中间断开
      let i = 0;
      const put = (lo: number, hi: number) => {
        window[filled++] = (((hi << 8) | lo) << 16 >> 16) / 32768;
      };
      const flush = async () => {
        if (filled < WINDOW) return;
        addon.voiceActivityDetectorAcceptWaveform(vad, window);
        heard += filled;
        filled = 0;
        if (!addon.voiceActivityDetectorIsEmpty(vad)) await drain();
      };
      if (odd != null && chunk.length > 0) {
        put(odd, chunk[i++]!);
        odd = null;
        await flush();
      }
      for (; i + 1 < chunk.length; i += 2) {
        put(chunk[i]!, chunk[i + 1]!);
        if (filled === WINDOW) await flush();
      }
      if (i < chunk.length) odd = chunk[i]!;
    }
    heard += filled;
    if (filled > 0) addon.voiceActivityDetectorAcceptWaveform(vad, window.fill(0, filled));
    addon.voiceActivityDetectorFlush(vad);
    await drain();
    const code = await proc.exited;
    const said = (await stderr).trim();
    // 读到一半磁盘掉线时 ffmpeg 也当成正常结束：不能把听到的这一半当成整个录音
    if (heard === 0 || code !== 0 || /Input\/output error/i.test(said)) throw Object.assign(new Error((said.length > 800 ? `${said.slice(0, 400)} … ${said.slice(-400)}` : said) || `ffmpeg exited (${code})`), { at: heard / RATE });
    send({ done: true, at: round(from + heard / RATE) });
  };

  let rest = "";
  const decoder = new TextDecoder();
  for await (const chunk of Bun.stdin.stream()) {
    rest += decoder.decode(chunk, { stream: true });
    const nl = rest.indexOf("\n");
    if (nl < 0) continue;
    const job = JSON.parse(rest.slice(0, nl)) as { path: string; from: number };
    rest = rest.slice(nl + 1);
    void listen(job.path, job.from).catch((e) => send({ error: (e as Error).message, at: (e as { at?: number }).at }));
  }
  quit();
  return undefined as never;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
