import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "./db";
import { assets, episodes, works } from "./db/schema";

type WorkRow = typeof works.$inferSelect;
type EpisodeRow = typeof episodes.$inferSelect;
type AssetRow = typeof assets.$inferSelect;

const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());

export function workSummary(w: WorkRow, episodeCount: number) {
  if (w.deletedAt != null) return { id: w.id, deleted: true, updatedAt: iso(w.updatedAt) };
  return {
    id: w.id,
    title: w.title,
    subtitle: w.subtitle,
    author: w.author,
    narrator: w.narrator,
    kind: w.kind,
    tags: w.tags,
    seriesName: w.seriesName,
    seriesIndex: w.seriesIndex,
    coverUrl: w.coverPath ? `/api/v1/works/${w.id}/cover?v=${w.updatedAt}` : null,
    episodeCount,
    updatedAt: iso(w.updatedAt),
    deleted: false,
  };
}

export function assetDto(a: AssetRow) {
  return {
    id: a.id,
    role: a.role,
    mediaType: a.mediaType,
    mimeType: a.mimeType,
    title: a.title,
    fileName: a.fileName,
    fileSize: a.fileSize,
    duration: a.duration,
    chapters: a.chapters,
    timelineGroup: a.timelineGroup,
    streamUrl: `/api/v1/assets/${a.id}/stream`,
    downloadUrl: `/api/v1/assets/${a.id}/download`,
    updatedAt: iso(a.updatedAt),
  };
}

export function episodeDto(e: EpisodeRow, episodeAssets: AssetRow[]) {
  const primary = episodeAssets.find((a) => a.role === "primary");
  return {
    id: e.id,
    index: e.index,
    title: e.title,
    description: e.description,
    duration: primary?.duration ?? null,
    assets: episodeAssets.map(assetDto),
    updatedAt: iso(e.updatedAt),
  };
}

export function episodeCounts(db: DB, workIds: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  if (workIds.length === 0) return counts;
  // 分批：SQLite 单条语句最多 65535 个参数（后台作品列表可能有几万部）
  for (let i = 0; i < workIds.length; i += 10_000) {
    const rows = db
      .select({ workId: episodes.workId, n: count() })
      .from(episodes)
      .where(and(inArray(episodes.workId, workIds.slice(i, i + 10_000)), isNull(episodes.deletedAt)))
      .groupBy(episodes.workId)
      .all();
    for (const r of rows) counts.set(r.workId, r.n);
  }
  return counts;
}

export function workDetail(db: DB, w: WorkRow) {
  const eps = db
    .select()
    .from(episodes)
    .where(and(eq(episodes.workId, w.id), isNull(episodes.deletedAt)))
    .orderBy(asc(episodes.index), asc(episodes.createdAt))
    .all();
  const allAssets =
    eps.length === 0
      ? []
      : db
          .select()
          .from(assets)
          .where(and(inArray(assets.episodeId, eps.map((e) => e.id)), isNull(assets.deletedAt)))
          .orderBy(asc(assets.sortOrder), asc(assets.createdAt))
          .all();
  return {
    ...workSummary(w, eps.length),
    description: w.description,
    episodes: eps.map((e) => episodeDto(e, allAssets.filter((a) => a.episodeId === e.id))),
  };
}
