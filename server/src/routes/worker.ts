import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppContext } from "../context";
import { readLimited } from "../agents/covers";
import { computerByHeader, updateComputer, type ComputerRow } from "../tts/computers";
import { programHash } from "../tts/program";
import type { StoredVoice, SynthWord } from "../tts/providers";

// /api/worker/v1：帮忙转有声书的电脑和 Agent 来领句子、交回声音。
// 只认 `Authorization: Bearer` 里的 tvc_ / 有 convert 权限的 tvk_。对面是程序，报错用英文，写清楚怎么办。
// 只给句子的文字：没有文件路径、整本书，也看不到别的任务。

export const WORKER_PATH = "/api/worker/v1";

/** 一句至多 120 个汉字或 300 个字母：48 kHz 立体声浮点的 WAV 念一分钟也就 23 MB */
export const MAX_AUDIO_BYTES = 24 * 1024 * 1024;
const MAX_JSON = 256 * 1024;
const MAX_VOICES = 200;
const MAX_BATCH = 16;
const DEFAULT_BATCH = 4;
const MAX_WAIT_SECONDS = 25;
/** 一台机器同时最多交几句：占的内存有数 */
const MAX_UPLOADS = 4;

type Env = { Variables: { computer: ComputerRow } };

export function workerRoutes(ctx: AppContext) {
  const app = new Hono<Env>();
  const { db, tts } = ctx;
  const uploads = new Map<string, number>();

  const fail = (c: Context, status: 400 | 401 | 403 | 404 | 413 | 422 | 429, code: string, message: string) => c.json({ error: { code, message } }, status);

  app.use("*", async (c, next) => {
    const who = computerByHeader(db, c.req.header("authorization"));
    if (who === 401) {
      c.header("WWW-Authenticate", 'Bearer realm="tingvia"');
      return fail(c, 401, "unauthorized", "Missing, wrong or removed token. Add this computer again in the Tingvia admin page.");
    }
    if (who === 403) return fail(c, 403, "forbidden", 'This agent connection does not have the "convert" permission.');
    c.set("computer", who);
    await next();
    c.res.headers.set("Cache-Control", "no-store");
  });
  const json = bodyLimit({ maxSize: MAX_JSON, onError: (c) => fail(c, 413, "too_large", "Request body too large.") });
  /** 请求体不是 JSON 对象时返回 null；没有请求体算空对象 */
  const read = async (c: Context): Promise<Record<string, unknown> | null> => {
    try {
      const text = await c.req.text();
      const v = text.trim() ? JSON.parse(text) : {};
      return v && typeof v === "object" && !Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  };
  const badJson = (c: Context) => fail(c, 400, "invalid_request", "Send a JSON object.");

  /** 程序启动、断线重连时先打个招呼；以前领走没交的句子马上可以再领 */
  app.post("/hello", json, async (c) => {
    const me = c.get("computer");
    const body = await read(c);
    if (!body) return badJson(c);
    const voices = body.voices === undefined ? undefined : parseVoices(body.voices);
    if (voices === null) return fail(c, 400, "invalid_request", `voices must be a list of at most ${MAX_VOICES} objects like {"id": "anna", "name": "Anna", "language": "en", "gender": "female"}.`);
    const set = {
      ...(voices && { voices }),
      ...(body.model !== undefined && { model: text(body.model) }),
      ...(body.program !== undefined && { program: text(body.program) }),
      ...(body.version !== undefined && { version: text(body.version) }),
    };
    if (Object.keys(set).length > 0) updateComputer(db, me.id, set);
    tts.hub.release(me.id);
    tts.contact(me);
    return c.json({ id: me.id, name: me.name, kind: me.kind, ...(me.kind === "computer" && { program: await programHash() }), limits: { batch: MAX_BATCH, waitSeconds: MAX_WAIT_SECONDS, audioBytes: MAX_AUDIO_BYTES, leaseSeconds: tts.hub.leaseMs / 1000 } });
  });

  /** 领一批句子。没有时等一会儿再回 204；手上一本书都没有的 204 带 Tingvia-Idle: 1，脚本可以收工 */
  app.post("/next", json, async (c) => {
    const me = c.get("computer");
    const body = await read(c);
    if (!body) return badJson(c);
    const number = (v: unknown, fallback: number, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
    const max = Math.trunc(number(body.max, DEFAULT_BATCH, 1, MAX_BATCH));
    // Agent 的书是用 MCP 领的，不会等着等着冒出来：手上没有就很快回它
    const longest = me.kind === "agent" && !tts.hasWork(me.id) ? 2 : MAX_WAIT_SECONDS;
    const wait = Math.min(longest, number(body.wait, MAX_WAIT_SECONDS, 0, MAX_WAIT_SECONDS)) * 1000;
    const batch = await tts.nextBatch(me, max, wait, c.req.raw.signal);
    if (batch) return c.json(batch);
    if (!tts.hasWork(me.id)) c.header("Tingvia-Idle", "1");
    return c.body(null, 204);
  });

  /** 交回一句：请求体就是音频文件本身 */
  app.put("/sentences/:id", async (c) => {
    const me = c.get("computer");
    const id = c.req.param("id");
    // 先看是不是它的，再读请求体
    if (!tts.ownsSentence(me.id, id)) return fail(c, 404, "not_found", "No such sentence among your books. Call /next for new ones.");
    if (Number(c.req.header("content-length") ?? 0) > MAX_AUDIO_BYTES) return fail(c, 413, "too_large", `The audio is over ${MAX_AUDIO_BYTES / 1024 / 1024} MB.`);
    const busy = uploads.get(me.id) ?? 0;
    if (busy >= MAX_UPLOADS) return fail(c, 429, "too_many_uploads", `Send at most ${MAX_UPLOADS} sentences at a time, then retry this one.`);
    uploads.set(me.id, busy + 1);
    try {
      tts.contact(me);
      if (!(await tts.expects(me.id, id))) return c.json({ accepted: false, reason: "already_done_or_not_needed" });
      // 传到一半断网：不是服务端出错，不用记日志
      const audio = await readLimited(c.req.raw.body, MAX_AUDIO_BYTES).catch(() => undefined);
      if (audio === undefined) return fail(c, 400, "invalid_request", "The upload broke off.");
      if (!audio) return fail(c, 413, "too_large", `The audio is over ${MAX_AUDIO_BYTES / 1024 / 1024} MB.`);
      if (tts.hub.checking(me.id, id)) return fail(c, 429, "being_checked", "Another upload of this sentence is being checked. Retry in a moment.");
      const problem = await tts.hub.submit(me.id, id, audio, parseWords(c.req.header("tingvia-words")), tts.ffmpeg());
      if (problem) return fail(c, 422, "bad_audio", `Not used: ${problem}. The sentence will be handed out again.`);
      return c.json({ accepted: true });
    } finally {
      const left = (uploads.get(me.id) ?? 1) - 1;
      if (left > 0) uploads.set(me.id, left);
      else uploads.delete(me.id);
    }
  });

  app.post("/sentences/:id/fail", json, async (c) => {
    const me = c.get("computer");
    const id = c.req.param("id");
    if (!tts.ownsSentence(me.id, id)) return fail(c, 404, "not_found", "No such sentence among your books.");
    const body = await read(c);
    if (!body) return badJson(c);
    tts.contact(me);
    tts.hub.fail(me.id, id, text(body.error, 300) ?? "no reason given");
    return c.json({ ok: true });
  });

  app.all("*", (c) => fail(c, 404, "not_found", "Not found. Endpoints: POST /hello, POST /next, PUT /sentences/{id}, POST /sentences/{id}/fail."));
  return app;
}

/** 对方给的短文字：去掉控制字符、截短；空的当没有 */
function text(v: unknown, max = 100): string | null {
  if (typeof v !== "string") return null;
  return v.replace(/\p{Cc}+/gu, " ").trim().slice(0, max) || null;
}

function parseVoices(v: unknown): StoredVoice[] | null {
  if (!Array.isArray(v) || v.length > MAX_VOICES) return null;
  const out: StoredVoice[] = [];
  for (const x of v) {
    const o = (typeof x === "string" ? { id: x } : x) as Record<string, unknown> | null;
    const id = text(o?.id);
    if (!o || !id) return null;
    const n = (o.names ?? {}) as Record<string, unknown>;
    const names = { ...(text(n.zh) && { zh: text(n.zh)! }), ...(text(n.en) && { en: text(n.en)! }) };
    out.push({ id, name: text(o.name) ?? id, language: text(o.language, 20), gender: text(o.gender, 20), ...(Object.keys(names).length > 0 && { names }) });
  }
  return out;
}

/** 可选的词时间：头里一段 JSON [[开始秒, 结束秒, 在句子里的位置, 长度], …]（UTF-16）。不对就当没给，由服务端估 */
function parseWords(header: string | undefined): SynthWord[] | undefined {
  if (!header) return undefined;
  try {
    const list = JSON.parse(header) as unknown;
    if (!Array.isArray(list) || list.length > 200) return undefined;
    let last = 0;
    const words = list.map((w) => {
      const [start, end, offset, length] = w as number[];
      if (![start, end, offset, length].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0) || !(start! >= last && end! >= start!)) throw 0;
      last = start!;
      return { start: start!, end: end!, offset: Math.trunc(offset!), length: Math.trunc(length!), text: "" };
    });
    return words;
  } catch {
    return undefined;
  }
}
