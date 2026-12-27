import { and, asc, eq, inArray, isNull, lt } from "drizzle-orm";
import { appendFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { linkedDocuments } from "../agents/links";
import type { DB } from "../db";
import { assets, episodes, followFiles, followJobs, libraryFiles, works, type RecordedSpan } from "../db/schema";
import { msg, renderStored, type Lang as UiLang, type Msg } from "../i18n";
import { sha256 } from "../lib/crypto";
import { writeWhole } from "../lib/files";
import { storedToAbsolute } from "../lib/managed-path";
import { inList } from "../library/rows";
import type { TtsManager } from "../tts";
import type { EpubText, PlanSentence } from "../tts/epub";
import { TtsError } from "../tts/providers";
import { estimateSeconds } from "../tts/text";
import { BookIndex, decodeByteTokens, matchRecording, type Lang, type Match, type Token } from "./match";
import { SPEECH_MODELS } from "./model-files";
import { ListenError, SpeechRecognizer, type Recognizer } from "./recognizer";

// 「文字跟着录音走」：听写自己的录音，和电子书的文字对上，得到逐句时间。
//
// 点过的作品在 follow_jobs 里有一行，之后一直保持最新：录音、电子书、配对变了，sync() 发现后自动重做受影响的文件。
// 和这台服务器自己转有声书排一个队（TtsManager.localWork），同一时间只跑一个。
//
// 目录：dataDir/generated/follow/
//   <资源 id>.heard.jsonl  听到的字，一小段一行，中断后从最后一行的时间接着听；电子书变了只重新对，不用重新听
//   <资源 id>.json         逐句时间（协议的 Timeline）

/** 对的办法变了就加一：已有的结果用存着的听写重新对一遍 */
const MATCH_VERSION = 1;
/** 听到的字里不到两成能对上：多半不是同一本书，整个文件不启用 */
const MIN_COVERAGE = 0.2;
/** 源文件删掉这么久以后，结果才真的删 */
const RETENTION_MS = 30 * 24 * 3600_000;
const JOB_PREFIX = "follow:";

export type FollowReason = "no_ebook" | "not_epub" | "no_audio" | "language" | "encrypted" | "unsupported";
export type FollowStatus = "none" | "queued" | "downloading" | "running" | "paused" | "done" | "error";
export type FollowResult = { version: string; spans: RecordedSpan[]; path: string };

type AssetRow = typeof assets.$inferSelect;
type JobRow = typeof followJobs.$inferSelect;
type FileRow = typeof followFiles.$inferSelect;
/** 要听的一个录音；shares：同一集里内容一样的其他格式（视频和它的音频），共用这份结果 */
type Unit = { episodeId: string; asset: AssetRow; shares: string[]; title: string; fileKey: string };
type Plan = { reason: Exclude<FollowReason, "language" | "encrypted" | "unsupported"> | null; book: AssetRow | null; units: Unit[]; textKey: string };

export class FollowManager {
  recognizer: Recognizer;
  /** 正在做的作品，和开始时的输入：中途变了就停下重来 */
  private current: { workId: string; signature: string } | null = null;
  private timer: Timer | undefined;

  constructor(
    private readonly db: DB,
    private readonly tts: TtsManager,
    private readonly opts: { dataDir: string; launcher?: string | null; log?: (m: string) => void },
  ) {
    this.recognizer = new SpeechRecognizer(opts.dataDir, opts.launcher ?? null, opts.log);
    tts.localWork = {
      next: () => {
        // 问到这里时什么都没在跑：还写着 running 的是出了意外、状态没来得及写回去的，接着做
        const queued = this.db.select().from(followJobs).where(inArray(followJobs.status, ["queued", "running"])).orderBy(asc(followJobs.queuedAt)).all();
        const j = queued.find((x) => !this.plan(x.workId).reason);
        return j ? { id: JOB_PREFIX + j.workId, createdAt: j.queuedAt } : null;
      },
      run: (id, signal) => this.run(id.slice(JOB_PREFIX.length), signal),
    };
  }

  /** 启动：上次没做完的接着做，停机期间变了的重做。在 tts.start() 之前调用 */
  start() {
    this.db.update(followJobs).set({ status: "queued", downloading: false }).where(eq(followJobs.status, "running")).run();
    this.db.update(followFiles).set({ state: "waiting" }).where(eq(followFiles.state, "running")).run();
    this.sync();
    void this.purge();
    this.timer = setInterval(() => void this.purge(), 24 * 3600_000);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
  }

  private file = (assetId: string, ext: "json" | "heard.jsonl") => join(this.tts.root, "follow", `${assetId}.${ext}`);

  // ───────────── 做什么 ─────────────

  /** 现在这部作品要听哪些录音、和哪份电子书对。只查库 */
  private plan(workId: string): Plan {
    const { db } = this;
    const live = db.select({ id: works.id }).from(works).where(and(eq(works.id, workId), isNull(works.deletedAt))).get();
    const rows = live
      ? db
          .select({ asset: assets, episode: episodes, mtimeMs: libraryFiles.mtimeMs })
          .from(assets)
          .innerJoin(episodes, eq(episodes.id, assets.episodeId))
          .leftJoin(libraryFiles, eq(libraryFiles.id, assets.id))
          .where(and(eq(episodes.workId, workId), eq(assets.origin, "library"), isNull(assets.deletedAt), isNull(episodes.deletedAt)))
          .orderBy(asc(episodes.index), asc(episodes.createdAt), asc(assets.sortOrder), asc(assets.createdAt))
          .all()
      : [];
    const linked = linkedDocuments(db, workId);
    const book = (linked ? linked.assets.find((a) => a.id === linked.bookId) : rows.find((r) => r.asset.isBook)?.asset) ?? null;
    const units: Unit[] = [];
    for (const list of Map.groupBy(rows, (r) => r.episode.id).values()) {
      const media = list.filter((r) => (r.asset.mediaType === "audio" || r.asset.mediaType === "video") && r.asset.role !== "attachment");
      media.sort((a, b) => Number(b.asset.role === "primary") - Number(a.asset.role === "primary"));
      const mine: Unit[] = [];
      for (const { asset, episode, mtimeMs } of media) {
        const same = mine.find((u) => asset.timelineGroup != null && u.asset.timelineGroup === asset.timelineGroup && Math.abs((u.asset.duration ?? 0) - (asset.duration ?? 0)) <= 2);
        if (same) same.shares.push(asset.id);
        else mine.push({ episodeId: episode.id, asset, shares: [], title: episode.title, fileKey: `${asset.fileSize}:${mtimeMs ?? 0}` });
      }
      units.push(...mine);
    }
    return {
      reason: units.length === 0 ? "no_audio" : !book ? "no_ebook" : book.mediaType !== "epub" ? "not_epub" : null,
      book,
      units,
      textKey: book ? `${MATCH_VERSION}:${book.id}:${this.tts.contents.key(book)}` : "",
    };
  }

  private job = (workId: string): JobRow | undefined => this.db.select().from(followJobs).where(eq(followJobs.workId, workId)).get();

  private rows(units: Unit[]): Map<string, FileRow> {
    const ids = units.map((u) => u.asset.id);
    return new Map(ids.length === 0 ? [] : this.db.select().from(followFiles).where(inList(followFiles.assetId, ids)).all().map((r) => [r.assetId, r]));
  }

  /** 这一行是现在这个录音文件的 */
  private static heardFor = (r: FileRow | undefined, u: Unit): boolean => r?.audioKey.startsWith(`${u.fileKey}|`) === true;
  /** 做完了，而且录音、电子书都还是那时候的 */
  private static settled = (r: FileRow | undefined, u: Unit, plan: Plan): boolean =>
    FollowManager.heardFor(r, u) && r!.textKey === plan.textKey && r!.state !== "waiting" && r!.state !== "running";

  private static signature = (p: Plan) => JSON.stringify([p.reason, p.textKey, p.units.map((u) => [u.asset.id, u.fileKey])]);

  /**
   * 对照现状：做过的作品里有新的、变了的录音，或者电子书换了，就重新排队；正在做的输入变了就停下重来。
   * 扫描之后、后台和 Agent 每次修改之后调用；没有变化时什么都不写。暂停、出错的等人点继续
   */
  sync() {
    const jobs = this.db.select().from(followJobs).where(inArray(followJobs.status, ["queued", "running", "done"])).all();
    let waiting = false;
    for (const j of jobs) {
      const plan = this.plan(j.workId);
      if (j.status === "running" && this.current?.workId === j.workId) {
        if (this.current.signature === FollowManager.signature(plan)) continue;
        this.update(j.workId, { status: "queued", downloading: false });
        void this.tts.interrupt(JOB_PREFIX + j.workId);
      } else if (j.status === "done" && !plan.reason) {
        const rows = this.rows(plan.units);
        if (plan.units.every((u) => FollowManager.settled(rows.get(u.asset.id), u, plan))) continue;
        this.update(j.workId, { status: "queued", queuedAt: Date.now() });
      }
      waiting = true;
    }
    if (waiting) this.tts.kick();
  }

  private update(workId: string, set: Partial<JobRow>) {
    this.db.update(followJobs).set({ ...set, updatedAt: Date.now() }).where(eq(followJobs.workId, workId)).run();
  }

  /** 结果变了：客户端下次同步会重新拉详情 */
  private touch(workId: string) {
    this.db.update(works).set({ updatedAt: Date.now() }).where(eq(works.id, workId)).run();
  }

  // ───────────── 后台、Agent 用的 ─────────────

  /** 现在能不能做；不能的话为什么 */
  async availability(workId: string): Promise<{ reason: FollowReason; msg: Msg } | null> {
    const plan = this.plan(workId);
    if (plan.reason) return { reason: plan.reason, msg: REASONS[plan.reason] };
    const unsupported = this.recognizer.unsupported();
    if (unsupported) return { reason: "unsupported", msg: unsupported };
    // 目录和语言一起解析；大书没解析完就先当能做，开始时还会再查
    await this.tts.contents.get(plan.book!);
    if (this.tts.contents.encrypted(plan.book!)) return { reason: "encrypted", msg: REASONS.encrypted };
    const language = this.tts.contents.language(plan.book!);
    if (language === null) return { reason: "language", msg: REASONS.language };
    return null;
  }

  async status(workId: string, lang: UiLang) {
    const blocked = await this.availability(workId);
    const plan = this.plan(workId);
    const job = this.job(workId);
    const language = plan.book && !blocked ? this.tts.contents.language(plan.book) : null;
    const rows = this.rows(plan.units);
    const files = blocked
      ? []
      : plan.units.map((u) => {
          const r = rows.get(u.asset.id);
          const settled = FollowManager.settled(r, u, plan);
          const state = settled ? r!.state : r?.state === "running" ? ("running" as const) : ("waiting" as const);
          return {
            episodeId: u.episodeId,
            assetId: u.asset.id,
            title: u.title,
            state,
            matched: settled ? share(r!.matchedSentences, r!.readSentences) : null,
            message: settled ? renderStored(lang, r!.message) : null,
          };
        });
    const length = (u: Unit) => u.asset.duration ?? 0;
    const heard = plan.units.reduce((n, u) => {
      const r = rows.get(u.asset.id);
      return n + (FollowManager.settled(r, u, plan) ? length(u) : FollowManager.heardFor(r, u) ? Math.min(length(u), r!.heardSeconds) : 0);
    }, 0);
    const total = plan.units.reduce((n, u) => n + length(u), 0);
    const done = plan.units.flatMap((u) => {
      const r = rows.get(u.asset.id);
      return FollowManager.settled(r, u, plan) && r!.state === "done" ? [r!] : [];
    });
    const status: FollowStatus = !job || blocked ? "none" : job.status === "running" && job.downloading ? "downloading" : job.status;
    return {
      available: !blocked,
      reason: blocked?.reason ?? null,
      status,
      /** 录音的秒数 */
      done: blocked ? 0 : Math.round(job ? heard : 0),
      total: blocked ? 0 : Math.round(total),
      etaSeconds: status === "running" && job!.runMs > 3000 && job!.runSeconds > 0 ? Math.round(((total - heard) / job!.runSeconds) * (job!.runMs / 1000)) : null,
      matched: share(done.reduce((n, r) => n + r.matchedSentences, 0), done.reduce((n, r) => n + r.readSentences, 0)),
      files,
      model: language ? SPEECH_MODELS[language].name : null,
      /** 整个停下来的原因（status 是 error），或者为什么不能做 */
      message: blocked ? blocked.msg.render(lang) : job?.status === "error" ? renderStored(lang, job.error) : null,
    };
  }

  /** 开始，或者从暂停、出错的地方继续；出过错的文件再试一次。已经在做、已经做好的不变 */
  begin(workId: string) {
    const now = Date.now();
    const plan = this.plan(workId);
    const job = this.job(workId);
    if (job?.status === "queued" || job?.status === "running") return;
    const rows = this.rows(plan.units);
    const failed = [...rows.values()].filter((r) => r.state === "error").map((r) => r.assetId);
    if (failed.length > 0) this.db.update(followFiles).set({ state: "waiting", message: null, updatedAt: now }).where(inList(followFiles.assetId, failed)).run();
    if (job?.status === "done" && failed.length === 0 && plan.units.every((u) => FollowManager.settled(rows.get(u.asset.id), u, plan))) return;
    this.db
      .insert(followJobs)
      .values({ workId, status: "queued", queuedAt: now, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: followJobs.workId, set: { status: "queued", error: null, queuedAt: now, updatedAt: now } })
      .run();
    this.tts.kick();
  }

  async pause(workId: string) {
    const job = this.job(workId);
    if (job?.status !== "queued" && job?.status !== "running") return;
    this.update(workId, { status: "paused", downloading: false });
    await this.tts.interrupt(JOB_PREFIX + workId);
  }

  /** 取消，已经对上的也删掉 */
  async remove(workId: string) {
    if (!this.job(workId)) return;
    this.db.delete(followJobs).where(eq(followJobs.workId, workId)).run();
    await this.tts.interrupt(JOB_PREFIX + workId);
    await this.drop(this.db.select({ id: followFiles.assetId }).from(followFiles).where(eq(followFiles.workId, workId)).all().map((r) => r.id));
    this.touch(workId);
  }

  private async drop(assetIds: string[]) {
    if (assetIds.length === 0) return;
    this.db.delete(followFiles).where(inList(followFiles.assetId, assetIds)).run();
    for (const id of assetIds) for (const ext of ["json", "heard.jsonl"] as const) await rm(this.file(id, ext), { force: true });
  }

  /** 作品、录音删掉 30 天以上的，结果也删掉 */
  private async purge() {
    try {
      const before = Date.now() - RETENTION_MS;
      for (const j of this.db.select({ id: works.id }).from(followJobs).innerJoin(works, eq(works.id, followJobs.workId)).where(lt(works.deletedAt, before)).all()) await this.remove(j.id);
      await this.drop(this.db.select({ id: assets.id }).from(followFiles).innerJoin(assets, eq(assets.id, followFiles.assetId)).where(lt(assets.deletedAt, before)).all().map((r) => r.id));
    } catch (e) {
      this.opts.log?.(`[tingvia] Couldn't clean up old follow-along results: ${(e as Error).message}`);
    }
  }

  // ───────────── 给客户端的结果 ─────────────

  /** 作品里现在有效的结果：资源 id → 逐句时间的版本、每一章在哪几段。录音、电子书、配对变了的不算 */
  results(workId: string) {
    const out = { documentId: null as string | null, byAsset: new Map<string, FollowResult>(), spans: [] as { episodeId: string; spans: RecordedSpan[] }[] };
    if (!this.job(workId)) return out;
    const plan = this.plan(workId);
    if (plan.reason) return out;
    out.documentId = plan.book!.id;
    const rows = this.rows(plan.units);
    for (const u of plan.units) {
      const r = rows.get(u.asset.id);
      if (!r || !FollowManager.settled(r, u, plan) || r.state !== "done" || !r.version) continue;
      const result = { version: r.version, spans: r.spans, path: this.file(u.asset.id, "json") };
      for (const id of [u.asset.id, ...u.shares]) out.byAsset.set(id, result);
      // 一集里有几份不同的录音时，目录只指向第一份（播放器默认放的）
      if (!out.spans.some((x) => x.episodeId === u.episodeId)) out.spans.push({ episodeId: u.episodeId, spans: r.spans });
    }
    return out;
  }

  /** 一个录音的逐句时间文件；没有返回 null */
  timeline(assetId: string): string | null {
    const e = this.db.select({ workId: episodes.workId }).from(assets).innerJoin(episodes, eq(episodes.id, assets.episodeId)).where(eq(assets.id, assetId)).get();
    return (e && this.results(e.workId).byAsset.get(assetId)?.path) ?? null;
  }

  // ───────────── 做 ─────────────

  private async run(workId: string, signal: AbortSignal) {
    const plan = this.plan(workId);
    if (plan.reason) return;
    this.current = { workId, signature: FollowManager.signature(plan) };
    try {
      await this.work(workId, plan, signal);
      if (!signal.aborted) this.update(workId, { status: "done", downloading: false });
    } catch (e) {
      if (signal.aborted) return;
      const m = e instanceof TtsError ? e.msg : msg("出错了，详细原因在服务端日志里");
      this.update(workId, { status: "error", downloading: false, error: m.encode() });
      this.opts.log?.(`[tingvia] Follow along failed for ${workId}: ${e instanceof TtsError ? m.render("en") : (e as Error).message}`);
    } finally {
      this.current = null;
      this.db.update(followFiles).set({ state: "waiting" }).where(and(eq(followFiles.workId, workId), eq(followFiles.state, "running"))).run();
    }
  }

  private async work(workId: string, plan: Plan, signal: AbortSignal) {
    const { db } = this;
    this.update(workId, { status: "running", downloading: false, error: null, runSeconds: 0, runMs: 0 });
    const unsupported = this.recognizer.unsupported();
    if (unsupported) throw new TtsError(unsupported, false);
    let text: EpubText;
    try {
      text = await this.tts.extract(storedToAbsolute(join(this.opts.dataDir, "media"), plan.book!.filePath));
    } catch (e) {
      this.opts.log?.(`[tingvia] Follow along: can't read ${plan.book!.fileName}: ${(e as Error).message}`);
      if (e instanceof TtsError) throw e;
      throw new TtsError(msg("这个 EPUB 打不开，可能已经损坏，或者文件不在了"), false);
    }
    const lang = text.spoken;
    if (!lang) throw new TtsError(REASONS.language, false);
    if (signal.aborted) return;
    this.tts.builtin.release();

    const model = SPEECH_MODELS[lang].name;
    const sentences: Sentence[] = text.chapters.flatMap((c, chapter) => c.sentences.map((s) => ({ ...s, chapter, href: s.href ?? c.href })));
    let index: BookIndex | null = null;
    let ffmpeg: string | null = null;

    for (const u of plan.units) {
      const id = u.asset.id;
      const row = this.rows([u]).get(id);
      if (FollowManager.settled(row, u, plan)) continue;
      const audioKey = `${u.fileKey}|${model}`;
      const set = (v: Partial<FileRow>) => db.update(followFiles).set({ ...v, updatedAt: Date.now() }).where(eq(followFiles.assetId, id)).run();
      const fresh = { workId, audioKey, textKey: null, state: "running" as const, message: null, version: null, spans: [], readSentences: 0, matchedSentences: 0, updatedAt: Date.now() };
      // 换掉旧结果：它已经和现在的文件或书对不上了
      db.insert(followFiles).values({ assetId: id, heardSeconds: 0, ...fresh }).onConflictDoUpdate({ target: followFiles.assetId, set: fresh }).run();

      const heard = await HeardFile.open(this.file(id, "heard.jsonl"), audioKey);
      if (!heard.done) {
        if (!ffmpeg) {
          if (!this.recognizer.ready(lang) || !this.tts.ffmpeg()) this.update(workId, { downloading: true });
          if (!this.tts.ffmpegAvailable()) throw new TtsError(msg("服务端没有安装 ffmpeg，听不了录音。请先安装 ffmpeg（或用 TINGVIA_FFMPEG 指定路径）"), false);
          ffmpeg = await waitUnlessAborted(this.tts.ffmpegOrDownload(), signal);
          await this.recognizer.prepare(lang, signal);
          this.update(workId, { downloading: false });
        }
        try {
          await this.listen(workId, u, heard, lang, ffmpeg, signal, (at) => set({ heardSeconds: at }));
        } catch (e) {
          if (signal.aborted) return;
          // 一个文件坏了不耽误别的
          this.opts.log?.(`[tingvia] Follow along: can't listen to ${u.asset.fileName}: ${(e as Error).message}`);
          set({ state: "error", textKey: plan.textKey, message: (e instanceof ListenError ? e.msg : msg("出错了，详细原因在服务端日志里")).encode() });
          continue;
        }
      }
      if (signal.aborted) return;

      index ??= await BookIndex.build(sentences.map((s) => s.text), lang);
      const result = await matchRecording(index, heard.tokens);
      if (signal.aborted) return;
      const good = result.heard > 0 && result.coverage >= MIN_COVERAGE && result.matches.length > 0;
      const read = countRead(result.matches, sentences);
      let version: string | null = null;
      if (good) {
        const body = JSON.stringify({ version: 1, documentAssetId: plan.book!.id, format: "epub", duration: u.asset.duration ?? heard.at, language: lang, segments: segments(result.matches, sentences) });
        version = sha256(body).slice(0, 12);
        await writeWhole(this.file(id, "json"), body);
      } else await rm(this.file(id, "json"), { force: true });
      if (signal.aborted) return;
      set({
        state: good ? "done" : "mismatch",
        textKey: plan.textKey,
        heardSeconds: heard.at,
        readSentences: read,
        matchedSentences: result.matches.length,
        spans: good ? recordedSpans(result.matches, sentences) : [],
        version,
        message: good ? null : msg(result.heard > 0 ? "这个录音和电子书对不上，没有启用" : "这个录音里没有听到说话").encode(),
      });
      this.touch(workId);
      this.opts.log?.(`[tingvia] Follow along: ${u.asset.fileName}: ${good ? `${result.matches.length} of ${read} sentences matched` : "doesn't match the ebook"}`);
    }
  }

  private async listen(workId: string, u: Unit, heard: HeardFile, lang: Lang, ffmpeg: string, signal: AbortSignal, onProgress: (at: number) => void) {
    const job = this.job(workId)!;
    const began = Date.now();
    const from = heard.at;
    let saved = began;
    const progress = () => {
      onProgress(heard.at);
      this.update(workId, { runSeconds: job.runSeconds + heard.at - from, runMs: job.runMs + Date.now() - began });
    };
    const path = storedToAbsolute(join(this.opts.dataDir, "media"), u.asset.filePath);
    const end = await this.recognizer.listen(
      { path, lang, from, ffmpeg },
      (h) => {
        heard.add(lang === "zh" ? decodeByteTokens(h.tokens) : h.tokens, h.at);
        if (Date.now() - saved < 2000) return;
        saved = Date.now();
        progress();
      },
      signal,
    );
    heard.finish(end);
    progress();
  }
}

const REASONS = {
  no_ebook: msg("这部作品还没有电子书"),
  not_epub: msg("电子书不是 EPUB，文字没法跟着录音走"),
  no_audio: msg("这部作品没有自己的录音"),
  language: msg("现在只支持中文和英文的书"),
  encrypted: msg("这本电子书有加密，打不开"),
} satisfies Record<Exclude<FollowReason, "unsupported">, Msg>;

const share = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 1000) / 1000 : null);

function waitUnlessAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([p, new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
}

/** 听写记录：第一行是录音和模型的版本，之后一小段一行，听完了最后一行带 done */
class HeardFile {
  tokens: Token[] = [];
  at = 0;
  done = false;

  private constructor(private readonly path: string) {}

  static async open(path: string, key: string): Promise<HeardFile> {
    const f = new HeardFile(path);
    const lines = await Bun.file(path).text().then((t) => t.split("\n"), () => []);
    const kept = [JSON.stringify({ key })];
    if (lines[0] === kept[0]) {
      for (const line of lines.slice(1)) {
        let v: { tokens: Token[]; at: number; done?: boolean };
        try {
          v = JSON.parse(line);
        } catch {
          break; // 断电时没写完的最后一行
        }
        for (const t of v.tokens) f.tokens.push(t);
        f.at = v.at;
        f.done = v.done === true;
        kept.push(line);
      }
    }
    await mkdir(join(path, ".."), { recursive: true });
    // 先写完再换上去：写到一半断电，听了几小时的记录不能没了
    await writeWhole(path, kept.join("\n") + "\n");
    return f;
  }

  add(tokens: Token[], at: number) {
    for (const t of tokens) this.tokens.push(t);
    this.at = at;
    appendFileSync(this.path, JSON.stringify({ tokens, at }) + "\n");
  }

  finish(at: number) {
    this.at = at;
    this.done = true;
    appendFileSync(this.path, JSON.stringify({ tokens: [], at, done: true }) + "\n");
  }
}

type Sentence = PlanSentence & { chapter: number; href: string };

const segments = (matches: Match[], sentences: Sentence[]) =>
  matches.map((m) => {
    const s = sentences[m.sentence]!;
    return { start: m.start, end: m.end, text: s.text, locator: { href: s.href, text: { before: s.before, highlight: s.text, after: s.after } }, words: [] };
  });

/**
 * 一共念到了几句：对上的，加上夹在中间没对上的。
 * 中间隔的时间不够念那几句的，是录音跳过去了，不算没对上
 */
export function countRead(matches: Match[], sentences: { text: string }[]): number {
  let read = matches.length;
  for (let i = 1; i < matches.length; i++) {
    const a = matches[i - 1]!;
    const b = matches[i]!;
    if (b.sentence <= a.sentence + 1) continue;
    const between = sentences.slice(a.sentence + 1, b.sentence);
    if (b.start - a.end >= 0.4 * between.reduce((n, s) => n + estimateSeconds(s.text), 0)) read += between.length;
  }
  return read;
}

/** 每一章在录音里的哪几段，按录音的先后。夹在别的章中间、零星的一句（两章都有的话）不算 */
export function recordedSpans(matches: Match[], sentences: { chapter: number }[]): RecordedSpan[] {
  type Run = RecordedSpan & { count: number };
  const join = (runs: Run[]) =>
    runs.reduce<Run[]>((out, r) => {
      const last = out.at(-1);
      if (last?.chapter === r.chapter) {
        last.end = r.end;
        last.count += r.count;
      } else out.push({ ...r });
      return out;
    }, []);
  const runs = join(matches.map((m) => ({ chapter: sentences[m.sentence]!.chapter, start: m.start, end: m.end, count: 1 })));
  const small = (r: Run) => r.count === 1 && r.end - r.start < 5;
  // 先拿掉夹在同一章里的，两边接起来，再看剩下的
  const merged = join(runs.filter((r, i) => !(small(r) && i > 0 && runs[i - 1]!.chapter === runs[i + 1]?.chapter)));
  const solid = merged.filter((r) => !small(r));
  return join(solid.length > 0 ? solid : merged).map(({ chapter, start, end }) => ({ chapter, start, end }));
}
