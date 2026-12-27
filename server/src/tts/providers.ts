import { msg, type Msg } from "../i18n";

/**
 * 合成协议：一次合成一段文字（一句或几句），返回音频、实际时长和可选的词时间。
 * 本地 worker、转换服务说同一种 HTTP 协议（WorkerSynthesizer）；第三方 API 由适配器转成它（OpenAISynthesizer）。
 */
export type SynthRequest = {
  text: string;
  language: string;
  voice: string;
  /** 这一句在任务里的编号（hub.ts 用；会连出去的来源不发它） */
  key?: string;
};

/** 词时间：秒（相对这段音频开头），offset / length 是文字里的 UTF-16 区间 */
export type SynthWord = { start: number; end: number; text: string; offset: number; length: number };

export type SynthResult = {
  /** 音频原始字节（WAV 最好；其他格式由 ffmpeg 转） */
  audio: Uint8Array;
  duration?: number;
  words?: SynthWord[];
};

export type Voice = { id: string; name: string; language: string | null; gender: string | null };
/** 电脑报上来的声音：可以另带各语言的名字 */
export type StoredVoice = Voice & { names?: { zh?: string; en?: string } };

export interface Synthesizer {
  synthesize(req: SynthRequest, signal?: AbortSignal): Promise<SynthResult>;
  /** lang：声音名称用哪种语言（worker 的声音有中英文名） */
  voices(signal?: AbortSignal, lang?: string): Promise<Voice[]>;
}

/**
 * openai / worker：服务器去连它，后台「设置」里添加。
 * builtin：这台服务器自己合成（builtin.ts）；computer / agent：它们来连服务器（computers.ts）。这三种不存进设置
 */
export type SourceKind = "openai" | "worker" | "builtin" | "computer" | "agent";

/** 后台「设置 → 有声版 → 高级」里添加的语音服务（存在 settings 表的 ttsSources 里） */
export type TtsSource = {
  id: string;
  name: string;
  kind: SourceKind;
  baseUrl: string;
  apiKey: string | null;
  model: string | null;
  voice: string | null;
  createdAt: number;
};

/** 合成失败：message 给人看（按语言生成）；retryable = 可能是暂时的（网络、限流、服务端 5xx），值得重试 */
export class TtsError extends Error {
  constructor(
    readonly msg: Msg,
    readonly retryable: boolean,
    /** 书本身的问题是哪种，接口拿它当错误码。不叫 code：有 code 的会被当成文件系统的错（contents.ts） */
    readonly reason?: "encrypted" | "no_text",
  ) {
    super(msg.render("en"));
  }
}

/** 自带 worker（server/tts-worker）用的模型：写进音频的 AI 合成说明 */
export const WORKER_MODEL = "CosyVoice2-0.5B";

const REQUEST_TIMEOUT_MS = 120_000;

/** OpenAI 没有列声音的接口，用文档里的固定列表（tts-1 / gpt-4o-mini-tts 都支持的） */
export const OPENAI_VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse"];

export function createSynthesizer(source: TtsSource): Synthesizer {
  return source.kind === "worker" ? new WorkerSynthesizer(source) : new OpenAISynthesizer(source);
}

const trimUrl = (u: string) => u.trim().replace(/\/+$/, "");

async function request(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (e) {
    if (signal?.aborted) throw e;
    const err = e as Error;
    if (timeout.aborted) throw new TtsError(msg("语音服务没有响应（超过 {seconds} 秒）", { seconds: REQUEST_TIMEOUT_MS / 1000 }), true);
    throw new TtsError(msg("连不上语音服务：{error}", { error: err.message }), true);
  }
}

/** 把 HTTP 错误转成说得清楚的原因 */
async function failure(res: Response): Promise<TtsError> {
  const body = await res.text().catch(() => "");
  let detail = body.slice(0, 300);
  let code = "";
  try {
    const j = JSON.parse(body);
    const e = j?.error ?? j;
    detail = String(e?.message ?? e?.detail ?? j?.detail ?? detail);
    code = String(e?.code ?? e?.type ?? "");
  } catch {}
  detail = detail.replace(/\s+/g, " ").trim() || res.statusText || String(res.status);
  const status = res.status;
  if (status === 401 || status === 403) return new TtsError(msg("Key 不对或没有权限（{status}）：{detail}", { status, detail }), false);
  if (status === 429 && /quota|billing|balance|credit/i.test(code + detail)) return new TtsError(msg("语音服务的额度用完了：{detail}", { detail }), false);
  if (status === 429) return new TtsError(msg("请求太频繁，语音服务限流了：{detail}", { detail }), true);
  if (status === 404) return new TtsError(msg("地址或模型不对（404）：{detail}", { detail }), false);
  if (status >= 500) return new TtsError(msg("语音服务出错（{status}）：{detail}", { status, detail }), true);
  return new TtsError(msg("语音服务拒绝了请求（{status}）：{detail}", { status, detail }), false);
}

/**
 * OpenAI 兼容的 `POST {baseUrl}/audio/speech`（OpenAI、Azure OpenAI 的兼容端点、Kokoro-FastAPI、LocalAI 等）。
 * 要 WAV（时长精确、不用解码）；没有词时间，由服务端估算。
 */
export class OpenAISynthesizer implements Synthesizer {
  constructor(private readonly source: Pick<TtsSource, "baseUrl" | "apiKey" | "model">) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (this.source.apiKey) h.Authorization = `Bearer ${this.source.apiKey}`;
    return h;
  }

  async synthesize(req: SynthRequest, signal?: AbortSignal): Promise<SynthResult> {
    const res = await request(
      `${trimUrl(this.source.baseUrl)}/audio/speech`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ model: this.source.model || "tts-1", input: req.text, voice: req.voice, response_format: "wav" }),
      },
      signal,
    );
    if (!res.ok) throw await failure(res);
    const audio = new Uint8Array(await res.arrayBuffer());
    if (audio.length === 0) throw new TtsError(msg("语音服务返回了空的音频"), true);
    return { audio };
  }

  /** 有的兼容服务（Kokoro-FastAPI）有 `GET /audio/voices`；没有就用 OpenAI 的固定列表 */
  async voices(signal?: AbortSignal): Promise<Voice[]> {
    try {
      const res = await request(`${trimUrl(this.source.baseUrl)}/audio/voices`, { headers: this.headers() }, signal);
      if (res.ok) {
        const list = parseVoices(await res.json());
        if (list.length > 0) return list;
      }
    } catch (e) {
      if (signal?.aborted) throw e;
    }
    return OPENAI_VOICES.map((id) => ({ id, name: id, language: null, gender: null }));
  }
}

/** 本地 worker / 转换服务：第 4 节的原生协议，`POST {baseUrl}/v1/synthesize`、`GET {baseUrl}/v1/voices` */
export class WorkerSynthesizer implements Synthesizer {
  constructor(private readonly source: Pick<TtsSource, "baseUrl" | "apiKey">) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (this.source.apiKey) h.Authorization = `Bearer ${this.source.apiKey}`;
    return h;
  }

  async synthesize(req: SynthRequest, signal?: AbortSignal): Promise<SynthResult> {
    const res = await request(
      `${trimUrl(this.source.baseUrl)}/v1/synthesize`,
      { method: "POST", headers: this.headers(), body: JSON.stringify({ text: req.text, language: req.language, voice: req.voice, format: "wav" }) },
      signal,
    );
    if (!res.ok) throw await failure(res);
    const j = (await res.json().catch(() => null)) as { audio?: unknown; duration?: unknown; words?: unknown } | null;
    if (typeof j?.audio !== "string") throw new TtsError(msg("语音服务返回的内容不对：{error}", { error: "audio" }), true);
    const words = Array.isArray(j.words)
      ? (j.words as SynthWord[]).filter((w) => [w?.start, w?.end, w?.offset, w?.length].every((n) => typeof n === "number" && Number.isFinite(n)))
      : undefined;
    return { audio: new Uint8Array(Buffer.from(j.audio, "base64")), duration: typeof j.duration === "number" ? j.duration : undefined, words };
  }

  async voices(signal?: AbortSignal, lang = "en"): Promise<Voice[]> {
    const res = await request(`${trimUrl(this.source.baseUrl)}/v1/voices`, { headers: { ...this.headers(), "Accept-Language": lang } }, signal);
    if (!res.ok) throw await failure(res);
    return parseVoices(await res.json());
  }
}

/** 声音列表的几种写法：["a", "b"]、{ voices: [...] }、[{ id, name, language, gender }] */
function parseVoices(j: unknown): Voice[] {
  const list = Array.isArray(j) ? j : Array.isArray((j as { voices?: unknown })?.voices) ? (j as { voices: unknown[] }).voices : [];
  return list
    .map((v): Voice | null => {
      if (typeof v === "string") return { id: v, name: v, language: null, gender: null };
      const o = v as Record<string, unknown>;
      const id = typeof o?.id === "string" ? o.id : typeof o?.voice_id === "string" ? o.voice_id : typeof o?.name === "string" ? o.name : null;
      if (!id) return null;
      const str = (x: unknown) => (typeof x === "string" && x ? x : null);
      return { id, name: str(o.name) ?? id, language: str(o.language) ?? str(o.lang), gender: str(o.gender) };
    })
    .filter((v): v is Voice => v != null);
}
