import type { BookLocation } from "../listenRead/location";

/** 一部作品的收听进度，和两条记录谁算数（几个标签页同时开着时）。单独一个文件：不碰浏览器接口，测试能直接引用 */
export type Progress = {
  workId: string;
  episodeId: string;
  assetId: string;
  /** 秒 */
  position: number;
  /** 秒，不知道时为 0 */
  duration: number;
  /** 听到这里的时间（ms） */
  updatedAt: number;
  /** 最后一集听完了 */
  finished?: boolean;
  /** 这一集听完了，停在下一章前面：那一章还没转好 */
  awaiting?: boolean;
  /** 听到书里哪一句（有逐句时间时）：重新生成、换了音频以后，靠它找回位置 */
  sentence?: BookLocation;
};

/** 比现在还晚这么多的时间不可信（系统时间调回来过）：不能让它一直挡着新进度 */
const CLOCK_SLACK_MS = 60_000;

/** next 该不该替换 old：听到的时间不早于它，或者 old 的时间在未来 */
export const supersedes = (next: { updatedAt: number }, old: { updatedAt: number } | undefined, now = Date.now()) =>
  !old || next.updatedAt >= old.updatedAt || old.updatedAt > now + CLOCK_SLACK_MS;
