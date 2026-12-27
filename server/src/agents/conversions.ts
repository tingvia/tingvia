import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import type { AppContext } from "../context";
import type { DB } from "../db";
import { agentConversions, assets, episodes, generatedAudio, ttsJobs, works } from "../db/schema";
import { hasOwnMedia } from "../library/documents";
import { renderStored } from "../i18n";
import { conversionStatus as statusOf } from "../serialize";
import { isOffline, remainingSeconds } from "../tts";
import { agentComputer, ANY_ID, computerSource, listComputers, updateComputer } from "../tts/computers";
import { TtsError, type TtsSource, type Voice } from "../tts/providers";
import { ToolError } from "./errors";
import { pickBook, syncPairs } from "./links";
import { redact } from "./redact";
import type { AgentRow } from "./tokens";

// 转有声书：能不能转、怎么转都由 tts 模块决定，这里只加 Agent 的限制（来源、数量、不能重做）。

/** 一个 Agent 同时最多排几本 */
export const MAX_ACTIVE = 5;
const ACTIVE = ["queued", "running", "paused"] as const;

/** 能让 Agent 用的来源：内置语音、自己家里的 worker、连上来的电脑。OpenAI 兼容接口可能按量收费，一律不给 */
const sources = (ctx: AppContext) => [ctx.tts.builtinSource("en"), ...ctx.tts.sources().filter((s) => s.kind === "worker"), ...listComputers(ctx.db).map(computerSource)];

const voicesOf = (ctx: AppContext, s: TtsSource): Promise<Voice[]> => ctx.tts.voices(s, AbortSignal.timeout(10_000), "en");

export async function listVoices(ctx: AppContext) {
  const list = await Promise.all(
    sources(ctx).map(async (s) => {
      if (s.kind === "computer") {
        const voices = await voicesOf(ctx, s);
        const online = ctx.tts.hub.online(s.id);
        const reason = voices.length === 0 ? "This computer has never connected, so it can't be chosen yet." : "This computer is offline. A conversion waits for it and starts by itself when it is back.";
        return { source_id: s.id, source_name: s.name, available: online && voices.length > 0, ...(!(online && voices.length > 0) && { reason }), voices };
      }
      const unsupported = s.kind === "builtin" ? ctx.tts.builtin.status().unsupported : null;
      if (unsupported) return { source_id: s.id, source_name: s.name, available: false, reason: redact(ctx, unsupported.render("en")), voices: [] };
      try {
        return { source_id: s.id, source_name: s.name, available: true, voices: (await voicesOf(ctx, s)).slice(0, 200) };
      } catch {
        // 具体原因里有内网地址，不告诉 Agent
        return { source_id: s.id, source_name: s.name, available: false, reason: "The voice source can't be reached right now.", voices: [] };
      }
    }),
  );
  if (!ctx.tts.pickable(ANY_ID)) return list;
  return [...list, { source_id: ANY_ID, source_name: "Any connected computer", available: true, reason: "The first idle computer takes the book and picks a voice for its language.", voices: [] }];
}

export const startConversion = (ctx: AppContext, agent: AgentRow, input: StartInput) => ctx.tts.inTurn(() => start(ctx, agent, input));
export const claimConversion = (ctx: AppContext, agent: AgentRow, input: ClaimInput) => ctx.tts.inTurn(() => claim(ctx, agent, input));
export const releaseConversion = (ctx: AppContext, agent: AgentRow, jobId: string) => ctx.tts.inTurn(() => release(ctx, agent, jobId));

type StartInput = { workId: string; documentId?: string; sourceId?: string; voiceId?: string };
type ClaimInput = { workId?: string; documentId?: string; voiceId: string; voiceName?: string; model?: string };

/** 这部作品能不能由 Agent 新排一本：能就返回要转的电子书 */
function newBook(ctx: AppContext, agent: AgentRow, input: { workId: string; documentId?: string }) {
  const { db, tts } = ctx;
  const w = db.select().from(works).where(and(eq(works.id, input.workId), isNull(works.deletedAt))).get();
  if (!w) throw new ToolError(`Work ${input.workId} not found.`);
  if (hasOwnMedia(db, w.id)) throw new ToolError(`"${w.title}" already has audio or video of its own, so it doesn't need converting.`);
  const doc = pickBook(db, w.id, input.documentId);
  const blocked = tts.blocker(tts.document(doc.id)!);
  if (blocked) throw new ToolError(`${blocked.msg.render("en")}.${blocked.code === "not_book" ? " Use assign_documents with is_book." : ""}`);
  if (tts.activeFor([doc.id]).length > 0) throw new ToolError(`"${w.title}" already has a conversion in the queue. Check it with conversion_status. Only the admin can cancel or redo it.`);
  if (db.select({ id: generatedAudio.assetId }).from(generatedAudio).where(eq(generatedAudio.documentAssetId, doc.id)).limit(1).get()) {
    throw new ToolError(`"${w.title}" has already been converted. Only the admin can redo it with another voice.`);
  }
  const mine = activeCount(db, agent.id);
  if (mine >= MAX_ACTIVE) throw new ToolError(`You already have ${mine} conversions in the queue, and the limit is ${MAX_ACTIVE}. Wait until one finishes (see conversion_status).`);
  if (!tts.ffmpegAvailable()) throw new ToolError("ffmpeg isn't installed on the server, so audio can't be made. Ask the admin to install it.");
  return doc;
}

async function create(ctx: AppContext, agent: AgentRow, documentId: string, source: TtsSource, voice: string, voiceName: string | null) {
  try {
    const job = await ctx.tts.create(documentId, source, voice, voiceName);
    ctx.db.insert(agentConversions).values({ jobId: job.id, tokenId: agent.id, createdAt: Date.now() }).run();
    // 提取文字的时候可能刚好被配对：正在转的不能配着
    syncPairs(ctx.db);
    return job.id;
  } catch (e) {
    throw e instanceof TtsError ? new ToolError(redact(ctx, e.message)) : e;
  }
}

/** 只提醒，不拦：认错了语言也不耽误转 */
const languageNote = (e: { spoken: string | null }) =>
  e.spoken ? {} : { language_note: "This book doesn't look like Chinese or English, the only languages the voices are meant for, so it may be read wrongly. Tell the user before going on." };

async function start(ctx: AppContext, agent: AgentRow, input: StartInput) {
  const { tts } = ctx;
  const doc = newBook(ctx, agent, input);
  const estimate = await tts.estimate(doc.id).catch((e) => {
    throw e instanceof TtsError ? new ToolError(redact(ctx, e.message)) : e;
  });
  const queued = async (source: TtsSource, voice: string, voiceName: string | null) => ({
    ...describe(ctx, [await create(ctx, agent, doc.id, source, voice, voiceName)], agent)[0]!,
    estimated_audio_minutes: estimate ? Math.round(estimate.seconds / 60) : null,
    ...(estimate && languageNote(estimate)),
  });
  if (input.sourceId === ANY_ID) {
    const any = tts.pickable(ANY_ID);
    if (!any) throw new ToolError("No computer has been added yet. Ask the user to add one in the Tingvia admin page, or use another source from list_voices.");
    if (input.voiceId) throw new ToolError('With source_id "any" the computer picks the voice. Leave out voice_id, or choose one computer from list_voices.');
    return queued(any, "", null);
  }

  const all = sources(ctx);
  const source = input.sourceId ? all.find((s) => s.id === input.sourceId) : all[0]!;
  if (!source) throw new ToolError(`Voice source "${input.sourceId}" isn't available to agents. Call list_voices and use a source_id from there.`);
  const unsupported = source.kind === "builtin" && tts.builtin.status().unsupported;
  if (unsupported) throw new ToolError(`${redact(ctx, unsupported.render("en"))}. Call list_voices to see other sources.`);
  let voices: Voice[];
  try {
    voices = await voicesOf(ctx, source);
  } catch {
    throw new ToolError(`Voice source "${source.name}" can't be reached right now. Try again later or pick another source from list_voices.`);
  }
  if (source.kind === "computer" && voices.length === 0) throw new ToolError(`Computer "${source.name}" has never connected, so its voices aren't known. Pick another source from list_voices.`);
  const speaks = (v: Voice) => !v.language || !estimate || v.language.toLowerCase().startsWith(estimate.language);
  const voice = input.voiceId ? voices.find((v) => v.id === input.voiceId) : (voices.find((v) => v.id === source.voice) ?? voices.find(speaks) ?? voices[0]);
  if (!voice) throw new ToolError(input.voiceId ? `Voice "${input.voiceId}" doesn't exist in source "${source.id}". Call list_voices and use a voice id from there.` : `Voice source "${source.name}" has no voices.`);
  return queued(source, voice.id, voice.name);
}

/**
 * Agent 领一本用自己的电脑转。给了作品：新排一本，或者拿它那本没指定谁转的；没给：拿最早排队、没指定谁转的。
 * 一次只能领一本
 */
async function claim(ctx: AppContext, agent: AgentRow, input: ClaimInput) {
  const { db, tts } = ctx;
  const mine = tts.unfinishedOf(agent.id)[0];
  if (mine) throw new ToolError(`You are already converting "${describe(ctx, [mine.id], agent)[0]?.title}" (job_id ${mine.id}). Keep calling /next for it, or give it back with release_conversion.`);
  agentComputer(db, agent);
  updateComputer(db, agent.id, { ...(input.model && { model: input.model }), voices: [{ id: input.voiceId, name: input.voiceName ?? input.voiceId, language: null, gender: null }] });
  const source = computerSource(agentComputer(db, agent));
  const voiceName = input.voiceName ?? null;
  const claimed = async (jobId: string, documentId: string) => {
    const estimate = await tts.estimate(documentId).catch(() => null);
    return { ...describe(ctx, [jobId], agent)[0]!, ...(estimate && languageNote(estimate)) };
  };
  const waiting = tts.unclaimed().find((j) => !input.workId || workOfJob(db, j.id) === input.workId);
  if (waiting) {
    if (activeCount(db, agent.id) >= MAX_ACTIVE && !queuedBy(db, waiting.id, agent.id)) throw new ToolError(`You already have ${MAX_ACTIVE} conversions in the queue, which is the limit. Wait until one finishes.`);
    if (!tts.assign(waiting.id, source, input.voiceId, voiceName)) throw new ToolError("Another computer just took this book. Call claim_conversion again.");
    db.update(agentConversions).set({ adopted: true }).where(eq(agentConversions.jobId, waiting.id)).run();
    return claimed(waiting.id, waiting.documentAssetId);
  }
  if (!input.workId) throw new ToolError("No book is waiting for a computer. Pass work_id to convert a particular ebook.");
  const doc = newBook(ctx, agent, { workId: input.workId, documentId: input.documentId });
  return claimed(await create(ctx, agent, doc.id, source, input.voiceId, voiceName), doc.id);
}

/** 退回自己领的：一章都没转好才行。原来就在队列里的放回去，领书时新建的取消 */
async function release(ctx: AppContext, agent: AgentRow, jobId: string) {
  const { db, tts } = ctx;
  const j = tts.unfinishedOf(agent.id).find((x) => x.id === jobId);
  if (!j) throw new ToolError(`Job ${jobId} isn't a conversion you claimed. Only those can be released.`);
  if (j.doneChapters > 0) throw new ToolError(`${j.doneChapters} chapters are already finished, so it can't be released any more. Finish it, or tell the user, who can choose another computer in the Tingvia admin page.`);
  const row = db.select().from(agentConversions).where(eq(agentConversions.jobId, jobId)).get();
  if (row && !row.adopted) {
    await tts.cancel(jobId);
    return { released: true, job_id: jobId, result: "The conversion was cancelled." };
  }
  await tts.unassign(jobId);
  db.update(agentConversions).set({ adopted: false }).where(eq(agentConversions.jobId, jobId)).run();
  return { released: true, job_id: jobId, result: "The book is back in the queue for any computer." };
}

const queuedBy = (db: DB, jobId: string, tokenId: string) => db.select({ id: agentConversions.jobId }).from(agentConversions).where(and(eq(agentConversions.jobId, jobId), eq(agentConversions.tokenId, tokenId))).get() != null;

const workOfJob = (db: DB, jobId: string): string | undefined =>
  db.select({ id: episodes.workId }).from(ttsJobs).innerJoin(assets, eq(assets.id, ttsJobs.documentAssetId)).innerJoin(episodes, eq(episodes.id, assets.episodeId)).where(eq(ttsJobs.id, jobId)).get()?.id;

/** 这个 Agent 排着、还没转完的，加上它领走的。电脑离线停下的也算：不然电脑关着时能一直往后排 */
export const activeCount = (db: DB, tokenId: string): number =>
  db
    .select({ status: ttsJobs.status, error: ttsJobs.error })
    .from(ttsJobs)
    .leftJoin(agentConversions, eq(ttsJobs.id, agentConversions.jobId))
    .where(and(or(eq(agentConversions.tokenId, tokenId), eq(ttsJobs.sourceId, tokenId)), inArray(ttsJobs.status, [...ACTIVE, "error"])))
    .all()
    .filter((j) => j.status !== "error" || isOffline(j)).length;

/** 进度：给了作品就看它的，没给看所有没完成的和最近完成的 */
export function conversionStatus(ctx: AppContext, agent: AgentRow, workId: string | undefined, limit: number) {
  const rows = ctx.db
    .select({ id: ttsJobs.id })
    .from(ttsJobs)
    .innerJoin(assets, eq(assets.id, ttsJobs.documentAssetId))
    .innerJoin(episodes, eq(episodes.id, assets.episodeId))
    .where(workId ? eq(episodes.workId, workId) : undefined)
    .orderBy(desc(ttsJobs.createdAt))
    .limit(limit)
    .all();
  return describe(ctx, rows.map((r) => r.id), agent);
}

function offlineNote(ctx: AppContext, sourceId: string, agent: AgentRow): string {
  if (sourceId === agent.id) return "Waiting for you: nothing has been sent for a while. It continues as soon as your script calls the worker API again.";
  const kind = ctx.tts.source(sourceId)?.kind;
  if (!kind) return "The computer that was making the audio was removed. The user can choose another one in the Tingvia admin page.";
  if (kind === "openai") return "The voice service could not be reached. The admin can continue it in the Tingvia admin page.";
  return "The computer that makes the audio is offline. The conversion continues by itself when that computer is back.";
}

function describe(ctx: AppContext, jobIds: string[], agent: AgentRow) {
  if (jobIds.length === 0) return [];
  const rows = ctx.db
    .select({ job: ttsJobs, workId: works.id, title: works.title, tokenId: agentConversions.tokenId })
    .from(ttsJobs)
    .innerJoin(assets, eq(assets.id, ttsJobs.documentAssetId))
    .innerJoin(episodes, eq(episodes.id, assets.episodeId))
    .innerJoin(works, eq(works.id, episodes.workId))
    .leftJoin(agentConversions, eq(agentConversions.jobId, ttsJobs.id))
    .where(inArray(ttsJobs.id, jobIds))
    .orderBy(desc(ttsJobs.createdAt))
    .all();
  return rows.map(({ job, workId, title, tokenId }) => ({
    job_id: job.id,
    work_id: workId,
    title,
    status: statusOf(job),
    language: job.language,
    ...(statusOf(job) === "offline" && { note: offlineNote(ctx, job.sourceId, agent) }),
    ...(job.sourceId === ANY_ID && { note: "Waiting for an idle computer to take it." }),
    // 转好后作品还是电子书、文件里也没有音频，不说明的话 Agent 会告诉用户「没有出现有声版」
    ...(job.status === "done" && { note: "The audiobook is part of this same work: the app shows the text and plays it. The work's kind stays ebook, and get_work gives generated_audio_chapters." }),
    progress_percent: job.status === "done" ? 100 : job.totalChars > 0 ? Math.floor((job.doneChars / job.totalChars) * 100) : 0,
    chapters_done: job.doneChapters,
    chapters_total: job.totalChapters,
    ...ctx.tts.labels(job, "en"),
    eta_seconds: remainingSeconds(job),
    queued_by_you: tokenId === agent.id,
    ...(job.error && statusOf(job) === "error" && { error: redact(ctx, renderStored("en", job.error) ?? "") }),
  }));
}
