import { eq } from "drizzle-orm";
import type { DB } from "../db";
import { assets, followJobs, ttsJobs } from "../db/schema";

// 托管时告诉 Windows 小程序「现在在忙」：它据此不让电脑自动睡眠（deploy/windows/src-tauri/src/power.rs）

const MINUTE = 60_000;
/** 音视频传完之后，电脑最少、最多再保持醒着多久 */
export const MIN_HOLD_MS = 10 * MINUTE;
export const MAX_HOLD_MS = 60 * MINUTE;

/**
 * 传完之后再等多久才算没人听：手机可能几分钟就把一整章缓冲完，之后一直到下一章都不来请求，所以按这一章的时长等。
 * 时长（秒）不知道的按最长的算
 */
export const holdMs = (duration: number | null | undefined) =>
  duration ? Math.min(MAX_HOLD_MS, Math.max(MIN_HOLD_MS, duration * 1000)) : MAX_HOLD_MS;

/** 这个请求要的音视频，传完后保持多久。/download 是网页上的「下载」，不是在听；App 离线下载和播放是同一个地址，分不出来 */
export function holdFor(db: DB, url: string): number {
  const [, id, kind] = /\/assets\/([^/]+)\/(stream|download)$/.exec(new URL(url).pathname) ?? [];
  if (kind === "download") return MIN_HOLD_MS;
  return holdMs(db.select({ duration: assets.duration }).from(assets).where(eq(assets.id, id ?? "")).get()?.duration);
}

/** 有人在听，或者有转有声书、对齐的任务在跑 */
export const isBusy = (s: { now: number; holdUntil: number; jobRunning: boolean }) => s.jobRunning || s.now < s.holdUntil;

export const jobRunning = (db: DB): boolean =>
  !!db.select({ id: ttsJobs.id }).from(ttsJobs).where(eq(ttsJobs.status, "running")).limit(1).get() ||
  !!db.select({ id: followJobs.workId }).from(followJobs).where(eq(followJobs.status, "running")).limit(1).get();

/**
 * 因为有人在听，要忙到什么时候。文件交给 Bun 直接发，发完没有通知；播放器又会开着一个请求慢慢收，
 * 所以看还有没有没发完的响应：server.pendingRequests 减去还在处理、没开始发的（比如电脑等活干的长轮询）
 */
export class MediaTraffic {
  private handling = 0;
  /** 正在发的音视频里，传完后要保持最久的那个；0 = 没有在发的 */
  private sending = 0;
  private until = -Infinity;

  constructor(private readonly now: () => number = Date.now) {}

  /** hold：这个响应传完后保持多久，是音视频才会问 */
  async track(req: Request, respond: () => Response | Promise<Response>, hold: () => number): Promise<Response> {
    this.handling++;
    try {
      const res = await respond();
      if (req.method === "GET" && res.body && /^(audio|video)\//.test(res.headers.get("content-type") ?? "")) {
        this.sending = Math.max(this.sending, hold());
        this.extend();
      }
      return res;
    } finally {
      this.handling--;
    }
  }

  /** 每隔几秒看一次 */
  holdUntil(pendingRequests: number): number {
    if (pendingRequests <= this.handling) this.sending = 0;
    if (this.sending) this.extend();
    return this.until;
  }

  private extend() {
    this.until = Math.max(this.until, this.now() + this.sending);
  }
}
