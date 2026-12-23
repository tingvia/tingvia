import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import type { DB } from "../db";
import { libraryFiles, works, type Chapter } from "../db/schema";
import type { Msg } from "../i18n";
import { MediaReadError, readMediaInfo, readVideoCover, type MediaInfo } from "../media/probe";
import { videoCoverSource, type CoverCache } from "./covers";
import { inList, loadFileRows, loadState } from "./rows";
import type { MediaMetadata } from "./rules";
import type { Claim, FileRow, LibraryRow, Unit } from "./types";
import { rootLost } from "./walk";
import { libraryRemoved, type UnitWriter } from "./write";

/** 扫描的最后一步：读时长、章节、标题、封面，逐部作品写回 */
export class MetadataReader {
  constructor(
    private readonly db: DB,
    private readonly writer: UnitWriter,
    private readonly claims: Map<string, Claim>,
    private readonly covers: CoverCache,
    private readonly reprobe: boolean,
    private readonly ffmpeg: string | null,
  ) {}

  /** 这部作品有没有要读的 */
  needed(u: Unit): boolean {
    return this.needsProbe(u).length > 0 || this.coverToExtract(u) != null || (this.ffmpeg != null && this.needsVideoCover(u));
  }

  /** 需要读元数据的音视频（相对作品文件夹的路径） */
  private needsProbe(u: Unit): string[] {
    return u.plan.episodes
      .flatMap((e) => e.assets)
      .filter((a) => a.mediaType === "audio" || a.mediaType === "video")
      .map((a) => a.path)
      .filter((inner) => {
        const c = this.claims.get(u.files.get(inner)!.rel)!;
        return this.reprobe || c.changed || c.prev?.probedAt == null;
      });
  }

  /** 没有封面图、已知带内嵌封面的第一个音视频，缓存里还没抽出来：返回它（相对路径） */
  private coverToExtract(u: Unit): string | null {
    if (u.plan.coverPath) return null;
    for (const a of u.plan.episodes.flatMap((e) => e.assets)) {
      const c = this.claims.get(u.files.get(a.path)!.rel)!;
      if (c.changed || !c.prev?.hasArtwork) continue;
      return this.covers.embedded(c.id) ? null : a.path;
    }
    return null;
  }

  private needsVideoCover(u: Unit): boolean {
    const video = videoCoverSource(u);
    if (!video || this.covers.has(video.name)) return false;
    const work = this.db.select({ overrides: works.overrides }).from(works).where(eq(works.id, u.workId)).get();
    if (work?.overrides?.includes("cover")) return false;
    return !u.plan.episodes.flatMap((e) => e.assets).some((a) => {
      const c = this.claims.get(u.files.get(a.path)!.rel)!;
      return !c.changed && c.prev?.hasArtwork;
    });
  }

  /**
   * 读这部作品里需要读的文件，写进缓存，再按新的元数据重写作品。
   * 读不了的文件不记 probedAt、旧元数据不动，下次扫描再读；连根目录都不在了就返回 offline，后面的不用再试
   */
  async probeUnit(lib: LibraryRow, u: Unit, rootDev: number) {
    const result: { read: number; unreadable: number; offline: Msg | null } = { read: 0, unreadable: 0, offline: null };
    const targets = new Set(this.needsProbe(u));
    const cover = this.coverToExtract(u);
    if (cover) targets.add(cover);
    // 内嵌封面取第一个带封面的音视频（和导入规则一致）：按顺序走，遇到第一个带封面的就从它抽
    let wantCover = !u.plan.coverPath;
    let artwork: { id: string; image: NonNullable<MediaInfo["artwork"]> } | null = null;
    const playable = u.plan.episodes.flatMap((e) => e.assets).filter((a) => a.mediaType === "audio" || a.mediaType === "video");
    for (const inner of playable.map((a) => a.path)) {
      const e = u.files.get(inner)!;
      const c = this.claims.get(e.rel)!;
      if (!targets.has(inner)) {
        if (c.prev?.hasArtwork && !c.changed) wantCover = false;
        continue;
      }
      let info: MediaInfo;
      try {
        info = await readMediaInfo(join(lib.path, e.rel), { artwork: wantCover });
      } catch (error) {
        if (!(error instanceof MediaReadError)) throw error;
        result.offline = await rootLost(lib.path, rootDev);
        if (result.offline) return result;
        result.unreadable++;
        if (c.prev?.hasArtwork) wantCover = false;
        continue;
      }
      result.read++;
      if (info.artwork) artwork = { id: c.id, image: info.artwork };
      if (info.hasArtwork) wantCover = false;
      // 读文件期间，别的媒体库的扫描可能把这个文件认领走了：只更新还是这次看到的那个文件的记录
      this.db
        .update(libraryFiles)
        .set({
          probedAt: Date.now(),
          duration: info.duration,
          chapters: info.chapters,
          metaTitle: info.title,
          metaAuthor: info.author,
          metaAlbum: info.album,
          hasArtwork: info.hasArtwork,
        })
        .where(
          and(eq(libraryFiles.id, c.id), eq(libraryFiles.libraryId, lib.id), eq(libraryFiles.relPath, e.rel), eq(libraryFiles.size, e.size), eq(libraryFiles.mtimeMs, e.mtimeMs)),
        )
        .run();
    }
    // 封面攒到最后才写：换了格式（jpg → png）要删旧文件，紧接着就更新作品的封面路径，中间不留「封面 404」的空档
    if (artwork) await this.covers.writeEmbedded(artwork.id, artwork.image);
    if (this.ffmpeg && wantCover && this.needsVideoCover(u)) {
      const video = videoCoverSource(u)!;
      const duration = this.db.select({ duration: libraryFiles.duration }).from(libraryFiles).where(eq(libraryFiles.id, video.id)).get()?.duration ?? null;
      const data = await readVideoCover(this.ffmpeg, join(lib.path, video.entry.rel), duration);
      if (data && !libraryRemoved(this.db, lib.id)) await this.covers.write(video.name, data);
    }
    this.db.transaction((tx) => {
      const db = tx as unknown as DB;
      // 读元数据要等文件 IO，期间媒体库可能被删了
      if (libraryRemoved(db, lib.id)) return;
      const rows = new Map(loadFileRows(db, inList(libraryFiles.id, [...u.assetIds.values()])).map((r) => [r.id, r]));
      // 有文件已经被别的媒体库认领走：这份计划过时了，照着写会把作品抢回来。读到的元数据已经存下，下次扫描会用上
      for (const [inner, id] of u.assetIds) {
        const [r, e] = [rows.get(id), u.files.get(inner)!];
        if (!r || r.libraryId !== lib.id || r.workId !== u.workId || r.relPath !== e.rel || r.size !== e.size || r.mtimeMs !== e.mtimeMs) return;
      }
      const byPath = new Map([...rows.values()].map((r) => [r.relPath, r]));
      const state = loadState(db, [u.workId], [...u.episodeIds.values()], [...u.assetIds.values()]);
      this.writer.writeUnit(db, lib, u, state, (rel) => metadataOf(byPath.get(rel) ?? null), this.covers, Date.now(), new Set());
    });
    return result;
  }
}

/**
 * 缓存的元数据 → 导入规则的元数据。内嵌封面只用资源 id 做标记，图片本身在 cacheDir/covers/<资源 id>。
 * probedAt 为空只表示要（重新）读，以前读到过的值照样用
 */
export function metadataOf(r: FileRow | null): MediaMetadata | null {
  if (!r || (r.probedAt == null && r.duration == null && r.metaTitle == null && r.metaAuthor == null && r.metaAlbum == null && r.chapters == null && !r.hasArtwork)) return null;
  return {
    duration: r.duration,
    title: r.metaTitle,
    author: r.metaAuthor,
    album: r.metaAlbum,
    chapters: r.chapters ? (JSON.parse(r.chapters) as Chapter[]) : [],
    artwork: r.hasArtwork ? new TextEncoder().encode(r.id) : null,
  };
}
