import type { Chapter } from "../db/schema";
import type { MediaType } from "../media/probe";

/**
 * 导入规则：客户端 LocalImportRules（ios/TingviaKit/Local/LocalImportRules.swift）的 TS 移植。
 * 都是纯函数；两边共用 spec/import-rules 里的常量和用例，改规则先改用例。
 *
 * - 文件夹 = 一部作品，单个文件 = 一部单集作品
 * - 文件按自然排序成集（2 在 10 前面，「第二章」在「第十章」前面）
 * - 去掉扩展名后同名的音频和视频合并为同一集，共用时间轴（视频为主资源，音频为变体）
 * - 同名 PDF / EPUB / Markdown / Word（docx）是该集附件；没有同名音视频的文档单独成集
 * - txt：同名是附件；作品里没有任何音视频时单独成集；否则（多半是「说明.txt」）忽略
 * - 字幕：只当同名音视频的附件，文件名可以带语言后缀（01.zh.srt）；配不上的忽略
 * - 文件夹根目录的 cover / folder 图片是封面
 * - 隐藏文件、NAS 系统目录、不认识的格式忽略
 * - 文档属于整部作品还是某一集、哪一份是电子书：classifyDocuments
 * - 子文件夹都带卷号和书名（1. 三体、第二部 黑暗森林）的文件夹是系列，每个子文件夹一部作品
 *
 * id 不在这里：服务端扫描用映射表保持 id 稳定，认领规则见 claim.ts。
 */

export const AUDIO_EXTENSIONS = new Set(["mp3", "m4a", "m4b", "aac", "wav", "aif", "aiff", "aifc", "caf", "flac"]);
export const VIDEO_EXTENSIONS = new Set(["mp4", "m4v", "mov"]);
export const DOCUMENT_EXTENSIONS = new Set(["pdf", "epub", "md", "markdown", "docx"]);
export const TEXT_EXTENSIONS = new Set(["txt"]);
export const SUBTITLE_EXTENSIONS = new Set(["srt", "vtt", "lrc"]);
/** 字幕文件名里认得的语言后缀（小写，下划线当连字符）：01.zh.srt、01.zh-Hans.srt。只认这些，「第1.5章」不会被截断 */
export const SUBTITLE_LANGUAGES = new Set([
  "zh", "zh-hans", "zh-hant", "zh-cn", "zh-tw", "zh-hk", "zh-sg", "zh-yue", "yue", "zho", "chi", "chs", "cht",
  "sc", "tc", "en", "en-us", "en-gb", "eng", "ja", "ja-jp", "jp", "jpn", "ko", "ko-kr", "kr", "kor", "fr", "fr-fr",
  "fr-ca", "fra", "fre", "de", "de-de", "deu", "ger", "es", "es-es", "es-mx", "es-419", "spa", "pt", "pt-br",
  "pt-pt", "por", "it", "ita", "ru", "rus", "uk", "ukr", "nl", "nld", "dut", "pl", "pol", "tr", "tur", "ar", "ara",
  "he", "heb", "hi", "hin", "th", "tha", "vi", "vie", "id", "ind", "ms", "msa", "may", "sv", "swe", "da", "dan",
  "no", "nb", "nor", "fi", "fin", "cs", "ces", "cze", "hu", "hun", "ro", "ron", "rum", "el", "ell", "gre",
]);
export const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png"];
export const COVER_NAMES = ["cover", "folder"];
/** 与上传时的自动推断一致：同一集的音视频都在 "main" 时间轴上 */
export const TIMELINE_GROUP = "main";
/** 任意层级都跳过的目录名（小写比较）：压缩包残留、NAS / Windows 的系统目录 */
export const IGNORED_NAMES = new Set([
  "__macosx", "@eadir", "#recycle", "#snapshot", "@recycle", "$recycle.bin", "system volume information", "lost+found",
]);

export type RuleFile = { path: string; size: number };

export type MediaMetadata = {
  duration?: number | null;
  title?: string | null;
  author?: string | null;
  album?: string | null;
  chapters?: Chapter[];
  artwork?: Uint8Array | null;
};

export type DocumentScope = "episode" | "work";
export type EpisodeRole = "item" | "documents";

export type PlanAsset = {
  path: string;
  size: number;
  role: "primary" | "variant" | "attachment";
  mediaType: MediaType;
  timelineGroup: string | null;
  duration: number | null;
  chapters: Chapter[] | null;
  /** 属于这一集，还是属于整部作品（归属规则，见 classifyDocuments） */
  scope: DocumentScope;
  /** 这部作品的电子书：至多一个，一定是 scope = work */
  isBook: boolean;
};

export type PlanEpisode = {
  /** 合并键：去掉扩展名的相对路径（小写） */
  key: string;
  title: string;
  duration: number | null;
  assets: PlanAsset[];
  /** documents：只装着属于整部作品的文档，不算一集 */
  role: EpisodeRole;
};

export type ImportPlan = {
  title: string;
  author: string | null;
  kind: "audiobook" | "series" | "course" | "ebook";
  /** 文件夹里的封面图（相对路径） */
  coverPath: string | null;
  /** 没有封面图时，取第一个带内嵌封面的音视频 */
  embeddedCover: Uint8Array | null;
  episodes: PlanEpisode[];
};

export const isPlayable = (t: MediaType) => t === "audio" || t === "video";

function extension(path: string): string {
  const last = path.slice(path.lastIndexOf("/") + 1);
  const dot = last.lastIndexOf(".");
  return dot > 0 ? last.slice(dot + 1) : "";
}

export function mediaType(path: string): MediaType | null {
  const ext = extension(path).toLowerCase();
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (ext === "pdf") return "pdf";
  if (ext === "epub") return "epub";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "docx") return "docx";
  if (TEXT_EXTENSIONS.has(ext)) return "text";
  if (SUBTITLE_EXTENSIONS.has(ext)) return "subtitle";
  if (IMAGE_EXTENSIONS.includes(ext)) return "image";
  return null;
}

/**
 * txt 和字幕只是陪着音视频的：不决定作品类型、不影响系列判断，认领作品和集的 id 时也不能压过音视频。
 * （整部作品只有 txt 时例外：那就是一部电子书）
 */
export const isCompanion = (t: MediaType | null) => t === "text" || t === "subtitle";

/** 1.2 协议就有的音视频和文档。后加的格式（docx、txt、字幕）以前不认识，不能让老媒体库里的系列拆分变样 */
export const isCore = (t: MediaType | null) => t != null && t !== "image" && t !== "docx" && !isCompanion(t);

/** 是否跳过：隐藏文件（含威联通的 .@__thumb）、IGNORED_NAMES 里的目录 */
export function isIgnored(path: string): boolean {
  return path.split("/").some((c) => c.startsWith(".") || IGNORED_NAMES.has(c.toLowerCase()));
}

/** 只去掉认识的扩展名，避免「第1.5章」被截断 */
export function deletingExtension(path: string): string {
  const ext = extension(path);
  return ext && mediaType(path) != null ? path.slice(0, -(ext.length + 1)) : path;
}

const trimmedNonEmpty = (s: string | null | undefined) => {
  const t = s?.trim();
  return t ? t : null;
};

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// ───────────── 自然排序 ─────────────

// 和 Swift 的 localizedStandardCompare 对齐：数字按数值、不区分大小写，只差大小写 / 重音时再按它们排（小写在前）
const collator = new Intl.Collator("zh-Hans", { numeric: true, sensitivity: "variant" });

/** 数值相同、位数不同时（2 和 002），位数少的在前 */
function compareDigitRuns(a: string, b: string): number {
  const ra = a.match(/\d+/g) ?? [];
  const rb = b.match(/\d+/g) ?? [];
  for (let i = 0; i < Math.min(ra.length, rb.length); i++) {
    if (ra[i]!.length !== rb[i]!.length) return ra[i]!.length - rb[i]!.length;
  }
  return 0;
}

function compareComponent(a: string, b: string): number {
  return collator.compare(a, b) || compareDigitRuns(a, b);
}

/** 自然排序：逐级比较路径；数字按数值，「第十二章」按 12。可直接给 Array.sort 用 */
export function naturalCompare(a: string, b: string): number {
  const ca = a.split("/").map(sortKey);
  const cb = b.split("/").map(sortKey);
  for (let i = 0; i < Math.min(ca.length, cb.length); i++) {
    const r = compareComponent(ca[i]!, cb[i]!);
    if (r !== 0) return r;
  }
  if (ca.length !== cb.length) return ca.length - cb.length;
  return byCodeUnit(a, b);
}

const CHINESE_DIGITS: Record<string, number> = {
  零: 0, "〇": 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const CHINESE_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** 把「第」后面的中文数字换成阿拉伯数字，只用于排序 */
export function sortKey(s: string): string {
  return s.replace(/第([零〇一二两三四五六七八九十百千]+)/g, (m, run: string) => {
    const n = chineseNumber(run);
    return n == null ? m : `第${n}`;
  });
}

/** 「十二」→ 12，「一百零五」→ 105，「二〇三」→ 203 */
export function chineseNumber(s: string): number | null {
  if (!s) return null;
  const chars = [...s];
  // 没有单位时逐位读：二〇三
  if (!chars.some((c) => c in CHINESE_UNITS)) {
    return chars.reduce((n, c) => n * 10 + (CHINESE_DIGITS[c] ?? 0), 0);
  }
  let total = 0;
  let digit = 0;
  for (const c of chars) {
    if (c in CHINESE_DIGITS) digit = CHINESE_DIGITS[c]!;
    else if (c in CHINESE_UNITS) {
      total += (digit === 0 ? 1 : digit) * CHINESE_UNITS[c]!;
      digit = 0;
    }
  }
  return total + digit;
}

// ───────────── 系列 / 卷号 ─────────────

const CN_NUM = "[零〇一二两三四五六七八九十百千]+";
const SEP = "[\\s:：·\\-_.、]*";
const VOLUME_PATTERNS = [
  // 01 - 书名、2. 书名、03_书名、4、书名、5 书名：1～3 位数字 + 分隔符
  /^(\d{1,3}(?:\.\d{1,2})?)(?:\s*[-._、:：]\s*|\s+)(.*)$/,
  // 第二部 书名、第1册 书名、第十二季·书名。「卷」不算：多指一本书内部的分卷
  new RegExp(`^第(\\d+|${CN_NUM})[部册季辑]${SEP}(.*)$`),
  // Book 1 - 书名、Vol.2 书名、Volume 3: 书名
  new RegExp(`^(?:volume|vol\\.?|book)\\s*(\\d+)${SEP}(.*)$`, "i"),
];

/** 文件夹名 → 卷号和书名。只有序号没有书名（01、第一部、CD1）的不算卷，返回 null */
export function parseVolume(name: string): { index: number; title: string } | null {
  const s = name.trim();
  for (const re of VOLUME_PATTERNS) {
    const m = s.match(re);
    if (!m) continue;
    const title = m[2]!.trim();
    const index = /^\d+(\.\d+)?$/.test(m[1]!) ? Number(m[1]) : chineseNumber(m[1]!);
    return title && index != null ? { index, title } : null;
  }
  return null;
}

/**
 * 作品文件夹是不是系列：音视频和文档全在第一层子文件夹里（根目录只允许图片、不认识的文件），
 * 至少两个子文件夹里有音视频或文档，而且这些子文件夹名都能解析出卷号和书名。
 * docx、txt 不参与判断（老媒体库里多了它们，系列不能拆散），除非整个文件夹没有别的：依次只看 docx、只看 txt。
 * 判定是系列之后，只有 docx 的子文件夹带卷号的也算一卷。
 * @param files 相对作品文件夹的路径
 * @returns 按卷号（相同时按文件夹名自然排序）排好的卷；不是系列时返回 null
 */
export function splitSeries(files: RuleFile[]): { folder: string; index: number; title: string }[] | null {
  const known = files.filter((f) => !isIgnored(f.path)).map((f) => ({ path: f.path, type: mediaType(f.path) }));
  const docx = known.filter((f) => f.type === "docx");
  const judged = [known.filter((f) => isCore(f.type)), docx, known.filter((f) => f.type === "text")].find((l) => l.length > 0) ?? [];
  const folders = new Set<string>();
  for (const { path } of judged) {
    const slash = path.indexOf("/");
    if (slash < 0) return null;
    folders.add(path.slice(0, slash));
  }
  if (folders.size < 2) return null;
  const volumes: { folder: string; index: number; title: string }[] = [];
  for (const folder of folders) {
    const v = parseVolume(folder);
    if (!v) return null;
    volumes.push({ folder, ...v });
  }
  for (const { path } of docx) {
    const folder = path.slice(0, Math.max(0, path.indexOf("/")));
    const v = folders.has(folder) ? null : parseVolume(folder);
    if (!v) continue;
    folders.add(folder);
    volumes.push({ folder, ...v });
  }
  return volumes.sort((a, b) => a.index - b.index || naturalCompare(a.folder, b.folder));
}

// ───────────── 生成导入计划 ─────────────

export const groupKey = (path: string) => deletingExtension(path).toLowerCase();

/**
 * txt / 字幕对应哪个音视频：返回它的合并键，配不上返回 null。
 * 字幕先按整个文件名找，再去掉语言后缀找（01.zh-Hans.srt → 01）
 * @param playable 音视频的合并键
 */
export function companionKey(path: string, playable: { has(key: string): boolean }): string | null {
  const key = groupKey(path);
  if (playable.has(key)) return key;
  if (mediaType(path) !== "subtitle") return null;
  const dot = key.lastIndexOf(".");
  if (dot <= key.lastIndexOf("/") + 1 || !SUBTITLE_LANGUAGES.has(key.slice(dot + 1).replaceAll("_", "-"))) return null;
  const base = key.slice(0, dot);
  return playable.has(base) ? base : null;
}

/** 一集里文档的先后：后加的格式排在后面，老作品的主资源和顺序不变 */
const docRank = (t: MediaType) => (t === "docx" ? 1 : t === "text" ? 2 : t === "subtitle" ? 3 : 0);

/**
 * @param name 文件夹名，或单个文件的文件名
 * @param files 文件清单（相对路径）
 * @param isFolder 是文件夹还是单个文件
 * @returns 没有可用文件时返回 null
 */
export function plan(name: string, files: RuleFile[], isFolder: boolean): ImportPlan | null {
  const usable = files.filter((f) => !isIgnored(f.path) && mediaType(f.path) != null);

  // 封面：根目录的 cover / folder 图片，cover 优先、jpg 优先
  let coverPath: string | null = null;
  if (isFolder) {
    outer: for (const stem of COVER_NAMES) {
      for (const ext of IMAGE_EXTENSIONS) {
        const hit = usable.find((f) => !f.path.includes("/") && f.path.toLowerCase() === `${stem}.${ext}`);
        if (hit) {
          coverPath = hit.path;
          break outer;
        }
      }
    }
  }

  // 按去掉扩展名的路径分组
  const playableKeys = new Set(usable.filter((f) => isPlayable(mediaType(f.path)!)).map((f) => groupKey(f.path)));
  const groups = new Map<string, RuleFile[]>();
  for (const f of usable) {
    const type = mediaType(f.path)!;
    if (type === "image") continue;
    // txt、字幕跟着同名的音视频；配不上的忽略，除非整部作品没有音视频（txt 就是正文）
    const alone = type === "text" && playableKeys.size === 0;
    const key = isCompanion(type) && !alone ? companionKey(f.path, playableKeys) : groupKey(f.path);
    if (key == null) continue;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const keys = [...groups.keys()].sort(naturalCompare);
  if (keys.length === 0) return null;

  // 不同子目录下文件名相同（CD1/01、CD2/01）时，标题带上目录
  const stems = keys.map((k) => {
    // 集名不取自附带的 txt、字幕（01.en.srt 排在 01.mp4 前面）
    const group = [...groups.get(k)!].sort((a, b) => byCodeUnit(a.path, b.path));
    return deletingExtension((group.find((f) => !isCompanion(mediaType(f.path))) ?? group[0]!).path);
  });
  const shortTitles = stems.map((s) => s.slice(s.lastIndexOf("/") + 1));
  const counts = new Map<string, number>();
  for (const t of shortTitles) counts.set(t, (counts.get(t) ?? 0) + 1);

  const asset = (f: RuleFile, role: PlanAsset["role"], timelineGroup: string | null): PlanAsset => ({
    path: f.path,
    size: f.size,
    role,
    mediaType: mediaType(f.path)!,
    timelineGroup,
    duration: null,
    chapters: null,
    scope: "episode",
    isBook: false,
  });

  const episodes: PlanEpisode[] = keys.map((key, i) => {
    const group = groups.get(key)!;
    // 视频为主资源（前台默认看视频），音频为变体（CarPlay / 锁屏优先）
    const rank = (f: RuleFile) => (mediaType(f.path) === "video" ? 0 : 1);
    const playable = group
      .filter((f) => isPlayable(mediaType(f.path)!))
      .sort((a, b) => rank(a) - rank(b) || byCodeUnit(a.path, b.path));
    const docs = group
      .filter((f) => !isPlayable(mediaType(f.path)!))
      .sort((a, b) => docRank(mediaType(a.path)!) - docRank(mediaType(b.path)!) || byCodeUnit(a.path, b.path));
    const assets = [
      ...playable.map((f, j) => asset(f, j === 0 ? "primary" : "variant", TIMELINE_GROUP)),
      // 只有文档的集：第一个文档是主资源
      ...docs.map((f, j) => asset(f, playable.length === 0 && j === 0 ? "primary" : "attachment", null)),
    ];
    const title = counts.get(shortTitles[i]!)! > 1 ? stems[i]!.replaceAll("/", " / ") : shortTitles[i]!;
    return { key, title, duration: null, assets, role: "item" };
  });

  const all = episodes.flatMap((e) => e.assets);
  const hasVideo = all.some((a) => a.mediaType === "video");
  const hasAudio = all.some((a) => a.mediaType === "audio");
  // 字幕、txt 不算讲义：剧集配了字幕还是剧集
  const hasDocs = all.some((a) => !isPlayable(a.mediaType) && !isCompanion(a.mediaType));
  const kind = hasVideo ? (hasDocs ? "course" : "series") : hasAudio ? "audiobook" : "ebook";

  const title = isFolder ? name : deletingExtension(name);
  const placed = classifyDocuments(title || name, episodes.map((e) => e.assets.map((a) => ({ name: a.path, mediaType: a.mediaType }))));
  episodes.forEach((e, i) => {
    e.assets.forEach((a, j) => Object.assign(a, placed[i]![j]!));
    e.role = episodeRole(e.assets);
  });
  return { title: title || name, author: null, kind, coverPath, embeddedCover: null, episodes };
}

// ───────────── 文档的归属 ─────────────

/** 没有 EPUB 时哪些格式能当电子书，按这个先后 */
export const BOOK_FALLBACK: MediaType[] = ["pdf", "docx", "markdown"];
/** 会被归类的文档。字幕永远跟着那一集；图片等上传来的附件也不动 */
export const isDocument = (t: MediaType) => t === "epub" || t === "pdf" || t === "docx" || t === "markdown" || t === "text";

const stemOf = (name: string) => groupKey(name.slice(name.lastIndexOf("/") + 1));
const NUMBER = new RegExp(`(?:\\d|${CN_NUM})+`, "g");

/**
 * 没有音视频、恰好一本 EPUB 时，它是不是这部作品的书（别的文档是它的资料）：和作品同名；
 * 或者别的文档不超过 3 份，而且不是编号的一组（数字换成 # 后有 3 份写法相同，中文数字也算）。
 * 不然就是一堆讲义里夹着一本参考书。同一集里同名的几种格式算一份，和 EPUB 同名的不算别的文档
 */
function isMainBook(workName: string, episodes: { name: string; mediaType: MediaType }[][], epub: { name: string }): boolean {
  if (stemOf(epub.name) === workName.toLowerCase()) return true;
  const others = episodes.flatMap((e) => {
    const names = new Map(e.filter((a) => isDocument(a.mediaType)).map((a) => [groupKey(a.name), stemOf(a.name)]));
    if (e.some((a) => a === epub)) names.delete(groupKey(epub.name));
    return [...names.values()];
  });
  if (others.length > 3) return false;
  const patterns = others.map((s) => s.replace(NUMBER, "#"));
  return !patterns.some((p) => patterns.filter((x) => x === p).length >= 3);
}

/**
 * 文档属于整部作品还是其中一集，哪一份是电子书（规则见 spec/import-rules/README.md「文档的归属」）。
 * 媒体库扫描和后台上传共用，只看文件名和类型；生成的有声书不要传进来。
 * @param workName 作品名（去掉扩展名）
 * @param episodes 每一集的资源，按集和资源的顺序；name 是文件名或相对路径
 * @returns 和输入一一对应
 */
export function classifyDocuments(workName: string, episodes: { name: string; mediaType: MediaType }[][]): { scope: DocumentScope; isBook: boolean }[][] {
  const hasPlayable = (e: { mediaType: MediaType }[]) => e.some((a) => isPlayable(a.mediaType));
  const items = episodes.filter(hasPlayable).length;
  const all = episodes.flat();
  const docs = all.filter((a) => isDocument(a.mediaType));
  const epubs = docs.filter((a) => a.mediaType === "epub");
  const keys = episodes.filter((e) => e.some((a) => isDocument(a.mediaType))).length;

  let isWork: (e: { mediaType: MediaType }[]) => boolean;
  let book: { name: string; mediaType: MediaType } | undefined;
  if (items > 0) {
    // 和某一集同名的是那一集的；只有一集时，讲这一集就是讲整部
    isWork = (e) => items === 1 || !hasPlayable(e);
    const candidates = episodes.filter(isWork).flat().sort((a, b) => naturalCompare(a.name, b.name));
    const sameName = (a: { name: string }) => stemOf(a.name) === workName.toLowerCase();
    const first = (type: MediaType, named: boolean) => candidates.find((a) => a.mediaType === type && (!named || sameName(a)));
    book = first("epub", true) ?? first("epub", false);
    if (!book && !all.some((a) => a.mediaType === "video")) book = BOOK_FALLBACK.map((t) => first(t, true)).find((a) => a != null);
  } else {
    // 一份文档（或同一份的几种格式），或者一本 EPUB 带着别的资料：是一本书。一堆讲义（夹着参考书也一样）、多本 EPUB 照旧每份一集
    const whole = keys === 1 || (epubs.length === 1 && isMainBook(workName, episodes, epubs[0]!));
    isWork = () => whole;
    if (whole) book = epubs[0] ?? docs[0];
  }
  return episodes.map((e) => {
    const work = isWork(e);
    return e.map((a) => ({ scope: work && isDocument(a.mediaType) ? ("work" as const) : ("episode" as const), isBook: a === book }));
  });
}

/** 集里只有属于整部作品的文档：只是个容器，不算一集 */
export const episodeRole = (assets: { scope: DocumentScope }[]): EpisodeRole => (assets.length > 0 && assets.every((a) => a.scope === "work") ? "documents" : "item");

/** 需要的文件：所有资源 + 封面图 */
export function planFiles(p: ImportPlan): string[] {
  return [...p.episodes.flatMap((e) => e.assets.map((a) => a.path)), ...(p.coverPath ? [p.coverPath] : [])];
}

const playableOf = (e: PlanEpisode) => e.assets.filter((a) => isPlayable(a.mediaType));

// ───────────── 合并元数据 ─────────────

/**
 * 把从文件读出的时长、标题、作者、章节、内嵌封面合进计划
 * - 每个资源的时长和章节来自它自己；集时长取主资源
 * - 单文件作品：标题优先用元数据里的标题 / 专辑名
 * - 文件夹作品：标题用文件夹名；只有当每集都有标题且各不相同时才用元数据标题做集名
 * - 作者：按集顺序第一个有作者的文件
 */
export function applying(metadata: Record<string, MediaMetadata>, input: ImportPlan, isFolder: boolean): ImportPlan {
  // 只改这几层，逐层浅拷贝就够；structuredClone 在几千部作品时要好几百毫秒
  const p: ImportPlan = { ...input, episodes: input.episodes.map((e) => ({ ...e, assets: e.assets.map((a) => ({ ...a })) })) };
  for (const e of p.episodes) {
    for (const a of e.assets) {
      const m = metadata[a.path];
      if (!m) continue;
      a.duration = m.duration ?? null;
      a.chapters = m.chapters && m.chapters.length > 0 ? m.chapters : null;
    }
    e.duration = playableOf(e)[0]?.duration ?? null;
  }

  const primaryMeta = p.episodes.flatMap((e) => {
    const first = playableOf(e)[0];
    const m = first && metadata[first.path];
    return m ? [m] : [];
  });
  p.author = primaryMeta.map((m) => trimmedNonEmpty(m.author)).find((a) => a != null) ?? null;
  p.embeddedCover =
    p.coverPath == null
      ? (p.episodes.flatMap(playableOf).map((a) => metadata[a.path]?.artwork).find((art) => art != null) ?? null)
      : null;

  if (!isFolder) {
    const m = primaryMeta[0];
    const t = m && (trimmedNonEmpty(m.title) ?? trimmedNonEmpty(m.album));
    if (t) {
      p.title = t;
      if (p.episodes.length === 1) p.episodes[0]!.title = t;
    }
  } else {
    const titles = p.episodes.map((e) => {
      const first = playableOf(e)[0];
      return first ? trimmedNonEmpty(metadata[first.path]?.title) : null;
    });
    const present = titles.filter((t): t is string => t != null);
    if (present.length === p.episodes.length && new Set(present).size === present.length && present.length > 1) {
      p.episodes.forEach((e, i) => (e.title = present[i]!));
    }
  }
  return p;
}
