import { langTag, t, type Key } from "./i18n";
import type { MediaType, WorkKind } from "./types";

// 这几张表存的是词条键，显示时再 t()，切换语言后跟着变
export const KIND_LABEL: Record<WorkKind, Key> = { audiobook: "有声书", series: "剧集", course: "课程", ebook: "电子书", mixed: "混合" };
export const MEDIA_LABEL: Record<MediaType, Key> = { video: "视频", audio: "音频", pdf: "PDF", epub: "EPUB", markdown: "Markdown", docx: "Word", text: "TXT", subtitle: "字幕", image: "图片", other: "文件" };

/** 时长：1:02:03 / 4:05 */
export const fmtDur = (s: number | null | undefined) => {
  if (s == null || !Number.isFinite(s)) return "";
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};

/** 总时长：3 小时 48 分 / 12 分钟 / 不到 1 分钟 */
export const fmtTotal = (s: number) => {
  const m = Math.round(s / 60);
  return m >= 60 ? t("{h} 小时 {m} 分", { h: Math.floor(m / 60), m: m % 60 }) : m >= 1 ? t("{n} 分钟", { n: m }) : t("不到 1 分钟");
};

export const fmtSize = (n: number) => {
  const num = (v: number, digits: number) => v.toLocaleString(langTag(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return n < 1024 ** 2 ? `${num(Math.max(1, Math.round(n / 1024)), 0)} KB` : n < 1024 ** 3 ? `${num(n / 1024 ** 2, 1)} MB` : `${num(n / 1024 ** 3, 2)} GB`;
};

/** 10月22日 / Oct 22（跨年时带年份） */
export const fmtDay = (iso: string) => {
  const d = new Date(iso);
  return new Intl.DateTimeFormat(langTag(), { year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric", month: "short", day: "numeric" }).format(d);
};

/** 作者 · 演播 */
export const byline = (w: { author: string | null; narrator: string | null }) =>
  [w.author, w.narrator && t("{name} 演播", { name: w.narrator })].filter(Boolean).join(" · ");
