import type { AssetRole, MediaType, WorkKind } from "./types";

export const KIND_LABEL: Record<WorkKind, string> = { audiobook: "有声书", series: "剧集", course: "课程", ebook: "电子书", mixed: "混合" };
export const ROLE_LABEL: Record<AssetRole, string> = { primary: "主资源", variant: "同内容变体", attachment: "附件" };
export const MEDIA_LABEL: Record<MediaType, string> = { video: "视频", audio: "音频", pdf: "PDF", epub: "EPUB", image: "图片", other: "文件" };

export const fmtSize = (n: number) =>
  n < 1024 ** 2 ? `${Math.max(1, Math.round(n / 1024))} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`;

/** 时长：1:02:03 / 4:05 */
export const fmtDur = (s: number | null | undefined) => {
  if (s == null) return "";
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};

/** 总时长：3 小时 48 分 / 12 分钟 / 不到 1 分钟 */
export const fmtTotal = (s: number) => {
  const m = Math.round(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : m >= 1 ? `${m} 分钟` : "不到 1 分钟";
};

const sameYear = (d: Date) => d.getFullYear() === new Date().getFullYear();

/** 10月22日 20:00（跨年时带年份） */
export const fmtDay = (iso: string, withTime = true) => {
  const d = new Date(iso);
  const date = `${sameYear(d) ? "" : `${d.getFullYear()}年`}${d.getMonth() + 1}月${d.getDate()}日`;
  return withTime ? `${date} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}` : date;
};

export const fmtRange = (s: string | null, e: string | null) =>
  !s && !e ? "一直显示" : !e ? `${fmtDay(s!)} 起` : !s ? `到 ${fmtDay(e)}` : `${fmtDay(s)} – ${fmtDay(e)}`;

/** 刚刚 / 5 分钟前 / 3 小时前 / 昨天 / 3 天前 / 10月2日 */
export const fmtAgo = (iso: string | null) => {
  if (!iso) return "从未";
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 2) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d === 1) return "昨天";
  if (d < 7) return `${d} 天前`;
  return fmtDay(iso, false);
};

/** ISO 时间 ↔ <input type="datetime-local"> 的本地时间 */
export const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
export const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

/** 按顺序调换两项（上移 / 下移） */
export const swap = <T,>(list: T[], i: number, j: number) => {
  const next = [...list];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
};
