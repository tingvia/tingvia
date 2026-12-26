import { join } from "node:path";
import { and, eq, inArray, isNull, sql, type AnyColumn } from "drizzle-orm";
import type { DB } from "../db";
import { assets, episodes, libraries, libraryFiles, works } from "../db/schema";
import { detectType } from "../media/probe";
import { videoCoverSource, type CoverCache } from "./covers";
import { chaptersText, inList, type State } from "./rows";
import { convertedDocuments, DOCUMENTS_OVERRIDE, keepConvertedBook, settleRoles } from "./documents";
import { applying, episodeRole, isDocument, type EpisodeRole, type ImportPlan, type MediaMetadata, type PlanAsset } from "./rules";
import type { Claim, LibraryRow, Unit } from "./types";
import { basename, groupBy } from "./util";

/** 把作品写进库。都是同步的，由调用方放进事务里 */
export class UnitWriter {
  constructor(private readonly db: DB) {}

  /** 作品里每个资源的文件记录。没变化的不写 */
  writeFileRows(lib: LibraryRow, u: Unit, claims: Map<string, Claim>, reprobe: boolean) {
    for (const ep of u.plan.episodes) {
      const episodeId = u.episodeIds.get(ep.key)!;
      for (const a of ep.assets) {
        const e = u.files.get(a.path)!;
        const c = claims.get(e.rel)!;
        const row = {
          libraryId: lib.id,
          relPath: e.rel,
          size: e.size,
          mtimeMs: e.mtimeMs,
          devIno: e.devIno,
          workId: u.workId,
          episodeId,
          missingSince: null,
          // 只标记要重读，旧的元数据留着（metadataOf）
          probedAt: c.changed || reprobe ? null : (c.prev?.probedAt ?? null),
        };
        if (!c.prev) this.statements.insertFile.run({ id: c.id, ...row });
        else if (differs(c.prev, row)) this.statements.updateFile.run({ id: c.id, ...row });
      }
    }
  }

  /**
   * 首次扫描要插几十万行：语句只生成一次，不然大半时间花在拼 SQL 上。
   * 和 db 是同一个连接，事务里执行就属于那个事务
   */
  private get statements() {
    // 列名写在这里；值在 run() 时给
    // 占位符直接绑在 JSON 列上时 null 会被编码成文字 "null"，所以都包一层 sql，JSON 由调用方自己转（chaptersText）
    const all = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, sql`${sql.placeholder(k)}`])) as never;
    const byId = (column: AnyColumn) => eq(column, sql.placeholder("id"));
    const build = () => ({
      insertFile: this.db.insert(libraryFiles).values(all("id", "libraryId", "relPath", "size", "mtimeMs", "devIno", "workId", "episodeId", "missingSince", "probedAt")).prepare(),
      insertEpisode: this.db.insert(episodes).values(all("id", "workId", "index", "title", "libraryKey", "role", "createdAt", "updatedAt")).prepare(),
      insertAsset: this.db
        .insert(assets)
        .values(all("id", "episodeId", "role", "mediaType", "mimeType", "fileName", "filePath", "fileSize", "duration", "chapters", "timelineGroup", "sortOrder", "scope", "isBook", "createdAt", "updatedAt"))
        .prepare(),
      updateFile: this.db.update(libraryFiles).set(all("libraryId", "relPath", "size", "mtimeMs", "devIno", "workId", "episodeId", "missingSince", "probedAt")).where(byId(libraryFiles.id)).prepare(),
      updateEpisode: this.db.update(episodes).set(all("workId", "index", "title", "libraryKey", "role", "deletedAt", "updatedAt")).where(byId(episodes.id)).prepare(),
      updateAsset: this.db
        .update(assets)
        .set(all("episodeId", "role", "mediaType", "mimeType", "fileName", "filePath", "fileSize", "duration", "chapters", "timelineGroup", "sortOrder", "scope", "isBook", "deletedAt", "updatedAt"))
        .where(byId(assets.id))
        .prepare(),
    });
    this.prepared ??= build();
    return this.prepared as ReturnType<typeof build>;
  }
  private prepared?: unknown;

  /**
   * 每个资源挂在哪一集、属于整部还是这一集。管理员改过归属的（pinned），已有的文档照旧，新出现的按规则、但不当电子书；
   * 归到的那一集不在了，就回到它自己那一集
   */
  private layout(db: DB, u: Unit, p: ImportPlan, state: State, pinned: boolean): Layout {
    const { places } = plannedLayout(u, p);
    if (pinned) {
      const episodeIds = new Set(u.episodeIds.values());
      for (const [id, place] of places) {
        const row = state.assets.get(id);
        if (!isDocument(place.mediaType)) continue;
        if (row && episodeIds.has(row.episodeId)) Object.assign(place, { episodeId: row.episodeId, role: row.role, sortOrder: row.sortOrder, scope: row.scope, isBook: Boolean(row.isBook) });
        else place.isBook = false;
      }
      for (const list of groupBy(places.values(), (x) => x.episodeId).values()) settleRoles(list.sort((a, b) => a.sortOrder - b.sortOrder));
    }
    const epubs = [...places].flatMap(([id, x]) => (x.mediaType === "epub" ? [id] : []));
    if (epubs.length > 0) keepConvertedBook(places, convertedDocuments(db, epubs));
    return { places, roles: rolesOf(places) };
  }

  /** 按计划写作品、集、资源；本作品里不再有的集和资源软删除。有变化时刷新作品的 updatedAt */
  writeUnit(db: DB, lib: LibraryRow, u: Unit, state: State, metaOf: (rel: string) => MediaMetadata | null, covers: CoverCache, now: number, losers: Set<string>): boolean {
    const metadata: Record<string, MediaMetadata> = {};
    for (const [inner, e] of u.files) {
      const m = metaOf(e.rel);
      if (m) metadata[inner] = m;
    }
    const p = applying(metadata, u.plan, u.isFolder);
    let changed = false;

    // 封面：文件夹里的封面图直接用（只读），否则用缓存里抽出来的内嵌封面，再没有用视频里截的一帧
    let cover: { path: string; mime: string } | null = null;
    if (p.coverPath) cover = { path: join(lib.path, u.files.get(p.coverPath)!.rel), mime: detectType(p.coverPath).mime };
    else if (p.embeddedCover) cover = covers.embedded(new TextDecoder().decode(p.embeddedCover));
    if (!cover) {
      const video = videoCoverSource(u);
      if (video && covers.has(video.name)) cover = { path: covers.path(video.name), mime: "image/jpeg" };
    }

    const existing = state.works.get(u.workId);
    const overrides = new Set(existing?.overrides ?? []);
    const scanned = {
      ...(overrides.has("title") ? {} : { title: p.title }),
      ...(overrides.has("author") ? {} : { author: p.author ?? u.authorHint }),
      ...(overrides.has("kind") ? {} : { kind: p.kind }),
      ...(overrides.has("series") ? {} : { seriesName: u.seriesName, seriesIndex: u.seriesIndex }),
      ...(overrides.has("cover") ? {} : { coverPath: cover?.path ?? null, coverMime: cover?.mime ?? null }),
      origin: "library" as const,
      libraryId: lib.id,
      libraryPath: u.path,
    };
    if (!existing) {
      db.insert(works).values({ id: u.workId, title: p.title, kind: p.kind, ...scanned, createdAt: now, updatedAt: now }).run();
      changed = true;
    } else {
      // 隐藏的作品照常跟踪文件，但保持删除状态
      const restore = existing.deletedAt != null && existing.hiddenAt == null;
      if (restore || differs(existing, scanned)) {
        db.update(works).set({ ...scanned, ...(restore ? { deletedAt: null } : {}) }).where(eq(works.id, u.workId)).run();
        changed = true;
      }
    }

    // 文件夹里的封面图被同名覆盖：路径没变，但图片比作品上次更新还新。算作有变化，
    // updatedAt 跟着变，客户端拿到新的 coverUrl（?v=updatedAt）才会重新下载。时间在未来的（时钟不准）不算，免得每次扫描都改
    if (existing && !overrides.has("cover") && p.coverPath) {
      const coverFile = u.files.get(p.coverPath);
      if (coverFile && coverFile.mtimeMs > existing.updatedAt && coverFile.mtimeMs <= now) changed = true;
    }

    const layout = u.fresh ? plannedLayout(u, p) : this.layout(db, u, p, state, overrides.has(DOCUMENTS_OVERRIDE));
    const keepEpisodes = new Set<string>();
    const keepAssets = new Set<string>();
    p.episodes.forEach((ep, i) => {
      const id = u.episodeIds.get(ep.key)!;
      const role = layout.roles.get(id);
      // 里面的文档都被管理员归到别的集了
      if (!role) return;
      keepEpisodes.add(id);
      const values = { workId: u.workId, index: i + 1, title: ep.title, libraryKey: ep.key, role };
      const row = state.episodes.get(id);
      if (row && row.workId !== u.workId) losers.add(row.workId);
      if (!row) {
        this.statements.insertEpisode.run({ id, ...values, createdAt: now, updatedAt: now });
        changed = true;
      } else if (row.deletedAt != null || differs(row, values)) {
        this.statements.updateEpisode.run({ id, ...values, deletedAt: null, updatedAt: now });
        // state 跟着改：排在后面的作品要看到这一集已经被挪走
        Object.assign(row, values, { deletedAt: null });
        changed = true;
      }
    });
    for (const ep of p.episodes) {
      for (const a of ep.assets) {
        const assetId = u.assetIds.get(a.path)!;
        keepAssets.add(assetId);
        const e = u.files.get(a.path)!;
        const name = basename(a.path);
        const place = layout.places.get(assetId)!;
        const id = place.episodeId;
        const values = {
          episodeId: id,
          role: place.role,
          mediaType: a.mediaType,
          mimeType: detectType(name).mime,
          fileName: name,
          filePath: join(lib.path, e.rel),
          fileSize: e.size,
          duration: a.duration,
          chapters: chaptersText(a.chapters),
          timelineGroup: a.timelineGroup,
          sortOrder: place.sortOrder,
          scope: place.scope,
          isBook: Number(place.isBook),
        };
        const row = state.assets.get(assetId);
        if (row && row.episodeId !== id) {
          const from = state.episodes.get(row.episodeId)?.workId ?? db.select({ workId: episodes.workId }).from(episodes).where(eq(episodes.id, row.episodeId)).get()?.workId;
          if (from && from !== u.workId) losers.add(from);
        }
        if (!row) {
          this.statements.insertAsset.run({ id: assetId, ...values, createdAt: now, updatedAt: now });
          changed = true;
        } else if (row.deletedAt != null || differs(row, values)) {
          this.statements.updateAsset.run({ id: assetId, ...values, deletedAt: null, updatedAt: now });
          Object.assign(row, values, { deletedAt: null });
          changed = true;
        }
      }
    }

    // 本作品里不再有的集和资源
    const dropEpisodes = (state.episodesOf.get(u.workId) ?? []).filter((e) => e.workId === u.workId && e.deletedAt == null && !keepEpisodes.has(e.id)).map((e) => e.id);
    const dropAssets: string[] = [];
    for (const ep of [...keepEpisodes, ...dropEpisodes]) {
      for (const a of state.assetsOf.get(ep) ?? []) if (a.episodeId === ep && a.deletedAt == null && !keepAssets.has(a.id)) dropAssets.push(a.id);
    }
    if (dropAssets.length > 0) {
      db.update(assets).set({ deletedAt: now, updatedAt: now }).where(inList(assets.id, dropAssets)).run();
      changed = true;
    }
    if (dropEpisodes.length > 0) {
      db.update(episodes).set({ deletedAt: now, updatedAt: now }).where(inList(episodes.id, dropEpisodes)).run();
      changed = true;
    }
    if (changed) db.update(works).set({ updatedAt: now }).where(eq(works.id, u.workId)).run();
    return changed;
  }
}

type Place = Pick<PlanAsset, "role" | "mediaType" | "scope" | "isBook"> & { episodeId: string; sortOrder: number };
type Layout = { places: Map<string, Place>; roles: Map<string, EpisodeRole> };

const rolesOf = (places: Map<string, Place>) => new Map([...groupBy(places.values(), (x) => x.episodeId)].map(([id, list]) => [id, episodeRole(list)]));

function plannedLayout(u: Unit, p: ImportPlan): Layout {
  const places = new Map<string, Place>();
  for (const ep of p.episodes) {
    ep.assets.forEach((a, j) => places.set(u.assetIds.get(a.path)!, { episodeId: u.episodeIds.get(ep.key)!, role: a.role, mediaType: a.mediaType, scope: a.scope, isBook: a.isBook, sortOrder: j }));
  }
  return { places, roles: rolesOf(places) };
}

/** 媒体库在扫描途中被删除了：之后什么都不写（否则会把作品写回一个不存在的媒体库） */
export function libraryRemoved(db: DB, libraryId: string): boolean {
  return !db.select({ id: libraries.id }).from(libraries).where(eq(libraries.id, libraryId)).get();
  }

function differs(row: Record<string, unknown>, values: Record<string, unknown>): boolean {
  for (const k in values) {
    const [a, b] = [row[k] ?? null, values[k] ?? null];
    if (a === b) continue;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object" || JSON.stringify(a) !== JSON.stringify(b)) return true;
  }
  return false;
}

export function softDeleteWork(db: DB, workId: string, now: number) {
  const epIds = db.select({ id: episodes.id }).from(episodes).where(eq(episodes.workId, workId));
  db.update(assets).set({ deletedAt: now, updatedAt: now }).where(and(inArray(assets.episodeId, epIds), isNull(assets.deletedAt))).run();
  db.update(episodes).set({ deletedAt: now, updatedAt: now }).where(and(eq(episodes.workId, workId), isNull(episodes.deletedAt))).run();
  db.update(works).set({ deletedAt: now, updatedAt: now }).where(and(eq(works.id, workId), isNull(works.deletedAt))).run();
}

/** 资源被别的作品认领走之后：空了的集、空了的作品软删除 */
export function pruneWork(db: DB, workId: string, now: number) {
  const eps = db.select({ id: episodes.id }).from(episodes).where(and(eq(episodes.workId, workId), eq(episodes.origin, "library"), isNull(episodes.deletedAt))).all();
  let alive = 0;
  for (const e of eps) {
    const live = db.select({ id: assets.id }).from(assets).where(and(eq(assets.episodeId, e.id), isNull(assets.deletedAt), eq(assets.origin, "library"))).get();
    if (live) alive++;
    else db.update(episodes).set({ deletedAt: now, updatedAt: now }).where(eq(episodes.id, e.id)).run();
  }
  if (alive === 0) softDeleteWork(db, workId, now);
  else db.update(works).set({ updatedAt: now }).where(eq(works.id, workId)).run();
}
