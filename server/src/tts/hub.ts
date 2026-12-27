import { msg } from "../i18n";
import { checkSpeech, decodeUpload, pcmSeconds, wav } from "./audio";
import { TtsError, type SynthRequest, type SynthResult, type SynthWord, type Synthesizer } from "./providers";

// 电脑主动来领句子、交回声音。对任务来说它只是又一种 Synthesizer：
// synthesize() 把一句话放在这里等，机器用 next() 领走、submit() 交回，等到了就返回。
// 都在内存里：服务端重启后任务从断点再走一遍，句子的编号不变，机器手上那句照样能交。

type Item = {
  id: string;
  computerId: string;
  /** null：试听 */
  jobId: string | null;
  text: string;
  language: string;
  voice: string;
  /** 租约到什么时候；0 = 没人领 */
  leasedUntil: number;
  grants: number;
  /** 正在检查交回来的声音 */
  busy: boolean;
  resolve: (r: SynthResult) => void;
  reject: (e: unknown) => void;
};

export type Batch = { job: string; sentences: { id: string; text: string; language: string; voice: string }[] };

/** 一句的编号：任务 + 第几章第几句。重启前后一样，重复交认得出来 */
export const sentenceId = (jobId: string, chapter: number, sentence: number) => `${jobId}_${chapter}_${sentence}`;
export function parseSentenceId(id: string): { jobId: string; chapter: number; sentence: number } | null {
  const m = /^([0-9a-f-]{36})_(\d{1,6})_(\d{1,6})$/.exec(id);
  return m && { jobId: m[1]!, chapter: Number(m[2]), sentence: Number(m[3]) };
}

export class WorkerHub {
  /** 领走多久没交回就给别人（同一台机器）重新领 */
  leaseMs = 5 * 60_000;
  /** 多久没动静算离线 */
  offlineMs = 2 * 60_000;
  /** 同一句领了这么多次都没结果就不再发：多半是一念就崩 */
  maxGrants = 8;
  previewMs = 90_000;

  private readonly items = new Map<string, Item>();
  private readonly seen = new Map<string, number>();
  private readonly polling = new Map<string, Set<(ended: boolean) => void>>();
  private readonly dropped = new Set<string>();
  private started = Date.now();

  /** 服务端刚启动：给大家一段时间连回来 */
  restarted() {
    this.started = Date.now();
  }

  touch(computerId: string) {
    this.seen.set(computerId, Date.now());
  }

  /** 真的联系过（给界面看的） */
  online(computerId: string): boolean {
    return this.polling.has(computerId) || Date.now() - (this.seen.get(computerId) ?? 0) < this.offlineMs;
  }

  /** 该不该接着等它：刚启动时先当它在 */
  expected(computerId: string): boolean {
    return this.online(computerId) || Date.now() - this.started < this.offlineMs;
  }

  /** 断开：正等着它的都不等了，挂着的请求马上返回 */
  drop(computerId: string) {
    this.seen.delete(computerId);
    this.dropped.add(computerId);
    for (const i of [...this.items.values()]) if (i.computerId === computerId) i.reject(new TtsError(msg("这台电脑不在线"), false));
    this.wake(computerId);
  }

  private wake(computerId: string, ended = false) {
    for (const f of [...(this.polling.get(computerId) ?? [])]) f(ended);
  }

  /** 一本转完（或停下）了：挂着的 /next 马上空手返回，对方好知道要不要收工 */
  ended(computerId: string) {
    this.wake(computerId, true);
  }

  /** 给一次任务用的合成来源 */
  synthesizer(computerId: string, jobId: string | null, voices: Synthesizer["voices"]): Synthesizer {
    return {
      voices,
      synthesize: (req, signal) => (jobId ? this.enqueue(computerId, jobId, req.key ?? crypto.randomUUID(), req, signal) : this.preview(computerId, req)),
    };
  }

  private async preview(computerId: string, req: SynthRequest): Promise<SynthResult> {
    if (!this.online(computerId)) throw new TtsError(msg("这台电脑不在线"), false);
    const timeout = AbortSignal.timeout(this.previewMs);
    try {
      return await this.enqueue(computerId, null, `preview_${crypto.randomUUID()}`, req, timeout);
    } catch (e) {
      throw timeout.aborted ? new TtsError(msg("语音服务没有响应（超过 {seconds} 秒）", { seconds: this.previewMs / 1000 }), false) : e;
    }
  }

  private enqueue(computerId: string, jobId: string | null, id: string, req: SynthRequest, signal?: AbortSignal): Promise<SynthResult> {
    return new Promise<SynthResult>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const end = () => {
        if (this.items.get(id) === item) this.items.delete(id);
        signal?.removeEventListener("abort", stop);
      };
      const item: Item = {
        id, computerId, jobId, text: req.text, language: req.language, voice: req.voice, leasedUntil: 0, grants: 0, busy: false,
        resolve: (r) => (end(), resolve(r)),
        reject: (e) => (end(), reject(e)),
      };
      const stop = () => item.reject(signal!.reason);
      signal?.addEventListener("abort", stop, { once: true });
      this.items.set(id, item);
      this.wake(computerId);
    });
  }

  // ───────────── 机器这一边 ─────────────

  /** 重新开始（hello）：以前领的它已经不记得了，马上可以再领 */
  release(computerId: string) {
    for (const i of this.items.values()) if (i.computerId === computerId) i.leasedUntil = 0;
    this.wake(computerId);
  }

  /** 领一批，没有就最多等 waitMs；对方断开了就不领，免得白占租约 */
  async next(computerId: string, max: number, waitMs: number, gone: AbortSignal): Promise<Batch | null> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      if (gone.aborted || this.dropped.has(computerId)) return null;
      this.touch(computerId);
      const batch = this.take(computerId, max);
      const left = deadline - Date.now();
      if (batch || left <= 0) return batch;
      if (await this.wait(computerId, Math.min(left, this.untilExpiry(computerId)), gone)) return null;
    }
  }

  private wait(computerId: string, ms: number, gone: AbortSignal): Promise<boolean> {
    const set = this.polling.get(computerId) ?? new Set();
    this.polling.set(computerId, set);
    return new Promise<boolean>((resolve) => {
      const done = (ended: boolean) => {
        clearTimeout(timer);
        gone.removeEventListener("abort", hung);
        set.delete(done);
        if (set.size === 0 && this.polling.get(computerId) === set) this.polling.delete(computerId);
        resolve(ended);
      };
      const hung = () => done(false);
      const timer = setTimeout(hung, ms);
      gone.addEventListener("abort", hung, { once: true });
      set.add(done);
    });
  }

  private untilExpiry(computerId: string): number {
    const now = Date.now();
    let ms = Infinity;
    for (const i of this.items.values()) if (i.computerId === computerId && !i.busy) ms = Math.min(ms, Math.max(10, i.leasedUntil - now));
    return Math.min(ms, 60_000);
  }

  private take(computerId: string, max: number): Batch | null {
    const now = Date.now();
    const free: Item[] = [];
    for (const i of [...this.items.values()]) {
      if (i.computerId !== computerId || i.busy || i.leasedUntil > now) continue;
      if (i.grants >= this.maxGrants) i.reject(new TtsError(msg("有一句领了 {n} 次都没有交回来：{text}", { n: i.grants, text: i.text.slice(0, 60) }), false));
      else free.push(i);
    }
    // 试听先来；一批只属于一本书
    const first = free.find((i) => i.jobId == null) ?? free[0];
    if (!first) return null;
    const list = free.filter((i) => i.jobId === first.jobId).slice(0, max);
    for (const i of list) {
      i.leasedUntil = now + this.leaseMs;
      i.grants++;
    }
    return { job: first.jobId ?? "preview", sentences: list.map(({ id, text, language, voice }) => ({ id, text, language, voice })) };
  }

  /** 这句是不是正等着这台机器 */
  waiting(computerId: string, id: string): boolean {
    return this.items.get(id)?.computerId === computerId;
  }

  /** 同一句刚交来过一份，正在检查，还不知道收不收 */
  checking(computerId: string, id: string): boolean {
    const item = this.items.get(id);
    return item?.computerId === computerId && item.busy;
  }

  /** 交回一句。返回 null 是收下了，否则是退回的原因（这句会按重试规则再发） */
  async submit(computerId: string, id: string, audio: Uint8Array, words: SynthWord[] | undefined, ffmpeg: string | null): Promise<string | null> {
    const item = this.items.get(id);
    if (item?.computerId !== computerId || item.busy) return null;
    item.busy = true;
    let decoded: Uint8Array | string;
    let problem: string | null;
    try {
      decoded = await decodeUpload(ffmpeg, audio);
      problem = typeof decoded === "string" ? decoded : checkSpeech(decoded, item.text);
    } catch {
      // 检查时出了意外（磁盘满了、文件坏得离奇）：也要放开这一句，不然它永远等不到结果
      decoded = problem = "the server could not read the audio";
    }
    if (problem) {
      item.reject(new TtsError(msg("电脑交回的声音不对：{error}", { error: problem }), true));
      return problem;
    }
    const pcm = decoded as Uint8Array;
    item.resolve({ audio: wav(pcm), duration: pcmSeconds(pcm.length), words: words?.filter((w) => w.offset + w.length <= item.text.length) });
    return null;
  }

  /** 机器说这句合成不了 */
  fail(computerId: string, id: string, reason: string) {
    const item = this.items.get(id);
    if (item?.computerId === computerId && !item.busy) item.reject(new TtsError(msg("电脑合成失败：{error}", { error: reason }), true));
  }
}
