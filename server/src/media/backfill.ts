import { and, eq, isNull } from "drizzle-orm";
import type { DB } from "../db";
import { assets, episodes, works } from "../db/schema";
import { detectType, type MediaType } from "./probe";

/** 0.10.8 以前不认识、上传时存成 other 的类型 */
const ADDED_TYPES = new Set<MediaType>(["docx", "text", "subtitle"]);

/**
 * 老版本手动上传的 docx、txt、字幕存成了 other：启动时按扩展名改过来（幂等，改过的不再是 other）。
 * 角色不动，原来是附件的还是附件。同时刷新作品的 updatedAt，客户端增量同步才会重新拉详情。
 * 媒体库扫描的作品不用管：老版本扫描时忽略这些文件，新版本扫到时直接按新类型写。返回改了几条
 */
export function backfillMediaTypes(db: DB, now = Date.now()): number {
  return db.transaction((tx) => {
    const rows = tx
      .select({ id: assets.id, fileName: assets.fileName, episodeId: episodes.id, workId: works.id })
      .from(assets)
      .innerJoin(episodes, eq(assets.episodeId, episodes.id))
      .innerJoin(works, eq(episodes.workId, works.id))
      .where(and(eq(assets.mediaType, "other"), isNull(assets.deletedAt), eq(works.origin, "upload")))
      .all()
      .map((r) => ({ ...r, ...detectType(r.fileName) }))
      .filter((r) => ADDED_TYPES.has(r.mediaType));
    for (const r of rows) tx.update(assets).set({ mediaType: r.mediaType, mimeType: r.mime, updatedAt: now }).where(eq(assets.id, r.id)).run();
    for (const id of new Set(rows.map((r) => r.episodeId))) tx.update(episodes).set({ updatedAt: now }).where(eq(episodes.id, id)).run();
    for (const id of new Set(rows.map((r) => r.workId))) tx.update(works).set({ updatedAt: now }).where(eq(works.id, id)).run();
    return rows.length;
  });
}
