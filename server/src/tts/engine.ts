import { createRequire } from "node:module";
import { constants, setPriority } from "node:os";
import { join } from "node:path";

// 内置语音的合成进程（builtin.ts 启动）。单独一个进程：模型占约 1 GB 内存，闲下来退出就全还了；
// 原生库万一崩溃也不会带倒服务端；优先级调到最低，播放、扫描先用 CPU。
//
// 启动参数：tts-engine <运行库目录> <模型目录> <zh|en> <线程数>
// 协议：标准输入每行一个 {"id","text","sid"}，标准输出每行一个 {"id","audio"(base64 的 16 位 PCM，24 kHz)} 或 {"id","error"}；
// 准备好时先输出 {"ready":true}。标准输入关了（服务端退出）就退出。

export const ENGINE_ARG = "tts-engine";

export async function runEngine(args: string[]): Promise<never> {
  const [runtime, model, language, threads] = args as [string, string, string, string];
  try {
    setPriority(constants.priority.PRIORITY_LOW);
  } catch {}
  const send = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
  let addon: any;
  let tts: unknown;
  try {
    addon = createRequire(import.meta.url)(join(runtime, "sherpa-onnx.node"));
    const f = (name: string) => join(model, name);
    tts = addon.createOfflineTts({
      model: {
        kokoro: {
          model: f("model.onnx"),
          voices: f("voices.bin"),
          tokens: f("tokens.txt"),
          dataDir: f("espeak-ng-data"),
          lexicon: `${f("lexicon-us-en.txt")},${f("lexicon-zh.txt")}`,
          lang: "",
        },
        numThreads: Number(threads),
        provider: "cpu",
        debug: false,
      },
      // 中文的数字、日期、电话规则。英文书不能用：「$3.50」里的数字会按中文转写，然后丢掉
      ruleFsts: language === "zh" ? ["date-zh.fst", "phone-zh.fst", "number-zh.fst"].map(f).join(",") : "",
      maxNumSentences: 1,
    });
  } catch (e) {
    send({ error: (e as Error).message });
    process.exit(1);
  }
  send({ ready: true });

  // 合成放在原生库自己的线程里：主线程要一直读标准输入，服务端没了（哪怕是 kill -9）才能马上知道
  let last = Promise.resolve();
  const say = async (id: number, text: string, sid: number) => {
    try {
      const r = await addon.offlineTtsGenerateAsync(tts, { text: speakable(text, language), sid, speed: 1, enableExternalBuffer: false });
      send({ id, audio: pcm16(r.samples).toString("base64") });
    } catch (e) {
      send({ id, error: (e as Error).message });
    }
  };
  let rest = "";
  const decoder = new TextDecoder();
  for await (const chunk of Bun.stdin.stream()) {
    rest += decoder.decode(chunk, { stream: true });
    for (let nl = rest.indexOf("\n"); nl >= 0; nl = rest.indexOf("\n")) {
      const line = rest.slice(0, nl);
      rest = rest.slice(nl + 1);
      if (!line) continue;
      const { id, text, sid } = JSON.parse(line) as { id: number; text: string; sid: number };
      last = last.then(() => say(id, text, sid));
    }
  }
  // 正念着的那句没人要了。正常退出会等原生线程，所以直接结束自己
  process.kill(process.pid, "SIGKILL");
  process.exit(0);
}

/** 念之前的整理：两边有空格的「·」「—」读成停顿，人名里的间隔号去掉（列夫·托尔斯泰），英文的 $3.50 换成 3.50 dollars */
export function speakable(text: string, language: string): string {
  const zh = language === "zh";
  let s = text.replace(/\s+[·•・|｜—–-]+\s+/g, zh ? "，" : ", ").replace(/(?<=[\p{L}\p{N}])[·•・](?=[\p{L}\p{N}])/gu, "");
  if (!zh) s = s.replace(/([$£€])\s?(\d[\d,]*(?:\.\d+)?)/g, (_, c: string, n: string) => `${n.replaceAll(",", "")} ${{ $: "dollars", "£": "pounds", "€": "euros" }[c]}`);
  return s;
}

function pcm16(samples: Float32Array): Buffer {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-1, Math.min(1, samples[i]!)) * 32767;
  return Buffer.from(out.buffer);
}
