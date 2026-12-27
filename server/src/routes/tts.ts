import { connectCommand } from "../tts/program";
import { Hono, type Context } from "hono";
import { asc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { assets, episodes, followJobs, works } from "../db/schema";
import type { AppContext } from "../context";
import { newId } from "../lib/crypto";
import { apiError } from "../lib/errors";
import { getInviteAddresses } from "../context";
import { jsonBody } from "../lib/body";
import { langOf, Msg, renderStored } from "../i18n";
import { expectedAudioSeconds, isOffline, remainingSeconds, type JobRow } from "../tts";
import { addComputer, ANY_ID, computer, isConnectedComputer, listComputers, updateComputer, voicesOf, type ComputerRow } from "../tts/computers";
import { TtsError, WORKER_MODEL, type SourceKind, type TtsSource } from "../tts/providers";

// 管理后台的「生成有声版」接口（/admin/api/tts/*）：合成来源、估算、试听、任务。不属于客户端协议。

const KINDS: SourceKind[] = ["openai", "worker"];
const MAX_FIELD = 500;
const MAX_COMPUTERS = 20;

type SourceInput = Partial<{ name: string; kind: string; baseUrl: string; apiKey: string | null; model: string | null; voice: string | null }>;

/** 给后台看的来源：不带 Key，只说有没有、最后 4 位 */
const sourceDto = (s: TtsSource) => ({
  id: s.id,
  name: s.name,
  kind: s.kind,
  baseUrl: s.baseUrl,
  model: s.model,
  voice: s.voice,
  hasKey: !!s.apiKey,
  keyHint: s.apiKey ? s.apiKey.slice(-4) : null,
  createdAt: new Date(s.createdAt).toISOString(),
});

/** voiceName：声音的显示名（来源列出来的），App 和后台显示用 */
type JobInput = { assetId?: string; sourceId?: string; voice?: string; voiceName?: string; replace?: boolean };

const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());
const str = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, MAX_FIELD) : null);

/** builtin / worker / openai / computer / agent；any：还没人领；null：来源已经删了、断开了 */
export const jobSourceKind = (tts: AppContext["tts"], j: Pick<JobRow, "sourceId">) => (j.sourceId === ANY_ID ? ("any" as const) : (tts.source(j.sourceId)?.kind ?? null));

export function ttsAdminRoutes(ctx: AppContext) {
  const app = new Hono();
  const { db, tts } = ctx;

  /** 合成来源 / 文档出的错：给人看的原因。422 是书的问题：encrypted 有加密，no_text 没有能念的文字，unreadable 文件打不开 */
  const ttsError = (c: Context, e: unknown, status: 422 | 502) => {
    if (e instanceof TtsError) return apiError(c, status, status === 502 ? "tts_failed" : (e.reason ?? "unreadable"), e.msg);
    throw e;
  };

  /** 校验表单；base 是修改前的来源（修改时没给的字段沿用） */
  const parseSource = (c: Context, body: SourceInput, base?: TtsSource): TtsSource | Response => {
    const name = body.name !== undefined ? str(body.name) : base?.name;
    if (!name) return apiError(c, 400, "invalid_request", "名称不能为空");
    const kind = (body.kind ?? base?.kind ?? "openai") as SourceKind;
    if (!KINDS.includes(kind)) return apiError(c, 400, "invalid_request", "未知的语音服务类型");
    const baseUrl = (body.baseUrl !== undefined ? str(body.baseUrl) : base?.baseUrl)?.replace(/\/+$/, "") ?? "";
    if (!/^https?:\/\/[^/\s]+/i.test(baseUrl)) return apiError(c, 400, "invalid_request", "地址需以 http:// 或 https:// 开头");
    // apiKey：没给 = 不改；null 或空串 = 清空
    const apiKey = body.apiKey === undefined ? (base?.apiKey ?? null) : str(body.apiKey) || null;
    const model = kind === "worker" ? WORKER_MODEL : body.model === undefined ? (base?.model ?? null) : str(body.model) || null;
    const voice = body.voice === undefined ? (base?.voice ?? null) : str(body.voice) || null;
    return { id: base?.id ?? newId(), name, kind, baseUrl, apiKey, model, voice, createdAt: base?.createdAt ?? Date.now() };
  };

  /** 内置语音的情况：能不能用、模型下了多少 */
  const builtinDto = (c: Context) => {
    const { unsupported, ...s } = tts.builtin.status();
    return { ...sourceDto(tts.builtinSource(langOf(c))), ...s, unsupported: unsupported?.render(langOf(c)) ?? null };
  };

  // ───────────── 电脑 ─────────────

  const computerDtos = (c: Context, rows: ComputerRow[] = listComputers(db)) => {
    const speeds = tts.speeds();
    const active = tts.list().filter((j) => j.status === "running" || j.status === "queued" || j.status === "paused" || isOffline(j));
    return rows.map((m) => {
      const mine = active.filter((j) => j.sourceId === m.id);
      return {
        id: m.id,
        kind: "computer" as const,
        name: m.name,
        /** 两分钟内有动静 */
        online: tts.hub.online(m.id),
        /** 从来没连上来过是 null：界面接着显示那条命令 */
        lastSeenAt: iso(m.lastSeenAt),
        createdAt: iso(m.createdAt),
        model: m.model,
        program: m.program,
        version: m.version,
        voices: voicesOf(m, langOf(c)),
        /** 正在转的（没有是 null）、还没转完的一共几本 */
        currentJobId: mine.find((j) => j.status === "running")?.id ?? null,
        jobs: mine.length,
        secondsPerAudioHour: speeds.get(m.id) ?? null,
      };
    });
  };
  /** 每个地址一条命令，局域网的在前 */
  const connect = (c: Context, token = "{token}") =>
    [...getInviteAddresses(ctx, c.req.url)]
      .sort((a, b) => Number(a.scope === "internet") - Number(b.scope === "internet"))
      .map(({ url, scope }) => ({ url, scope, command: connectCommand(url, token) }));

  app.get("/tts/computers", (c) => c.json({ items: computerDtos(c), connect: connect(c) }));

  /** 令牌和带令牌的命令只在这次响应里有 */
  app.post("/tts/computers", async (c) => {
    const body = await jsonBody<{ name?: string }>(c, { name: "string" });
    if (body instanceof Response) return body;
    const name = body.name?.trim().slice(0, 100);
    if (!name) return apiError(c, 400, "invalid_request", "名称不能为空");
    if (listComputers(db).length >= MAX_COMPUTERS) return apiError(c, 409, "too_many_computers", "电脑太多了（最多 {max} 台），请先断开不用的", { max: MAX_COMPUTERS });
    const { computer: row, token } = addComputer(db, name);
    c.header("Cache-Control", "no-store");
    return c.json({ computer: computerDtos(c, [row])[0], token, connect: connect(c, token) }, 201);
  });

  const computerParam = (c: Context) => {
    const m = computer(db, c.req.param("id") ?? "");
    return m?.kind === "computer" && isConnectedComputer(db, m) ? m : null;
  };
  app.patch("/tts/computers/:id", async (c) => {
    const m = computerParam(c);
    if (!m) return apiError(c, 404, "not_found", "没有这台电脑");
    const body = await jsonBody<{ name?: string }>(c, { name: "string" });
    if (body instanceof Response) return body;
    const name = body.name?.trim().slice(0, 100);
    if (!name) return apiError(c, 400, "invalid_request", "名称不能为空");
    updateComputer(db, m.id, { name });
    return c.json(computerDtos(c, [computer(db, m.id)!])[0]);
  });

  /** 断开：令牌马上失效，它手上的书停在「在等电脑」 */
  app.delete("/tts/computers/:id", async (c) => {
    const m = computerParam(c);
    if (!m) return apiError(c, 404, "not_found", "没有这台电脑");
    await tts.disconnect(m);
    return c.body(null, 204);
  });

  app.get("/tts/sources", (c) => {
    const speeds = tts.speeds();
    /** 转 1 小时成品要多少秒，按这个来源最近的任务实测；没有数据是 null */
    const speed = (id: string) => ({ secondsPerAudioHour: speeds.get(id) ?? null });
    const builtin = builtinDto(c);
    return c.json({ items: tts.sources().map((s) => ({ ...sourceDto(s), ...speed(s.id) })), builtin: { ...builtin, ...speed(builtin.id) }, computers: computerDtos(c), ffmpeg: tts.ffmpegAvailable() });
  });

  app.post("/tts/sources", async (c) => {
    const s = parseSource(c, await c.req.json<SourceInput>().catch(() => ({})));
    if (s instanceof Response) return s;
    tts.saveSources([...tts.sources(), s]);
    return c.json(sourceDto(s), 201);
  });

  /** 设置里存着的；内置语音、电脑不在里面，不能从这里改、删 */
  const saved = (id: string) => tts.sources().find((x) => x.id === id);
  app.patch("/tts/sources/:id", async (c) => {
    const base = saved(c.req.param("id"));
    if (!base) return apiError(c, 404, "not_found", "语音服务不存在");
    const s = parseSource(c, await c.req.json<SourceInput>().catch(() => ({})), base);
    if (s instanceof Response) return s;
    tts.saveSources(tts.sources().map((x) => (x.id === s.id ? s : x)));
    return c.json(sourceDto(s));
  });

  app.delete("/tts/sources/:id", (c) => {
    if (!saved(c.req.param("id"))) return apiError(c, 404, "not_found", "语音服务不存在");
    tts.saveSources(tts.sources().filter((x) => x.id !== c.req.param("id")));
    return c.body(null, 204);
  });

  /** 测试连接：表单里的内容（还没保存也行）；Key 没填时用已保存的那个来源的 Key */
  app.post("/tts/sources/test", async (c) => {
    const body = await c.req.json<SourceInput & { id?: string }>().catch(() => ({}) as SourceInput & { id?: string });
    const base = body.id ? saved(body.id) : undefined;
    const s = parseSource(c, { ...body, ...(body.apiKey === "" || body.apiKey === undefined ? { apiKey: undefined } : {}) }, base);
    if (s instanceof Response) return s;
    try {
      const r = await tts.test(s, s.voice, langOf(c));
      return c.json({ ok: true, voice: r.voice, voices: r.voices });
    } catch (e) {
      return ttsError(c, e, 502);
    }
  });

  app.get("/tts/sources/:id/voices", async (c) => {
    const s = tts.pickable(c.req.param("id"));
    if (!s || s.id === ANY_ID) return apiError(c, 404, "not_found", "语音服务不存在");
    try {
      return c.json({ items: await tts.voices(s, undefined, langOf(c)) });
    } catch (e) {
      return ttsError(c, e, 502);
    }
  });

  /** 估算：章节数、字数、语言、大约多长 */
  app.get("/tts/estimate/:assetId", async (c) => {
    try {
      const r = await tts.estimate(c.req.param("assetId"));
      if (!r) return apiError(c, 404, "not_found", "资源不存在");
      return c.json(r);
    } catch (e) {
      return ttsError(c, e, 422);
    }
  });

  /** 试听：合成文档开头几句，返回音频（不计入任务） */
  app.post("/tts/preview", async (c) => {
    const body = await c.req.json<{ sourceId?: string; voice?: string; assetId?: string }>().catch(() => ({}) as { sourceId?: string; voice?: string; assetId?: string });
    const s = tts.pickable(body.sourceId ?? "");
    if (!s || s.id === ANY_ID) return apiError(c, 404, "not_found", "语音服务不存在");
    const voice = str(body.voice) || s.voice;
    if (!voice) return apiError(c, 400, "invalid_request", "请选择声音");
    try {
      const r = await tts.preview(s, voice, body.assetId ?? null);
      return new Response(r.audio, { headers: { "Content-Type": sniff(r.audio), "Cache-Control": "no-store" } });
    } catch (e) {
      if (e instanceof TtsError) return apiError(c, 502, "tts_failed", e.msg);
      throw e;
    }
  });

  // ───────────── 任务 ─────────────

  const doc = alias(assets, "doc");
  const jobDtos = (c: Context, rows: JobRow[]) => {
    const lang = langOf(c);
    const ids = [...new Set(rows.map((j) => j.documentAssetId))];
    const info = new Map(
      ids.length === 0
        ? []
        : db
            .select({ id: doc.id, fileName: doc.fileName, episodeTitle: episodes.title, workId: works.id, workTitle: works.title })
            .from(doc)
            .innerJoin(episodes, eq(episodes.id, doc.episodeId))
            .innerJoin(works, eq(works.id, episodes.workId))
            .where(inArray(doc.id, ids))
            .all()
            .map((r) => [r.id, r] as const),
    );
    return rows.map((j) => {
      const d = info.get(j.documentAssetId);
      return {
        id: j.id,
        documentAssetId: j.documentAssetId,
        fileName: d?.fileName ?? null,
        episodeTitle: d?.episodeTitle ?? null,
        workId: d?.workId ?? null,
        workTitle: d?.workTitle ?? null,
        sourceId: j.sourceId,
        sourceName: tts.labels(j, lang).worker,
        model: j.model,
        voice: j.voice,
        voiceName: tts.labels(j, lang).voice,
        language: j.language,
        status: j.status,
        sourceKind: jobSourceKind(tts, j),
        /** 停下来是因为连不上来源：界面说「在等电脑」。连回来自动接着转，不用点继续 */
        offline: isOffline(j),
        phase: j.phase,
        doneChars: j.doneChars,
        totalChars: j.totalChars,
        doneChapters: j.doneChapters,
        totalChapters: j.totalChapters,
        audioSeconds: j.audioSeconds,
        expectedSeconds: expectedAudioSeconds(j),
        remainingSeconds: remainingSeconds(j),
        chapters: (j.chapters ?? []).map((ch, i) => ({ title: ch.title, chars: ch.chars, state: i < j.doneChapters ? "ready" : j.status === "running" && j.phase === "synthesizing" && i === j.doneChapters ? "working" : "waiting" })),
        error: renderStored(lang, j.error),
        createdAt: iso(j.createdAt),
        startedAt: iso(j.startedAt),
        finishedAt: iso(j.finishedAt),
      };
    });
  };
  const jobDto = (c: Context, j: JobRow) => jobDtos(c, [j])[0]!;

  /** 和这台服务器自己转书排一个队的「文字跟着录音走」：正在做的、排着的，先排的在前 */
  const followQueue = async (c: Context) => {
    const rows = db
      .select({ workId: works.id, workTitle: works.title, queuedAt: followJobs.queuedAt })
      .from(followJobs)
      .innerJoin(works, eq(works.id, followJobs.workId))
      .where(inArray(followJobs.status, ["queued", "running"]))
      .orderBy(asc(followJobs.queuedAt))
      .all();
    const items = await Promise.all(
      rows.map(async (r) => {
        const { status, done, total, etaSeconds } = await ctx.follow.status(r.workId, langOf(c));
        return { ...r, queuedAt: iso(r.queuedAt)!, status, done, total, etaSeconds };
      }),
    );
    const live = items.filter((x) => x.status === "queued" || x.status === "running" || x.status === "downloading");
    return live.sort((a, b) => Number(a.status === "queued") - Number(b.status === "queued"));
  };

  app.get("/tts/jobs", async (c) => c.json({ items: jobDtos(c, tts.list().reverse()), builtin: builtinDto(c), ffmpeg: tts.ffmpegAvailable(), follow: await followQueue(c) }));

  /** sourceId 可以是一台电脑，或 any（哪台先来归哪台，不用给声音）。replace：换一台、换个声音从头转，替掉没转完的那次 */
  app.post("/tts/jobs", async (c) => {
    const body = await c.req.json<JobInput>().catch(() => ({}) as JobInput);
    if (body.sourceId === ANY_ID && !tts.pickable(ANY_ID)) return apiError(c, 409, "no_computers", "请先添加一台电脑");
    const s = tts.pickable(body.sourceId ?? "");
    if (!s) return apiError(c, 404, "not_found", "语音服务不存在");
    let voice = "";
    let voiceName = str(body.voiceName) || null;
    if (s.id !== ANY_ID) {
      voice = str(body.voice) || s.voice || "";
      if (!voice) return apiError(c, 400, "invalid_request", "请选择声音");
      if (s.kind === "computer") {
        const voices = await tts.voices(s, undefined, langOf(c));
        if (voices.length === 0) return apiError(c, 409, "computer_never_connected", "这台电脑还没有连上来过，不知道它有哪些声音");
        const v = voices.find((x) => x.id === voice);
        if (!v) return apiError(c, 400, "invalid_request", "没有这个声音：{voice}", { voice });
        voiceName ??= v.name;
      }
    }
    const unsupported = s.kind === "builtin" && tts.builtin.status().unsupported;
    if (unsupported) return apiError(c, 409, "builtin_unsupported", unsupported);
    return tts.inTurn(async () => {
      const d = tts.document(body.assetId ?? "");
      if (!d) return apiError(c, 404, "not_found", "资源不存在");
      const blocker = tts.blocker(d);
      if (blocker) return apiError(c, 409, blocker.code, blocker.msg);
      if (body.replace !== true && tts.activeFor([d.asset.id]).some((j) => j.status !== "error")) return apiError(c, 409, "job_exists", "这份文档已经有一个进行中的任务");
      if (!tts.ffmpegAvailable()) return apiError(c, 409, "ffmpeg_missing", Msg.of("服务端没有安装 ffmpeg，无法合并音频。Docker 镜像已自带；其他部署方式请先安装 ffmpeg（或用 TINGVIA_FFMPEG 指定路径）"));
      try {
        // 先确认读得了，再拿掉旧的
        await tts.estimate(d.asset.id);
        for (const old of tts.activeFor([d.asset.id])) await tts.cancel(old.id);
        return c.json(jobDto(c, await tts.create(d.asset.id, s, voice, voiceName)), 201);
      } catch (e) {
        return ttsError(c, e, 422);
      }
    });
  });

  const control = (action: "pause" | "resume" | "cancel") => async (c: Context) => {
    const id = c.req.param("id") ?? "";
    if (!tts.get(id)) return apiError(c, 404, "not_found", "任务不存在");
    const j = action === "pause" ? await tts.pause(id) : action === "resume" ? tts.resume(id) : await tts.cancel(id);
    return c.json(jobDto(c, j!));
  };
  app.post("/tts/jobs/:id/pause", control("pause"));
  app.post("/tts/jobs/:id/resume", control("resume"));
  app.post("/tts/jobs/:id/cancel", control("cancel"));

  return app;
}

/** 试听音频的类型：看文件头 */
function sniff(b: Uint8Array): string {
  const head = String.fromCharCode(...b.subarray(0, 12));
  if (head.startsWith("RIFF")) return "audio/wav";
  if (head.startsWith("ID3") || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)) return "audio/mpeg";
  if (head.startsWith("OggS")) return "audio/ogg";
  if (head.startsWith("fLaC")) return "audio/flac";
  if (head.slice(4, 8) === "ftyp") return "audio/mp4";
  return "application/octet-stream";
}
