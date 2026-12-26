
import { fmtNum, langTag, t, type Key } from "./i18n";
import type { AssetRole, MediaType, WorkKind } from "./types";

// 这几张表存的是词条键，显示时再 t()，切换语言后跟着变
export const KIND_LABEL: Record<WorkKind, Key> = { audiobook: "有声书", series: "剧集", course: "课程", ebook: "电子书", mixed: "混合" };
export const ROLE_LABEL: Record<AssetRole, Key> = { primary: "主要文件", variant: "同内容变体", attachment: "附件" };
export const MEDIA_LABEL: Record<MediaType, Key> = { video: "视频", audio: "音频", pdf: "PDF", epub: "EPUB", markdown: "Markdown", docx: "Word", text: "TXT", subtitle: "字幕", image: "图片", other: "文件|媒体类型" };

export const fmtSize = (n: number) => {
  const num = (v: number, digits: number) => v.toLocaleString(langTag(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return n < 1024 ** 2 ? `${num(Math.max(1, Math.round(n / 1024)), 0)} KB` : n < 1024 ** 3 ? `${num(n / 1024 ** 2, 1)} MB` : `${num(n / 1024 ** 3, 2)} GB`;
};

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
  if (m >= 60 && m % 60 === 0) return t("{n} 小时", { n: m / 60 });
  return m >= 60 ? t("{h} 小时 {m} 分", { h: Math.floor(m / 60), m: m % 60 }) : m >= 1 ? t("{n} 分钟", { n: m }) : t("不到 1 分钟");
};

/** 估出来的时长：约 5 小时 30 分 / 不到 1 分钟（不写「约不到」） */
export const fmtAbout = (s: number) => (Math.round(s / 60) >= 1 ? t("约 {duration}", { duration: fmtTotal(s) }) : fmtTotal(s));

const sameYear = (d: Date) => d.getFullYear() === new Date().getFullYear();

/** 10月22日 20:00 / Oct 22, 8:00 PM（跨年时带年份） */
export const fmtDay = (iso: string, withTime = true) => {
  const d = new Date(iso);
  return new Intl.DateTimeFormat(langTag(), {
    year: sameYear(d) ? undefined : "numeric",
    month: "short", // 中文是「12月」，英文是「Dec」
    day: "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit", hourCycle: langTag() === "en" ? "h12" : "h23" } : {}),
  }).format(d);
};

export const fmtRange = (s: string | null, e: string | null) =>
  !s && !e ? t("一直显示") : !e ? t("{start} 起", { start: fmtDay(s!) }) : !s ? t("到 {end}", { end: fmtDay(e) }) : `${fmtDay(s)} – ${fmtDay(e)}`;

/** 刚刚 / 5 分钟前 / 3 小时前 / 昨天 / 3 天前 / 10月2日 */
export const fmtAgo = (iso: string | null) => {
  if (!iso) return t("从未");
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 2) return t("刚刚");
  const rel = new Intl.RelativeTimeFormat(langTag(), { numeric: "auto" });
  if (min < 60) return rel.format(-min, "minute");
  const h = Math.floor(min / 60);
  if (h < 24) return rel.format(-h, "hour");
  const d = Math.floor(h / 24);
  if (d < 7) return rel.format(-d, "day");
  return fmtDay(iso, false);
};

export { fmtNum };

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
