import { open } from "node:fs/promises";
import { extname } from "node:path";
import { parseFile } from "music-metadata";
import type { Chapter } from "../db/schema";

export type MediaType = "audio" | "video" | "pdf" | "epub" | "markdown" | "docx" | "text" | "subtitle" | "image" | "other";

const EXT_TYPES: Record<string, { mediaType: MediaType; mime: string }> = {
  ".mp3": { mediaType: "audio", mime: "audio/mpeg" },
  ".m4a": { mediaType: "audio", mime: "audio/mp4" },
  ".m4b": { mediaType: "audio", mime: "audio/mp4" },
  ".aac": { mediaType: "audio", mime: "audio/aac" },
  ".flac": { mediaType: "audio", mime: "audio/flac" },
  ".wav": { mediaType: "audio", mime: "audio/wav" },
  ".aif": { mediaType: "audio", mime: "audio/aiff" },
  ".aiff": { mediaType: "audio", mime: "audio/aiff" },
  ".aifc": { mediaType: "audio", mime: "audio/aiff" },
  ".caf": { mediaType: "audio", mime: "audio/x-caf" },
  ".ogg": { mediaType: "audio", mime: "audio/ogg" },
  ".opus": { mediaType: "audio", mime: "audio/ogg" },
  ".mp4": { mediaType: "video", mime: "video/mp4" },
  ".m4v": { mediaType: "video", mime: "video/x-m4v" },
  ".mov": { mediaType: "video", mime: "video/quicktime" },
  ".pdf": { mediaType: "pdf", mime: "application/pdf" },
  ".epub": { mediaType: "epub", mime: "application/epub+zip" },
  ".md": { mediaType: "markdown", mime: "text/markdown; charset=utf-8" },
  ".markdown": { mediaType: "markdown", mime: "text/markdown; charset=utf-8" },
  ".docx": { mediaType: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  // 纯文本不写死 charset：中文 Windows 存的多半是 GBK，发送时看内容再标（lib/charset.ts）
  ".txt": { mediaType: "text", mime: "text/plain" },
  ".srt": { mediaType: "subtitle", mime: "application/x-subrip" },
  ".vtt": { mediaType: "subtitle", mime: "text/vtt" },
  ".lrc": { mediaType: "subtitle", mime: "text/plain" },
  ".jpg": { mediaType: "image", mime: "image/jpeg" },
  ".jpeg": { mediaType: "image", mime: "image/jpeg" },
  ".png": { mediaType: "image", mime: "image/png" },
  ".webp": { mediaType: "image", mime: "image/webp" },
};

export function detectType(fileName: string): { mediaType: MediaType; mime: string } {
  return EXT_TYPES[extname(fileName).toLowerCase()] ?? { mediaType: "other", mime: "application/octet-stream" };
}

export type ProbeResult = { duration: number | null; chapters: Chapter[] | null };

export type MediaInfo = ProbeResult & {
  title: string | null;
  author: string | null;
  album: string | null;
  /** 内嵌封面（只在 opts.artwork 时读取） */
  artwork: { data: Uint8Array; mime: string } | null;
  hasArtwork: boolean;
};

const EMPTY: MediaInfo = { duration: null, chapters: null, title: null, author: null, album: null, artwork: null, hasArtwork: false };

const clean = (s: string | undefined | null) => s?.trim() || null;
const finite = (n: number | undefined | null) => (n != null && Number.isFinite(n) && n > 0 ? n : null);

/** 文件本身读不了（磁盘掉线、没权限、文件刚被移走），和「格式不认识」是两回事：前者以后要再试，不能当成读过了 */
export class MediaReadError extends Error {
  constructor(
    readonly path: string,
    readonly code: string,
    cause: unknown,
  ) {
    super(`${code}: can't read ${path}`, { cause });
  }
}

/** 从错误（含被包装的 cause）里找系统调用的错误码（ENOENT、EACCES、EIO、ESTALE…）；ERR_ 开头的是 JS 层的错误，不算 */
function systemCode(error: unknown): string | null {
  for (let e = error as { code?: unknown; cause?: unknown } | undefined, i = 0; e && i < 5; e = e.cause as typeof e, i++) {
    if (typeof e.code === "string" && /^E[A-Z0-9]+$/.test(e.code)) return e.code;
  }
  return null;
}

/** 解析失败时自己把头、中、尾各读一段：解析库可能吞掉或包装了 IO 错误，只看它抛什么不可靠 */
async function assertReadable(path: string): Promise<void> {
  const chunk = new Uint8Array(64 * 1024);
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    for (const at of new Set([0, Math.floor(size / 2), Math.max(0, size - chunk.length)])) await file.read(chunk, 0, chunk.length, at);
  } finally {
    await file.close();
  }
}

/**
 * 读音视频的时长、标题、作者、专辑、章节、内嵌封面。
 * 默认用 music-metadata（纯 JS，单文件二进制也能用）；读不出时长时，如果有 ffprobe 就用它补。
 * 格式不认识、文件损坏不报错（字段为空）；文件读不了抛 MediaReadError。
 */
export async function readMediaInfo(path: string, opts: { artwork?: boolean } = {}): Promise<MediaInfo> {
  let info: MediaInfo = { ...EMPTY };
  let failure: unknown;
  try {
    const m = await parseFile(path, { includeChapters: true, skipCovers: false });
    const duration = finite(m.format.duration);
    const chapters = (m.format.chapters ?? []).map((c, i, all) => {
      const scale = c.timeScale ?? m.format.sampleRate ?? 1;
      const start = (c.timeScale ? c.start : (c.sampleOffset ?? c.start)) / scale;
      const next = all[i + 1];
      const end = c.end != null ? c.end / scale : next ? (next.timeScale ? next.start : (next.sampleOffset ?? next.start)) / scale : (duration ?? start);
      return { title: clean(c.title) ?? `Chapter ${i + 1}`, start, end };
    });
    const picture = m.common.picture?.[0];
    info = {
      duration,
      chapters: chapters.length > 0 ? chapters : null,
      title: clean(m.common.title),
      author: clean(m.common.artist) ?? clean(m.common.albumartist) ?? clean(m.common.composer?.[0]),
      album: clean(m.common.album),
      artwork: opts.artwork && picture ? { data: picture.data, mime: picture.format } : null,
      hasArtwork: picture != null,
    };
  } catch (error) {
    // 不认识的格式 / 损坏的文件：交给 ffprobe 试试
    failure = error;
  }
  if (info.duration == null) {
    const code = systemCode(failure);
    if (code) throw new MediaReadError(path, code, failure);
    await assertReadable(path).catch((error) => {
      throw new MediaReadError(path, systemCode(error) ?? "EIO", error);
    });
  }
  // 没读到章节时只有可能带章节的容器才问 ffprobe：大多数 mp3 本来就没有章节，不能每个文件都多起一个进程
  if (info.duration == null || (info.chapters == null && CHAPTER_CONTAINERS.has(extname(path).slice(1).toLowerCase()))) {
    const probed = await ffprobe(path);
    info.duration ??= probed.duration;
    info.chapters ??= probed.chapters;
  }
  return info;
}

/** 从正片附近采样，用 thumbnail 选一张颜色分布最接近样本平均值的画面。 */
export async function readVideoCover(bin: string, path: string, duration: number | null): Promise<Uint8Array | null> {
  const start = duration ? Math.min(duration * 0.25, 90) : 0;
  const fps = duration && duration - start < 3 ? 12 : 3;
  const filter = `fps=${fps},scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2,thumbnail=10`;
  try {
    const proc = Bun.spawn([
      bin, "-nostdin", "-loglevel", "error", "-ss", String(start), "-i", path,
      "-map", "0:V:0", "-an", "-vf", filter, "-frames:v", "1",
      "-c:v", "mjpeg", "-q:v", "3", "-f", "image2pipe", "pipe:1",
    ], { stdout: "pipe", stderr: "ignore", windowsHide: true });
    const timer = setTimeout(() => proc.kill(9), 30_000);
    try {
      const data = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
      return (await proc.exited) === 0 && data.length > 0 ? data : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/** 后台上传用：时长与内嵌章节。读不了也不报错：文件已经收下了，只是没有时长 */
export async function probeMedia(path: string): Promise<ProbeResult> {
  try {
    const { duration, chapters } = await readMediaInfo(path);
    return { duration, chapters };
  } catch {
    return { duration: null, chapters: null };
  }
}

/** 可能带章节、而 music-metadata 不一定读得出的容器 */
const CHAPTER_CONTAINERS = new Set(["m4a", "m4b", "mp4", "m4v", "mov", "mkv", "mka", "webm"]);

/** ffprobe 最多等这么久：网络挂载卡住时不能让整个媒体库的扫描永远停住 */
const FFPROBE_TIMEOUT_MS = 60_000;

let ffprobePath: string | null | undefined;

function findFfprobe(): string | null {
  if (ffprobePath === undefined) ffprobePath = process.env.TINGVIA_FFPROBE || Bun.which("ffprobe");
  return ffprobePath;
}

/** 可选的 ffprobe：不在 PATH 里（也没设 TINGVIA_FFPROBE）时返回空结果 */
async function ffprobe(path: string): Promise<ProbeResult> {
  const bin = findFfprobe();
  if (!bin) return { duration: null, chapters: null };
  try {
    const proc = Bun.spawn([bin, "-v", "quiet", "-print_format", "json", "-show_format", "-show_chapters", path], {
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    const timer = setTimeout(() => proc.kill(9), FFPROBE_TIMEOUT_MS);
    const out = await new Response(proc.stdout).text().finally(() => clearTimeout(timer));
    if ((await proc.exited) !== 0) return { duration: null, chapters: null };
    const json = JSON.parse(out) as {
      format?: { duration?: string };
      chapters?: { start_time: string; end_time: string; tags?: { title?: string } }[];
    };
    const duration = finite(json.format?.duration ? Number(json.format.duration) : null);
    const chapters =
      json.chapters && json.chapters.length > 0
        ? json.chapters.map((c, i) => ({ title: c.tags?.title ?? `Chapter ${i + 1}`, start: Number(c.start_time), end: Number(c.end_time) }))
        : null;
    return { duration, chapters };
  } catch {
    return { duration: null, chapters: null };
  }
}
