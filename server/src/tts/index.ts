import { and, asc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getSetting, setSetting, type DB } from "../db";
import { assets, episodes, ttsJobs, works } from "../db/schema";
import { newId } from "../lib/crypto";
import { writeAll, writeWhole } from "../lib/files";
import { storedToAbsolute } from "../lib/managed-path";
import { msg, Msg, t, type Lang } from "../i18n";
import { hasOwnMedia } from "../library/documents";
import { attachChapters, chapterFile, detachJob, finishJob, GENERATED_RETENTION_MS, hasOtherVersion, purgeGenerated, relocateGenerated, touchDocumentWork, type FinishedChapter } from "./attach";
import { BUILTIN_VOICES } from "./builtin-files";
import { pairedTargets } from "../agents/links";
import { BookContents } from "./contents";
import { BUILTIN_ID, BUILTIN_MODEL, BuiltinTts, raceAbort, canDownloadFfmpeg, downloadedFfmpeg, downloadFfmpeg } from "./builtin";
import { encodeM4a, findFfmpeg, pcmSeconds, silence, toPcm } from "./audio";
import { bookChapters, extractEpub, type EpubText, type PlanChapter } from "./epub";
import { createSynthesizer, TtsError, type SynthRequest, type Synthesizer, type TtsSource, type Voice } from "./providers";
import { Gate } from "../lib/gate";
import { ANY_ID, anySource, computer, computerSource, isConnectedComputer, listComputers, seenComputer, updateComputer, voiceFor, voicesOf, type ComputerRow } from "./computers";
import { parseSentenceId, sentenceId, WorkerHub, type Batch } from "./hub";
import { charCount, estimateSeconds, estimateWords, round } from "./text";

// 「生成有声版」（README「生成有声版」）：任务排队、逐句合成、断点续做，合成好一章就多一集。
//
// 目录：dataDir/generated/<文档资源 id>/<任务 id>/
//   plan.json             开始时提取的文字（章节 → 句子 + 位置），之后都按它来，文档中途改了也不影响这次任务
//   work/<章>/<句>.pcm|json 每句的音频（24 kHz 单声道 PCM）和时长、词时间；json 写完才算这句完成
//   001.m4a、001.json      一章完成后的音频和时间轴（秒数从这章开头算），句子文件随即删除；json 写完才算这章完成
//   全部完成后 work/ 删除

export type JobRow = typeof ttsJobs.$inferSelect;
export type WordTuple = [number, number, number, number];

type Plan = { version: 1; title: string | null; author: string | null; language: "zh" | "en"; chapters: PlanChapter[]; totalChars: number };
type SentenceResult = { duration: number; words: WordTuple[] };
type ChapterResult = { duration: number };

export type TtsManagerOptions = {
  dataDir: string;
  /** TINGVIA_FFMPEG；没设置就在 PATH 里找，再没有就下载一个 */
  ffmpeg?: string | null;
  launcher?: string | null;
  log?: (msg: string) => void;
};

/** 句子之间、段落之间、章节末尾插入的静音（秒） */
const GAPS = { sentence: 0.25, paragraph: 0.6, chapter: 1.5 };
const ACTIVE = ["queued", "running", "paused"] as const;

/** 连不上合成来源的几种写法 */
const OFFLINE = new Set(["连不上语音服务：{error}", "语音服务没有响应（超过 {seconds} 秒）", "在等电脑「{name}」", "电脑「{name}」已经断开，请换一台"]);

/** 停下来是因为连不上合成来源（电脑关机、休眠、断网、断开），不是别的错 */
export function isOffline(j: Pick<JobRow, "status" | "error">): boolean {
  if (j.status !== "error" || !j.error) return false;
  const m = Msg.decode(j.error);
  return typeof m !== "string" && OFFLINE.has(m.key);
}

export class TtsManager {
  /** 测试里换成假的合成来源 */
  synthFactory: (source: TtsSource) => Synthesizer = (s) => (s.kind === "builtin" ? this.builtin : createSynthesizer(s));
  readonly builtin: BuiltinTts;
  /** 电子书的章节目录（作品详情用） */
  readonly contents: BookContents;
  /** 同一章里同时发几句 */
  concurrency = 2;
  /** 一句失败后重试几次、第一次等多久（之后每次乘 3） */
  retries = 3;
  retryDelayMs = 1000;

  /** 等着电脑、Agent 来领的句子 */
  readonly hub = new WorkerHub();
  /** 给电脑的句子同时放出几句：它手上一批、下一批已经备好 */
  remoteConcurrency = 8;
  /** 多久看一眼电脑还在不在、多久试一次断开的语音服务 */
  watchMs = 10_000;
  probeMs = 3 * 60_000;
  /** 任务意外中断（多半是数据库写不进去）后，这个来源歇多久再试 */
  restMs = 30_000;
  /** 交回来的那句任务还没排到（刚接着转）：最多等这么久 */
  arriveMs = 10_000;

  /**
   * 这台服务器上的另一种重活（文字跟着录音走）：和内置语音共用一个位置，谁先排队谁先跑，同一时间只跑一个。
   * next 是现在最早排着、能跑的那个；run 结束时它不能还排着，不然会一直重跑
   */
  localWork: { next(): { id: string; createdAt: number } | null; run(id: string, signal: AbortSignal): Promise<void> } | null = null;

  /** 每个来源一次一本：来源 id → 正在转的 */
  private readonly running = new Map<string, { id: string; abort: AbortController; done: Promise<void> }>();
  /** 刚意外中断过的来源 → 歇到什么时候 */
  private readonly resting = new Map<string, number>();
  private timers: Timer[] = [];
  private turn: Promise<unknown> = Promise.resolve();
  /** 编码一次一个：几台机器各转一本时，NAS 不同时压好几章 */
  private readonly encoding = new Gate(1);
  private ffmpegDownload: Promise<string> | null = null;
  private stopped = false;
  private readonly extracted = new Map<string, { key: string; text: Promise<EpubText> }>();

  constructor(
    private readonly db: DB,
    private readonly opts: TtsManagerOptions,
  ) {
    this.builtin = new BuiltinTts(opts.dataDir, opts.launcher ?? null, opts.log);
    this.contents = new BookContents(db, (stored) => this.absolute(stored), opts.log);
  }

  /** 后台上传的文件在库里存的是相对 media 的路径 */
  private absolute(stored: string) {
    return storedToAbsolute(join(this.opts.dataDir, "media"), stored);
  }

  get root() {
    return join(this.opts.dataDir, "generated");
  }

  /** ffmpeg 的路径；没有返回 null（每次都重新找：管理员可能刚装上） */
  ffmpeg(): string | null {
    const found = findFfmpeg(this.opts.ffmpeg);
    if (found || this.opts.ffmpeg) return found;
    const own = downloadedFfmpeg(this.opts.dataDir);
    return existsSync(own) ? own : null;
  }

  /** 有 ffmpeg，或者开始生成时能自动下载（指定了 TINGVIA_FFMPEG 却找不到的不算：按管理员说的来） */
  ffmpegAvailable(): boolean {
    return this.ffmpeg() != null || (!this.opts.ffmpeg && canDownloadFfmpeg());
  }

  // ───────────── 合成来源（settings.ttsSources） ─────────────

  sources(): TtsSource[] {
    try {
      const v = JSON.parse(getSetting(this.db, "ttsSources") ?? "[]");
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  source(id: string): TtsSource | undefined {
    if (id === BUILTIN_ID) return this.builtinSource();
    const c = computer(this.db, id);
    if (c) return isConnectedComputer(this.db, c) ? computerSource(c) : undefined;
    return this.sources().find((s) => s.id === id);
  }

  /** 内置语音当成一个来源：一直都在，不存进设置 */
  builtinSource(lang: Lang = "en"): TtsSource {
    return { id: BUILTIN_ID, name: t(lang, "这台服务器"), kind: "builtin", baseUrl: "", apiKey: null, model: BUILTIN_MODEL, voice: null, createdAt: 0 };
  }

  saveSources(list: TtsSource[]) {
    setSetting(this.db, "ttsSources", JSON.stringify(list));
  }

  // ───────────── 启动、后台清理 ─────────────

  /** 启动：上次没跑完的任务（服务端重启了）放回队列，从断点继续；每天清理一次文档已删除的有声版 */
  start() {
    relocateGenerated(this.db, this.root);
    this.db.update(ttsJobs).set({ status: "queued", phase: null }).where(eq(ttsJobs.status, "running")).run();
    void this.purge();
    this.stopped = false;
    this.hub.restarted();
    this.timers = [setInterval(() => void this.purge(), 24 * 3600_000), setInterval(() => this.watch(), this.watchMs), setInterval(() => void this.probe(), this.probeMs)];
    for (const t of this.timers) t.unref?.();
    this.kick();
  }

  async stop() {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    const all = [...this.running.values()];
    for (const r of all) r.abort.abort();
    await Promise.all(all.map((r) => r.done));
    this.builtin.stop();
  }

  private async purge() {
    try {
      // 文档早删了、一直没转完的：它不会再转了，中间文件也不留
      const dead = this.db
        .select({ id: ttsJobs.id })
        .from(ttsJobs)
        .innerJoin(assets, eq(assets.id, ttsJobs.documentAssetId))
        .where(and(lt(assets.deletedAt, Date.now() - GENERATED_RETENTION_MS), inArray(ttsJobs.status, [...ACTIVE, "error"])))
        .all();
      for (const j of dead) await this.cancel(j.id);
      const n = await purgeGenerated(this.db, this.root);
      if (n > 0) this.opts.log?.(`[tingvia] 清理了 ${n} 个源文档已删除的有声版`);
    } catch (e) {
      this.opts.log?.(`[tingvia] 清理有声版出错：${(e as Error).message}`);
    }
  }

  // ───────────── 文档、估算、试听 ─────────────

  /** 能生成有声版的文档：还在的 EPUB，作品、集也还在 */
  document(assetId: string) {
    const d = this.db
      .select({ asset: assets, episode: episodes, work: works })
      .from(assets)
      .innerJoin(episodes, eq(episodes.id, assets.episodeId))
      .innerJoin(works, eq(works.id, episodes.workId))
      .where(and(eq(assets.id, assetId), isNull(assets.deletedAt), isNull(episodes.deletedAt), isNull(works.deletedAt)))
      .get();
    return d && { ...d, asset: { ...d.asset, filePath: this.absolute(d.asset.filePath) } };
  }

  /** 这份文档为什么不能转成有声书；可以转返回 null */
  blocker(d: NonNullable<ReturnType<TtsManager["document"]>>): { code: "not_epub" | "has_media" | "not_book"; msg: Msg } | null {
    if (d.asset.mediaType !== "epub") return { code: "not_epub", msg: msg("只能为 EPUB 生成有声版") };
    if (hasOwnMedia(this.db, d.work.id)) return { code: "has_media", msg: msg("这部作品已经有自己的音频或视频，不用转成有声书") };
    if (pairedTargets(this.db).has(d.work.id)) return { code: "has_media", msg: msg("这本电子书已经配给了有声书，不用再转") };
    if (!d.asset.isBook) return { code: "not_book", msg: msg("只有作品的电子书能转成有声书，请先把这份 EPUB 设成电子书") };
    return null;
  }

  /** 来源、声音给人看的名字：内置语音按语言现查，别的用创建任务时记下的 */
  labels(j: { sourceId: string; sourceName: string; voice: string; voiceName: string | null }, lang: Lang): { worker: string; voice: string } {
    if (j.sourceId === ANY_ID) return { worker: t(lang, "任意一台电脑"), voice: t(lang, "自动选择") };
    if (j.sourceId !== BUILTIN_ID) return { worker: j.sourceName, voice: j.voiceName ?? j.voice };
    const v = BUILTIN_VOICES.find((x) => x.id === j.voice);
    return { worker: this.builtinSource(lang).name, voice: v ? v[lang] : j.voice };
  }

  /** 提取文字（按文件路径 + 大小 + 修改时间缓存，估算和创建任务不用解析两遍） */
  async extract(path: string): Promise<EpubText> {
    const st = await stat(path);
    const key = `${st.size}:${st.mtimeMs}`;
    const hit = this.extracted.get(path);
    if (hit?.key === key) return hit.text;
    const text = extractEpub(path);
    this.extracted.set(path, { key, text });
    // 只留最近几本
    if (this.extracted.size > 4) this.extracted.delete(this.extracted.keys().next().value!);
    text.catch(() => this.extracted.delete(path));
    return text;
  }

  async estimate(assetId: string) {
    const d = this.document(assetId);
    if (!d || d.asset.mediaType !== "epub") return null;
    const text = await this.readable(d.asset.filePath);
    const seconds = text.chapters.reduce((s, c) => s + c.sentences.reduce((m, x) => m + estimateSeconds(x.text), 0), 0);
    return { title: text.title, language: text.language, spoken: text.spoken, chapters: text.chapters.length, chars: text.totalChars, seconds: Math.round(seconds) };
  }

  /** 提取并检查有没有可读的文字；读不了 / 没文字时抛 TtsError（给人看的原因） */
  private async readable(path: string): Promise<EpubText> {
    let text: EpubText;
    try {
      text = await this.extract(path);
    } catch (e) {
      if (e instanceof TtsError) throw e;
      throw new TtsError(msg("读不了这个 EPUB：{error}", { error: (e as Error).message }), false);
    }
    if (text.totalChars === 0) throw new TtsError(msg("这个 EPUB 里没有可朗读的文字"), false, "no_text");
    return text;
  }

  /** 试听：合成文档开头几句（一次请求），原样返回合成来源给的音频；不计入任务 */
  async preview(source: TtsSource, voice: string, assetId: string | null): Promise<{ audio: Uint8Array; text: string }> {
    let sample: string;
    let language: "zh" | "en";
    const d = assetId ? this.document(assetId) : null;
    if (d && d.asset.mediaType === "epub") {
      const text = await this.readable(d.asset.filePath);
      language = text.language;
      const all = text.chapters.flatMap((c) => c.sentences.map((s) => s.text));
      sample = "";
      // 开头一两句：中文约 60 字、英文约 180 个字符（都是十几秒）
      const max = language === "zh" ? 60 : 180;
      for (const s of all) {
        if (sample && (sample + s).length > max) break;
        sample += (sample && language === "en" ? " " : "") + s;
      }
    } else {
      language = "en";
      sample = "Hello! This is how the voice sounds in Tingvia.";
    }
    const r = await this.synthesizer(source, null).synthesize({ text: sample, language, voice });
    return { audio: r.audio, text: sample };
  }

  /** 测试连接：列声音，再用一句很短的话合成一次 */
  async test(source: TtsSource, voice?: string | null, lang?: string): Promise<{ voices: Voice[]; voice: string; bytes: number }> {
    const synth = this.synthFactory(source);
    const voices = await synth.voices(undefined, lang);
    const v = voice || source.voice || voices[0]?.id;
    if (!v) throw new TtsError(msg("语音服务没有可用的声音"), false);
    const r = await synth.synthesize({ text: "Tingvia.", language: "en", voice: v });
    return { voices, voice: v, bytes: r.audio.length };
  }

  /** 电脑、Agent 是它们来领；别的是服务器去要 */
  private synthesizer(source: TtsSource, jobId: string | null): Synthesizer {
    if (source.kind !== "computer" && source.kind !== "agent") return this.synthFactory(source);
    return this.hub.synthesizer(source.id, jobId, () => this.voices(source));
  }

  /** 一个来源有哪些声音 */
  async voices(source: TtsSource, signal?: AbortSignal, lang?: string): Promise<Voice[]> {
    if (source.kind === "computer" || source.kind === "agent") {
      const c = computer(this.db, source.id);
      return c ? voicesOf(c, lang) : [];
    }
    return this.synthFactory(source).voices(signal, lang);
  }

  // ───────────── 电脑和 Agent ─────────────

  /** 机器有动静了：在等它的书接着转。暂停的不动 */
  contact(c: ComputerRow) {
    this.hub.touch(c.id);
    seenComputer(this.db, c);
    this.resumeOffline(c.id);
  }

  /** 给它一批句子；手上没书的电脑先拿一本没指定谁转的 */
  async nextBatch(c: ComputerRow, max: number, waitMs: number, gone: AbortSignal): Promise<Batch | null> {
    this.contact(c);
    if (c.kind === "computer") this.adoptAny(c);
    return this.hub.next(c.id, max, waitMs, gone);
  }

  /** 这台机器还有没有没转完的书（暂停的也算） */
  hasWork = (computerId: string) => this.unfinishedOf(computerId).length > 0;

  unfinishedOf(sourceId: string): JobRow[] {
    return this.db
      .select()
      .from(ttsJobs)
      .where(and(eq(ttsJobs.sourceId, sourceId), inArray(ttsJobs.status, [...ACTIVE, "error"])))
      .orderBy(asc(ttsJobs.createdAt))
      .all()
      .filter((j) => j.status !== "error" || isOffline(j));
  }

  private adoptAny(c: ComputerRow) {
    if (c.voices.length === 0 || this.unfinishedOf(c.id).some((j) => j.status !== "paused")) return;
    for (const j of this.unclaimed()) {
      // 书是中文的，多半是中文用户在排：名字也用中文的
      const voice = voiceFor(voicesOf(c, j.language ?? "en"), j.language);
      if (!voice) continue;
      this.assign(j.id, computerSource(c), voice.id, voice.name);
      return;
    }
  }

  /** 没指定谁转、还没人领的，按排队顺序 */
  unclaimed(): JobRow[] {
    return this.db.select().from(ttsJobs).where(and(eq(ttsJobs.sourceId, ANY_ID), eq(ttsJobs.status, "queued"))).orderBy(asc(ttsJobs.createdAt)).all();
  }

  /** 把没人领的书给一台机器；已经被别人领走返回 false */
  assign(jobId: string, source: TtsSource, voice: string, voiceName: string | null): boolean {
    const j = this.get(jobId);
    if (j?.sourceId !== ANY_ID || j.status !== "queued") return false;
    this.update(jobId, { sourceId: source.id, sourceName: source.name, model: source.model, voice, voiceName });
    touchDocumentWork(this.db, j.documentAssetId);
    this.kick();
    return true;
  }

  /** 退回队列：转了一半的句子是它的声音，不能留。用户暂停了的，退回后还是暂停 */
  async unassign(jobId: string) {
    const j = this.get(jobId);
    if (!j) return;
    const status = j.status === "paused" ? "paused" : "queued";
    this.update(jobId, { status: "paused", phase: null });
    await this.interrupt(jobId);
    await rm(join(this.dir(j), "work"), { recursive: true, force: true });
    this.update(jobId, { status, sourceId: ANY_ID, sourceName: "", model: null, voice: "", voiceName: null, error: null, doneChars: 0, audioSeconds: 0, runChars: 0, runMs: 0 });
    this.kick();
  }

  /** 断开一台：它手上的书停在「在等电脑」，由用户决定换谁 */
  async disconnect(c: ComputerRow) {
    this.hub.drop(c.id);
    if (c.revokedAt == null) updateComputer(this.db, c.id, { revokedAt: Date.now() });
    for (const j of this.unfinishedOf(c.id)) await this.halt(j.id, msg("电脑「{name}」已经断开，请换一台", { name: c.name }));
  }

  /** 这句是哪台机器的书里的。不是它的一律当没有，不说明别的任务存不存在 */
  ownsSentence(computerId: string, id: string): boolean {
    if (this.hub.waiting(computerId, id)) return true;
    const s = parseSentenceId(id);
    const j = s && this.get(s.jobId);
    return j?.sourceId === computerId;
  }

  /**
   * 等这句能收：刚离线、服务端刚重启时，任务要先接着跑起来才认得它。
   * 返回 false：已经收过，或者不需要了（取消、暂停）
   */
  async expects(computerId: string, id: string): Promise<boolean> {
    const until = Date.now() + this.arriveMs;
    const s = parseSentenceId(id);
    for (;;) {
      if (this.hub.waiting(computerId, id)) return true;
      const j = s && this.get(s.jobId);
      if (!j || (j.status !== "queued" && j.status !== "running") || Date.now() > until) return false;
      const dir = this.dir(j);
      if (existsSync(chapterFile(dir, s.chapter, "json")) || existsSync(join(dir, "work", String(s.chapter), `${s.sentence}.json`))) return false;
      await Bun.sleep(50);
    }
  }

  /** 连不上而停下的书放回队列 */
  private resumeOffline(sourceId: string) {
    const list = this.unfinishedOf(sourceId).filter((j) => j.status === "error");
    for (const j of list) this.update(j.id, { status: "queued", error: null });
    if (list.length > 0) this.kick();
  }

  /** 正在转的那台两分钟没动静：停在「在等电脑」，等它再来 */
  private watch() {
    try {
      for (const [sourceId, r] of this.running) {
        const c = computer(this.db, sourceId);
        if (c && !this.hub.expected(sourceId)) this.haltSoon(r.id, msg("在等电脑「{name}」", { name: c.name }));
      }
    } catch (e) {
      this.trouble(e);
    }
    // 意外中断、歇够了的，从这里接着转
    this.tryKick();
  }

  private trouble(e: unknown) {
    this.opts.log?.(`[tingvia] 有声版任务出错：${(e as Error).message}`);
  }

  private tryKick() {
    try {
      this.kick();
    } catch (e) {
      this.trouble(e);
    }
  }

  /** 服务器去连的语音服务断了：隔几分钟试一次，连上就接着转 */
  async probe() {
    for (const s of this.sources()) {
      if (s.kind !== "worker" || !this.unfinishedOf(s.id).some((j) => j.status === "error")) continue;
      try {
        await this.synthFactory(s).voices(AbortSignal.timeout(10_000));
      } catch {
        continue;
      }
      this.resumeOffline(s.id);
    }
  }

  /** 不等它停好；写不进库只记日志 */
  private haltSoon(id: string, reason: Msg) {
    this.halt(id, reason).catch((e) => this.trouble(e));
  }

  private async halt(id: string, reason: Msg) {
    const j = this.get(id);
    if (!j || j.status === "done" || j.status === "cancelled" || j.status === "paused") return;
    this.update(id, { status: "error", phase: null, error: reason.encode() });
    await this.interrupt(id);
  }

  // ───────────── 任务 ─────────────

  list(): JobRow[] {
    return this.db.select().from(ttsJobs).orderBy(asc(ttsJobs.createdAt)).all();
  }

  /** 每个来源最近一次测得准的速度：来源 id → 转 1 小时成品要多少秒 */
  speeds(): Map<string, number> {
    const rows = this.db
      .select({ sourceId: ttsJobs.sourceId, runMs: ttsJobs.runMs, runChars: ttsJobs.runChars, doneChars: ttsJobs.doneChars, audioSeconds: ttsJobs.audioSeconds })
      .from(ttsJobs)
      .where(gt(ttsJobs.runChars, 0))
      .orderBy(asc(ttsJobs.updatedAt))
      .all();
    const speeds = new Map<string, number>();
    for (const j of rows) {
      const s = secondsPerAudioHour(j);
      if (s != null) speeds.set(j.sourceId, s);
    }
    return speeds;
  }

  get(id: string): JobRow | undefined {
    return this.db.select().from(ttsJobs).where(eq(ttsJobs.id, id)).get();
  }

  /** 这份文档进行中的任务（排队、进行中、暂停） */
  activeFor(documentAssetIds: string[]): JobRow[] {
    if (documentAssetIds.length === 0) return [];
    return this.db
      .select()
      .from(ttsJobs)
      .where(and(inArray(ttsJobs.documentAssetId, documentAssetIds), inArray(ttsJobs.status, [...ACTIVE, "error"])))
      .all();
  }

  dir(job: Pick<JobRow, "documentAssetId" | "id">) {
    return join(this.root, job.documentAssetId, job.id);
  }

  /** 用户、Agent 能选的来源：Agent 自己的那台只能它自己领，不能派给它 */
  pickable(id: string): TtsSource | undefined {
    if (id === ANY_ID) return listComputers(this.db).length > 0 ? anySource() : undefined;
    const s = this.source(id);
    return s?.kind === "agent" ? undefined : s;
  }

  /** 新建任务前的检查和创建之间有异步的提取文字：后台和 Agent 一个一个来，同时点两下也不会排两次、超过上限 */
  inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.turn.then(work);
    this.turn = run.catch(() => {});
    return run;
  }

  /** 新建任务：先提取文字写下 plan.json（读不了、没文字马上报错），然后排队 */
  async create(assetId: string, source: TtsSource, voice: string, voiceName: string | null = null): Promise<JobRow> {
    const d = this.document(assetId);
    const blocked = d ? this.blocker(d)?.msg : msg("文档已经删除");
    if (!d || blocked) throw new TtsError(blocked!, false);
    const text = await this.readable(d.asset.filePath);
    const now = Date.now();
    const job: JobRow = {
      id: newId(),
      documentAssetId: assetId,
      sourceId: source.id,
      sourceName: source.name,
      model: source.kind === "openai" ? source.model || "tts-1" : source.model,
      voice,
      voiceName,
      language: text.language,
      status: "queued",
      phase: null,
      doneChars: 0,
      totalChars: text.totalChars,
      doneChapters: 0,
      totalChapters: text.chapters.length,
      chapters: bookChapters(text.chapters),
      audioSeconds: 0,
      runChars: 0,
      runMs: 0,
      error: null,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      updatedAt: now,
    };
    const plan: Plan = { version: 1, title: text.title, author: text.author, language: text.language, chapters: text.chapters, totalChars: text.totalChars };
    await mkdir(this.dir(job), { recursive: true });
    await Bun.write(join(this.dir(job), "plan.json"), JSON.stringify(plan));
    // 作品详情里的转换进度变了
    this.db.transaction((tx) => {
      tx.insert(ttsJobs).values(job).run();
      tx.update(works).set({ updatedAt: now }).where(eq(works.id, d.work.id)).run();
    });
    this.kick();
    return this.get(job.id)!;
  }

  /** 暂停：正在合成的那句丢掉，已完成的保留 */
  async pause(id: string): Promise<JobRow | undefined> {
    const job = this.get(id);
    // 在等电脑的也能暂停：它回来了也不接着转
    if (!job || (job.status !== "queued" && job.status !== "running" && !isOffline(job))) return job;
    this.update(id, { status: "paused", phase: null, error: null });
    await this.interrupt(id);
    this.kick();
    return this.get(id);
  }

  /** 继续（暂停的、出错的）：重新排队，从断点接着做 */
  resume(id: string): JobRow | undefined {
    const job = this.get(id);
    if (!job || (job.status !== "paused" && job.status !== "error")) return job;
    this.update(id, { status: "queued", error: null });
    this.kick();
    return this.get(id);
  }

  /** 取消：这次生成的（包括已经能听的章）删掉；以前完成的有声版不受影响 */
  async cancel(id: string): Promise<JobRow | undefined> {
    const job = this.get(id);
    if (!job || job.status === "done" || job.status === "cancelled") return job;
    this.update(id, { status: "cancelled", phase: null, finishedAt: Date.now() });
    await this.interrupt(id);
    detachJob(this.db, id);
    await rm(this.dir(job), { recursive: true, force: true });
    this.kick();
    return this.get(id);
  }

  /** 后台删除一个有声版：还在生成的先取消 */
  async remove(id: string) {
    await this.cancel(id);
    for (const dir of detachJob(this.db, id)) await rm(dir, { recursive: true, force: true });
  }

  /** 等当前任务跑完（测试用） */
  async idle() {
    while (this.running.size > 0) await Promise.all([...this.running.values()].map((r) => r.done));
  }

  /** 停下正在跑的那个，等它收尾；没在跑就什么都不做 */
  async interrupt(id: string) {
    const r = [...this.running.values()].find((x) => x.id === id);
    if (!r) return;
    r.abort.abort();
    await r.done;
  }

  private update(id: string, set: Partial<JobRow>) {
    const doc = set.status && this.get(id);
    if (doc && doc.status !== set.status) touchDocumentWork(this.db, doc.documentAssetId);
    this.db.update(ttsJobs).set({ ...set, updatedAt: Date.now() }).where(eq(ttsJobs.id, id)).run();
  }

  /** 每个空闲的来源取最早排队的那本开始跑；不同来源同时跑 */
  kick() {
    if (this.stopped) return;
    this.kickLocalWork();
    // 写着 running 却没在跑的：意外中断、状态没来得及写回去，和排着的一样接着转
    const waiting = this.db.select().from(ttsJobs).where(inArray(ttsJobs.status, ["queued", "running"])).orderBy(asc(ttsJobs.createdAt)).all();
    for (const next of waiting) {
      const sourceId = next.sourceId;
      if (sourceId === ANY_ID || this.running.has(sourceId) || this.rests(sourceId)) continue;
      const c = computer(this.db, sourceId);
      if (c && !isConnectedComputer(this.db, c)) {
        this.haltSoon(next.id, msg("电脑「{name}」已经断开，请换一台", { name: c.name }));
        continue;
      }
      if (c && !this.hub.expected(sourceId)) {
        this.haltSoon(next.id, msg("在等电脑「{name}」", { name: c.name }));
        continue;
      }
      const abort = new AbortController();
      const done = this.run(next, abort.signal)
        .catch((e) => this.crashed(sourceId, next.id, e))
        .then(() => {
          this.running.delete(sourceId);
          this.tryKick();
          if (c && !this.running.has(sourceId)) this.hub.ended(sourceId);
        });
      this.running.set(sourceId, { id: next.id, abort, done });
    }
  }

  private crashed(sourceId: string, jobId: string, e: unknown) {
    this.resting.set(sourceId, Date.now() + this.restMs);
    this.opts.log?.(`[tingvia] 有声版任务 ${jobId} 异常，过一会儿再试：${(e as Error).message}`);
  }

  private rests(sourceId: string): boolean {
    if ((this.resting.get(sourceId) ?? 0) > Date.now()) return true;
    this.resting.delete(sourceId);
    return false;
  }

  private kickLocalWork() {
    if (!this.localWork || this.running.has(BUILTIN_ID) || this.rests(BUILTIN_ID)) return;
    const next = this.localWork.next();
    if (!next) return;
    const earlier = this.db
      .select({ id: ttsJobs.id })
      .from(ttsJobs)
      .where(and(eq(ttsJobs.status, "queued"), eq(ttsJobs.sourceId, BUILTIN_ID), lt(ttsJobs.createdAt, next.createdAt)))
      .limit(1)
      .get();
    if (earlier) return;
    const abort = new AbortController();
    const done = this.localWork
      .run(next.id, abort.signal)
      .catch((e) => this.crashed(BUILTIN_ID, next.id, e))
      .then(() => {
        this.running.delete(BUILTIN_ID);
        this.tryKick();
      });
    this.running.set(BUILTIN_ID, { id: next.id, abort, done });
  }

  /** 没有 ffmpeg 就下载一个；几本书同时要时只下一份 */
  ffmpegOrDownload(): Promise<string> {
    const found = this.ffmpeg();
    if (found) return Promise.resolve(found);
    this.ffmpegDownload ??= downloadFfmpeg(this.opts.dataDir).finally(() => (this.ffmpegDownload = null));
    return this.ffmpegDownload;
  }

  private async run(job: JobRow, signal: AbortSignal) {
    const dir = this.dir(job);
    const fail = (m: Msg) => {
      if (signal.aborted) return;
      this.update(job.id, { status: "error", phase: null, error: m.encode() });
      this.opts.log?.(`[tingvia] 有声版任务 ${job.id} 出错：${m.render("zh")}`);
    };
    if (!this.ffmpegAvailable()) return fail(msg("服务端没有安装 ffmpeg，无法合并音频。Docker 镜像已自带；其他部署方式请先安装 ffmpeg（或用 TINGVIA_FFMPEG 指定路径）"));
    const source = this.source(job.sourceId);
    if (!source) return fail(msg("语音服务已经删除，请重新生成"));
    const doc = this.document(job.documentAssetId);
    if (!doc) return fail(msg("文档已经删除"));
    let plan: Plan;
    try {
      plan = await Bun.file(join(dir, "plan.json")).json();
    } catch {
      return fail(msg("任务的中间文件丢了，请重新生成"));
    }

    let ffmpeg: string;
    try {
      // 第一次用时先下载（内置语音的模型、没装的 ffmpeg），失败的过一会儿再试由 fetchFile 管
      const missing = !this.ffmpeg() || (source.kind === "builtin" && this.builtin.status().state !== "ready");
      if (missing) this.update(job.id, { status: "running", phase: "preparing", error: null, runChars: 0, runMs: 0 });
      ffmpeg = await raceAbort(this.ffmpegOrDownload(), signal);
      if (source.kind === "builtin") await this.builtin.ensure(signal);
    } catch (e) {
      return fail(e instanceof TtsError ? e.msg : msg("生成失败：{error}", { error: (e as Error).message }));
    }
    if (signal.aborted) return;

    const started = Date.now();
    this.update(job.id, { status: "running", phase: "synthesizing", error: null, startedAt: job.startedAt ?? started, runChars: 0, runMs: 0 });
    try {
      const synth = this.synthesizer(source, job.id);
      const parallel = source.kind === "computer" || source.kind === "agent" ? this.remoteConcurrency : this.concurrency;
      let doneChars = 0;
      let audio = 0;
      let runChars = 0;
      const finished: FinishedChapter[] = [];
      const stem = basename(doc.asset.fileName, extname(doc.asset.fileName));
      const title = plan.title || doc.work.title;
      const description = `AI-generated audio: synthesized speech (text-to-speech), not a human narrator. Source: ${job.sourceName}${job.model ? `, model: ${job.model}` : ""}, voice: ${job.voice}. Generated by Tingvia Server.`;
      const meta = (ci: number): Record<string, string> => ({
        title: plan.chapters[ci]!.title,
        album: title,
        track: `${ci + 1}/${plan.chapters.length}`,
        ...(plan.author || doc.work.author ? { artist: (plan.author || doc.work.author)! } : {}),
        comment: description,
        description,
        ai_generated: "true",
        tts_source: job.sourceName,
        ...(job.model ? { tts_model: job.model } : {}),
        tts_voice: job.voice,
        ...(plan.language ? { language: plan.language } : {}),
      });
      const progress = (chapterIndex: number) =>
        this.update(job.id, { doneChars, audioSeconds: round(audio), doneChapters: chapterIndex, runChars, runMs: Date.now() - started });

      for (const [ci, chapter] of plan.chapters.entries()) {
        if (signal.aborted) return;
        const before = audio;
        const out = await this.chapter(ffmpeg, job, meta(ci), ci, chapter, plan.language, synth, parallel, signal, (chars, seconds, fresh) => {
          doneChars += chars;
          audio += seconds;
          if (fresh) runChars += chars;
          progress(ci);
        });
        if (!out || signal.aborted) return;
        // 算上句子之间插的静音：这样新合成的章和重启后直接读回来的章口径一样
        audio = before + out.duration;
        const filePath = chapterFile(dir, ci, "m4a");
        finished.push({ chapter: ci, title: chapter.title, href: chapter.href, filePath, fileName: `${stem} ${basename(filePath)}`, fileSize: (await stat(filePath)).size, duration: round(out.duration) });
        if (signal.aborted) return;
        // 第一次生成：好一章就能听一章。重新生成：以前的留着，等新的全部完成再一次换掉
        if (!hasOtherVersion(this.db, job) && !attachChapters(this.db, job, dir, finished)) return fail(msg("文档已经删除"));
        progress(ci + 1);
      }

      if (signal.aborted) return;
      const old = finishJob(this.db, job, dir, finished);
      if (!old) return fail(msg("文档已经删除"));
      await rm(join(dir, "work"), { recursive: true, force: true });
      for (const o of old) await rm(o, { recursive: true, force: true });
      this.opts.log?.(`[tingvia] Audiobook generated: ${title} (${Math.round(audio / 60)} min)`);
    } catch (e) {
      if (signal.aborted) return;
      fail(e instanceof TtsError ? e.msg : msg("生成失败：{error}", { error: (e as Error).message }));
    }
  }

  /**
   * 合成一章：已完成的章直接读结果；没完成的逐句合成（已合成的句子跳过），全部完成后拼成一个 m4a 和它的时间轴。
   * 被暂停 / 取消时返回 null。onProgress(这几句的字数, 音频秒数, 是否这次新合成的)
   */
  private async chapter(
    ffmpeg: string,
    job: JobRow,
    meta: Record<string, string>,
    ci: number,
    chapter: PlanChapter,
    language: string,
    synth: Synthesizer,
    parallel: number,
    signal: AbortSignal,
    onProgress: (chars: number, seconds: number, fresh: boolean) => void,
  ): Promise<ChapterResult | null> {
    const dir = this.dir(job);
    const work = join(dir, "work");
    const done = chapterFile(dir, ci, "json");
    const out = chapterFile(dir, ci, "m4a");
    const r = existsSync(out) ? await readJson<ChapterResult>(done) : null;
    if (r) {
      onProgress(chapter.sentences.reduce((n, s) => n + charCount(s.text), 0), r.duration, false);
      return r;
    }
    const sdir = join(work, String(ci));
    await mkdir(sdir, { recursive: true });
    const results: (SentenceResult | null)[] = await Promise.all(
      chapter.sentences.map(async (_, i) => {
        const s = await readJson<SentenceResult>(join(sdir, `${i}.json`));
        // 断电时没写全的、长度和记下的对不上的，重新合成
        const size = s && (await stat(join(sdir, `${i}.pcm`)).then((f) => f.size, () => 0));
        return s && size! > 0 && pcmSeconds(size!) === s.duration ? s : null;
      }),
    );
    const already = results.reduce((s, r, i) => (r ? { chars: s.chars + charCount(chapter.sentences[i]!.text), sec: s.sec + r.duration } : s), { chars: 0, sec: 0 });
    if (already.chars > 0) onProgress(already.chars, already.sec, false);

    // ── 逐句合成（同时发 parallel 句），任何一句最终失败就整章停下 ──
    const pending = results.flatMap((r, i) => (r ? [] : [i]));
    const inner = new AbortController();
    const linked = AbortSignal.any([signal, inner.signal]);
    let failure: unknown = null;
    let next = 0;
    const worker = async () => {
      while (next < pending.length && !linked.aborted) {
        const i = pending[next++]!;
        const text = chapter.sentences[i]!.text;
        try {
          const { r, pcm } = await this.synthWithRetry(ffmpeg, synth, { text, language, voice: job.voice, key: sentenceId(job.id, ci, i) }, linked);
          const duration = pcmSeconds(pcm.length);
          const words = r.words?.length ? scaleWords(r.words, r.duration, duration) : estimateWords(text, language, duration);
          await writeWhole(join(sdir, `${i}.pcm`), pcm);
          const res: SentenceResult = { duration, words };
          await writeWhole(join(sdir, `${i}.json`), JSON.stringify(res));
          results[i] = res;
          onProgress(charCount(text), duration, true);
        } catch (e) {
          if (linked.aborted) return;
          failure = e;
          inner.abort();
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, parallel) }, worker));
    if (failure) throw failure;
    if (signal.aborted) return null;

    // ── 拼成一章：句子之间、段落之间、章末插静音 ──
    const pcmPath = join(work, `c${ci}.pcm`);
    const segments: unknown[] = [];
    let t = 0;
    const parts = async function* () {
      for (const [i, s] of chapter.sentences.entries()) {
        if (i > 0) {
          const gap = silence(s.para !== chapter.sentences[i - 1]!.para ? GAPS.paragraph : GAPS.sentence);
          yield gap;
          t += pcmSeconds(gap.length);
        }
        const r = results[i]!;
        const bytes = await readFile(join(sdir, `${i}.pcm`));
        yield bytes;
        segments.push({ start: round(t), end: round(t + r.duration), text: s.text, locator: { href: s.href ?? chapter.href, text: { before: s.before, highlight: s.text, after: s.after } }, words: r.words.map(([a, b, o, l]) => [round(t + a), round(t + b), o, l]) });
        t += pcmSeconds(bytes.length);
      }
      const end = silence(GAPS.chapter);
      yield end;
      t += pcmSeconds(end.length);
    };
    await writeAll(pcmPath, parts());
    await this.encoding.run(async () => signal.aborted || (await encodeM4a(ffmpeg, pcmPath, meta, `${out}.tmp`, signal)));
    if (signal.aborted) return null;
    await rename(`${out}.tmp`, out);
    const duration = round(t);
    await writeWhole(done, JSON.stringify({ version: 1, documentAssetId: job.documentAssetId, format: "epub", chapter: ci, duration, language, segments }));
    await rm(pcmPath, { force: true });
    await rm(sdir, { recursive: true, force: true });
    return { duration };
  }

  /** 合成一句并解成 PCM。给来的音频是坏的、空的，和没给一样再要一次 */
  private async synthWithRetry(ffmpeg: string, synth: Synthesizer, req: SynthRequest, signal: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await synth.synthesize(req, signal);
        const pcm = await toPcm(ffmpeg, r.audio);
        if (pcm.length === 0) throw new TtsError(msg("语音服务返回了空的音频"), true);
        return { r, pcm };
      } catch (e) {
        if (signal.aborted) throw e;
        const retryable = !(e instanceof TtsError) || e.retryable;
        if (!retryable || attempt >= this.retries) throw e;
        // 暂停、取消时不用等完
        await sleep(this.retryDelayMs * 3 ** attempt, undefined, { signal });
      }
    }
  }
}

/** 读一个 JSON 文件；没有、内容坏了返回 null */
const readJson = <T>(path: string): Promise<T | null> =>
  Bun.file(path)
    .json()
    .catch(() => null);

/** 合成来源给的词时间按实际音频时长缩放（声明的 duration 和解码出来的可能差一点），转成 [开始, 结束, 偏移, 长度] */
function scaleWords(words: { start: number; end: number; offset: number; length: number }[], declared: number | undefined, actual: number): WordTuple[] {
  const k = declared && declared > 0 ? actual / declared : 1;
  return words.map((w) => [round(w.start * k), round(Math.min(actual, w.end * k)), w.offset, w.length]);
}

/** 预计还要多久（秒）：按这次运行的速度算；还没有数据时返回 null */
export function remainingSeconds(job: JobRow): number | null {
  if (job.status !== "running" || job.runChars <= 0 || job.runMs < 3000) return null;
  const rate = job.runChars / job.runMs;
  return Math.round((job.totalChars - job.doneChars) / rate / 1000);
}

/** 测速至少要合成出这么多秒音频：太短的主要是启动、加载模型的时间 */
const MIN_MEASURED_SECONDS = 60;

/**
 * 转出 1 小时成品要多少秒；这次运行做得太少、测不准时返回 null。
 * runMs / runChars 只算最近一次运行，doneChars / audioSeconds 是整个任务累计（暂停、重启过的不一样），
 * 所以先各自换算到「每个字」再相除：每字用时 ÷ 每字的音频时长。
 */
export function secondsPerAudioHour(job: Pick<JobRow, "runMs" | "runChars" | "doneChars" | "audioSeconds">): number | null {
  if (job.runChars <= 0 || job.runMs <= 0 || job.doneChars <= 0 || job.audioSeconds <= 0) return null;
  const audioPerChar = job.audioSeconds / job.doneChars;
  if (job.runChars * audioPerChar < MIN_MEASURED_SECONDS) return null;
  return Math.max(1, Math.round((job.runMs / 1000 / job.runChars / audioPerChar) * 3600));
}

/** 估计整本的音频时长（秒）：已合成部分的语速外推；还没开始时按字数估 */
export function expectedAudioSeconds(job: JobRow): number {
  if (job.doneChars > 0 && job.audioSeconds > 0) return Math.round((job.audioSeconds / job.doneChars) * job.totalChars);
  return Math.round((job.totalChars / (job.language === "zh" ? 250 : 900)) * 60);
}
