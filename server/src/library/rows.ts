import { and, eq, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { DB } from "../db";
import { assets, episodes, libraryFiles, works, type Chapter } from "../db/schema";
import type { FileRow } from "./types";
import { groupBy } from "./util";

// 批量读库：扫描一次要比对几万行，逐条查、逐列转换都会长时间占住事件循环

export type EpisodeRow = Pick<typeof episodes.$inferSelect, "id" | "workId" | "index" | "title" | "libraryKey" | "role" | "deletedAt">;
/** chapters 是没解析的 JSON，和 chaptersText() 比；isBook 是 0 / 1 */
export type AssetRow = Omit<typeof assets.$inferSelect, "title" | "chapters" | "isBook" | "createdAt" | "updatedAt"> & { chapters: string | null; isBook: number };

/** 要写的作品在库里现在的样子：一次读出来，逐集逐资源查库的话几万集要好几秒 */
export type State = {
  works: Map<string, typeof works.$inferSelect>;
  episodes: Map<string, EpisodeRow>;
  episodesOf: Map<string, EpisodeRow[]>;
  assets: Map<string, AssetRow>;
  assetsOf: Map<string, AssetRow[]>;
};
export const EMPTY_STATE: State = { works: new Map(), episodes: new Map(), episodesOf: new Map(), assets: new Map(), assetsOf: new Map() };

/** 这些作品连同它们的集和资源，外加指定的集（和集里的资源）、资源（可能还挂在别的作品下面） */
export function loadState(db: DB, workIds: string[], episodeIds: string[], assetIds: string[]): State {
  if (workIds.length + episodeIds.length + assetIds.length === 0) return EMPTY_STATE;
  const episodeColumns = pickColumns(episodes, ["id", "workId", "index", "title", "libraryKey", "role", "deletedAt"]);
  const assetColumns = pickColumns(assets, ["id", "episodeId", "role", "mediaType", "mimeType", "fileName", "filePath", "fileSize", "duration", "chapters", "timelineGroup", "sortOrder", "scope", "isBook", "deletedAt"]);
  const episodesById = new Map<string, EpisodeRow>();
  const assetsById = new Map<string, AssetRow>();
  // 服务端生成的集和资源（origin = generated）不归扫描器管：不读进来，就不会当成「消失的文件」删掉（去留见 tts/attach.ts）
  const addEpisodes = (where: SQL) => {
    for (const r of rawRows<EpisodeRow>(db, episodes, episodeColumns, and(where, eq(episodes.origin, "library")))) episodesById.set(r.id, r);
  };
  const addAssets = (where: SQL) => {
    for (const r of rawRows<AssetRow>(db, assets, assetColumns, and(where, eq(assets.origin, "library")))) assetsById.set(r.id, r);
  };
  addEpisodes(inList(episodes.workId, workIds));
  addAssets(inArray(assets.episodeId, db.select({ id: episodes.id }).from(episodes).where(inList(episodes.workId, workIds))));
  const moreEpisodes = [...new Set(episodeIds)].filter((id) => !episodesById.has(id));
  if (moreEpisodes.length > 0) {
    addEpisodes(inList(episodes.id, moreEpisodes));
    addAssets(inList(assets.episodeId, moreEpisodes));
  }
  const moreAssets = assetIds.filter((id) => !assetsById.has(id));
  if (moreAssets.length > 0) addAssets(inList(assets.id, moreAssets));
  return {
    works: new Map(db.select().from(works).where(inList(works.id, workIds)).all().map((w) => [w.id, w])),
    episodes: episodesById,
    episodesOf: groupBy(episodesById.values(), (e) => e.workId),
    assets: assetsById,
    assetsOf: groupBy(assetsById.values(), (a) => a.episodeId),
  };
}

export function loadFileRows(db: DB, where: SQL | undefined): FileRow[] {
  const columns = pickColumns(libraryFiles, [
    "id", "libraryId", "relPath", "size", "mtimeMs", "devIno", "workId", "episodeId", "missingSince", "probedAt", "duration", "chapters", "metaTitle", "metaAuthor", "metaAlbum", "hasArtwork",
  ]);
  const rows = rawRows<FileRow>(db, libraryFiles, columns, where);
  for (const r of rows) r.hasArtwork = Boolean(r.hasArtwork);
  return rows;
}

export function pickColumns<T extends object, K extends keyof T>(table: T, keys: K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((k) => [k, table[k]])) as Pick<T, K>;
}

/** 按列名取原始值，不经过 drizzle 逐列转换（JSON 列是文字、布尔列是 0 / 1）：一次读几万行时省一大半时间 */
export function rawRows<T>(db: DB, table: typeof episodes | typeof assets | typeof libraryFiles, columns: Record<string, unknown>, where: SQL | undefined): T[] {
  const keys = Object.keys(columns);
  const values = db.select(columns as never).from(table).where(where).values() as unknown[][];
  return values.map((v) => {
    const row: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; i++) row[keys[i]!] = v[i];
    return row as T;
  });
}

/** column IN (…)，整个列表是一个 JSON 参数：SQLite 单条语句最多 65535 个参数，几万集的作品逐个展开会直接报错 */
export function inList(column: AnyColumn, values: (string | number)[]): SQL {
  return sql`${column} in (select value from json_each(${JSON.stringify(values)}))`;
}

export const chaptersText = (chapters: Chapter[] | null) => (chapters == null ? null : JSON.stringify(chapters));
