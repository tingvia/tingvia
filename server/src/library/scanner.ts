import { existsSync, readdirSync, realpathSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { basename as fileName, dirname, isAbsolute, join, resolve as resolvePath, sep } from "node:path";
import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import type { DB } from "../db";
import { assets, episodes, libraries, libraryFiles, works, type Chapter } from "../db/schema";
import { newId } from "../lib/crypto";
import { msg, type Msg } from "../i18n";
import { detectType, readMediaInfo, readVideoCover } from "../media/probe";
import { applying, deletingExtension, isIgnored, mediaType, parseVolume, plan, splitSeries, type ImportPlan, type MediaMetadata } from "./rules";

/**
 * 媒体库只读扫描（规则见 server/README.md「媒体库」）。
 *
 * 1. 遍历目录（只 readdir + stat，不打开文件）
 * 2. 认领 id：路径没变就是原来的资源；新路径按 inode + 大小 → 大小 + mtime → 大小 + 文件名，
 *    从消失的文件（含其他媒体库的、30 天内消失的）里认领，id 跟着文件走，客户端进度不丢
 * 3. 按作品层级分作品、按导入规则（rules.ts，和 App 共用用例）分集；作品和集的 id 由它们的资源投票决定
 * 4. 写库（软删除，客户端增量同步收到墓碑）；防误删：目录离线不动，一次要删太多先等确认
 * 5. 读元数据（music-metadata，可选 ffprobe），逐部作品写回
 *
 * 媒体目录只读：只 readdir / stat / 只读打开，所有要写的东西都在数据目录（cacheDir）。
 */

/** 消失的文件保留多久：期间回来就用回原来的 id */
export const MISSING_RETENTION_MS = 30 * 24 * 3600_000;
/** 一次扫描要删除的文件超过这个比例且多于 HOLD_MIN_FILES 个时，先等管理员确认 */
export const HOLD_RATIO = 0.2;
export const HOLD_MIN_FILES = 50;
const METADATA_CONCURRENCY = 2;

type LibraryRow = typeof libraries.$inferSelect;
type FileRow = typeof libraryFiles.$inferSelect;

export type ScanOptions = {
  /** 确认删除（媒体库处于 held 状态时由管理员触发） */
  confirmDeletions?: boolean;
  /** 忽略缓存，重新读所有文件的元数据 */
  reprobe?: boolean;
  onProgress?: (p: ScanProgress) => void;
};

export type ScanProgress = { phase: "walk" | "metadata"; done: number; total: number };

export type ScanStats = { works: number; files: number; added: number; moved: number; modified: number; removed: number; probed: number; ms: number };
/** message 是词条，响应时按请求语言生成；存进 libraries.status_message 时用 Msg.encode() */
export type ScanResult = ScanStats & { status: LibraryRow["status"]; message: Msg | null };

type Entry = { rel: string; size: number; mtimeMs: number; devIno: string };

/** 一部作品：作品文件夹（或单个文件）和它下面的文件 */
type Group = {
  /** 相对媒体库根目录的作品文件夹（单文件作品为文件本身） */
  path: string;
  isFolder: boolean;
  /** 给导入规则的名字（文件夹作品即标题；带卷号的已去掉卷号） */
  name: string;
  /** 作者那一级的文件夹名：没有内嵌作者时当作者 */
  authorHint: string | null;
  seriesName: string | null;
  seriesIndex: number | null;
  /** 相对作品文件夹的路径 → 条目 */
  files: Map<string, Entry>;
};

type Unit = Group & {
  plan: ImportPlan;
  workId: string;
  /** 集的合并键 → 集 id */
  episodeIds: Map<string, string>;
  /** 相对作品文件夹的路径 → 资源 id */
  assetIds: Map<string, string>;
};

/** 每个文件认领到的资源 id；prev 是认领到的旧记录 */
type Claim = { id: string; prev: FileRow | null; changed: boolean };

export function libraryNameFor(path: string): string {
  // Windows 路径用反斜杠；盘符根目录（D:\）没有文件夹名，就用路径本身
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

export function directoryReadError(path: string, error: unknown): Msg {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return msg("找不到目录 {path}，请核对服务器上的实际路径和存储卷", { path });
  if (code === "EACCES" || code === "EPERM") return msg("服务无权读取 {path}，请检查共享文件夹和子目录的权限", { path });
  if (code === "ENOTDIR") return msg("不是目录");
  return msg("无法读取这个目录");
}

/** 媒体库路径检查：不能和数据目录互相包含，也不能和其他媒体库互相包含 */
export function validateLibraryPath(path: string, dataDir: string, others: string[]): Msg | null {
  // Windows 的路径不分大小写，比较前统一成小写
  const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
  const within = (a: string, b: string) => {
    const [x, y] = [fold(a), fold(b)];
    return x === y || x.startsWith(y.endsWith(sep) ? y : `${y}${sep}`);
  };
  if (!isAbsolute(path)) return msg("需要绝对路径");
  // 先去掉 ..、解析符号链接再比较：/srv/../data、指向数据目录的链接都绕不过去
  const canon = (p: string): string => {
    const abs = resolvePath(p);
    try {
      return realpathSync(abs);
    } catch {
      // 还不存在的目录：解析存在的上一级再拼回去
      const parent = dirname(abs);
      return parent === abs ? abs : join(canon(parent), fileName(abs));
    }
  };
  const [p, data] = [canon(path), canon(dataDir)];
  if (within(p, data) || within(data, p)) return msg("不能是数据目录，也不能和数据目录互相包含");
  const clash = others.find((o) => within(p, canon(o)) || within(canon(o), p));
  return clash ? msg("和媒体库 {path} 互相包含", { path: clash }) : null;
}

export class Scanner {
  constructor(
    private readonly db: DB,
    private readonly cacheDir: string,
  ) {}

  private get coverDir() {
    return join(this.cacheDir, "covers");
  }

  async scan(libraryId: string, opts: ScanOptions = {}): Promise<ScanResult> {
    const started = Date.now();
    const lib = this.db.select().from(libraries).where(eq(libraries.id, libraryId)).get();
    if (!lib) throw new Error(`media library ${libraryId} not found`);
    const stats: ScanStats = { works: 0, files: 0, added: 0, moved: 0, modified: 0, removed: 0, probed: 0, ms: 0 };
    const finish = (status: LibraryRow["status"], message: Msg | null): ScanResult => {
      stats.ms = Date.now() - started;
      this.db.update(libraries).set({ status, statusMessage: message?.encode() ?? null, lastScanAt: Date.now(), lastScan: stats }).where(eq(libraries.id, lib.id)).run();
      return { ...stats, status, message };
    };

    this.db.update(libraries).set({ status: "scanning" }).where(eq(libraries.id, lib.id)).run();
    opts.onProgress?.({ phase: "walk", done: 0, total: 0 });
    try {
      return await this.run(lib, opts, stats, finish);
    } catch (e) {
      // 出错也要把状态改掉，否则后台一直显示「扫描中」
      finish("error", msg("扫描出错：{error}", { error: (e as Error).message }));
      throw e;
    }
  }

  /** 媒体库在扫描途中被删除了：之后什么都不写（否则会把作品写回一个不存在的媒体库） */
  private removed(db: DB, libraryId: string): boolean {
    return !db.select({ id: libraries.id }).from(libraries).where(eq(libraries.id, libraryId)).get();
  }

  private async run(
    lib: LibraryRow,
    opts: ScanOptions,
    stats: ScanStats,
    finish: (status: LibraryRow["status"], message: Msg | null) => ScanResult,
  ): Promise<ScanResult> {
    const aborted = (): ScanResult => ({ ...stats, status: "idle", message: msg("媒体库已删除，扫描中止") });

    // ── 1. 遍历 ──
    const walked = await walk(lib.path);
    if ("offline" in walked) return finish("offline", walked.offline);
    const entries = walked.entries;
    const allRows = this.db.select().from(libraryFiles).all();
    const mine = allRows.filter((r) => r.libraryId === lib.id);
    const liveCount = mine.filter((r) => r.missingSince == null).length;
    // 整个目录空了多半是磁盘没挂上：先不动，等管理员确认（held 状态，后台有「确认移除」）
    if (entries.length === 0 && liveCount > 0 && !opts.confirmDeletions) {
      return finish("held", msg("目录是空的（可能是磁盘没挂上或权限变了），确认后才会删除"));
    }

    // ── 2. 认领 id ──
    const present = entries.filter((e) => mediaType(e.rel) !== "image");
    const claims = this.claim(lib, present, mine, allRows, stats);
    const claimedIds = new Set([...claims.values()].map((c) => c.id));
    const vanished = mine.filter((r) => !claimedIds.has(r.id) && r.missingSince == null);
    stats.removed = vanished.length;
    if (!opts.confirmDeletions && vanished.length > HOLD_MIN_FILES && vanished.length > liveCount * HOLD_RATIO) {
      return finish("held", msg("有 {missing} 个文件不见了（共 {total} 个），确认后才会删除", { missing: vanished.length, total: liveCount }));
    }

    // ── 3. 分作品、分集，分配 id ──
    const units = this.buildUnits(lib, entries, claims);

    // ── 4. 写库 ──
    const now = Date.now();
    const cachedMeta = (rel: string) => {
      const c = claims.get(rel);
      return !c || c.changed || opts.reprobe ? null : metadataOf(c.prev);
    };
    const written = this.db.transaction((tx) => {
      const db = tx as unknown as DB;
      if (this.removed(db, lib.id)) return false;
      const presentPaths = new Set(present.map((e) => e.rel));
      // 路径被另一个文件占用了（原文件被替换）：旧记录让位
      for (const r of mine) if (presentPaths.has(r.relPath) && !claimedIds.has(r.id)) db.delete(libraryFiles).where(eq(libraryFiles.id, r.id)).run();
      for (const u of units) {
        for (const [inner, e] of u.files) {
          const id = u.assetIds.get(inner);
          if (!id) continue;
          const c = claims.get(e.rel)!;
          const row = {
            libraryId: lib.id,
            relPath: e.rel,
            size: e.size,
            mtimeMs: e.mtimeMs,
            devIno: e.devIno,
            workId: u.workId,
            episodeId: u.episodeIds.get(u.plan.episodes.find((ep) => ep.assets.some((a) => a.path === inner))!.key)!,
            missingSince: null,
            ...(c.changed || opts.reprobe ? { probedAt: null } : {}),
          };
          if (!c.prev) db.insert(libraryFiles).values({ id, ...row }).run();
          else if (c.prev.libraryId !== lib.id || differs(c.prev, row)) db.update(libraryFiles).set(row).where(eq(libraryFiles.id, id)).run();
        }
      }
      for (const r of vanished) db.update(libraryFiles).set({ missingSince: now }).where(eq(libraryFiles.id, r.id)).run();
      db.delete(libraryFiles).where(and(eq(libraryFiles.libraryId, lib.id), lt(libraryFiles.missingSince, now - MISSING_RETENTION_MS))).run();

      const keep = new Set(units.map((u) => u.workId));
      // 集或资源被别的作品认领走的原作品：它自己的 writeUnit 看不出变化（按作品查已经查不到），单独刷新 updatedAt，
      // 客户端按 updatedAt 增量同步，才会把挪走的集从缓存里去掉
      const losers = new Set<string>();
      for (const u of units) this.writeUnit(db, lib, u, cachedMeta, now, losers);
      for (const id of losers) db.update(works).set({ updatedAt: now }).where(eq(works.id, id)).run();
      // 这个媒体库里不再有文件的作品：连同集和资源软删除
      const gone = db.select({ id: works.id }).from(works).where(and(eq(works.libraryId, lib.id), isNull(works.deletedAt))).all();
      for (const w of gone) if (!keep.has(w.id)) softDeleteWork(db, w.id, now);
      // 从其他媒体库移过来的文件：原来的作品可能空了
      for (const c of claims.values()) {
        if (c.prev && c.prev.libraryId !== lib.id && c.prev.workId && !keep.has(c.prev.workId)) pruneWork(db, c.prev.workId, now);
      }
      return true;
    });
    if (!written) return aborted();
    stats.works = units.length;
    stats.files = present.length;

    // ── 5. 元数据 ──
    const ffmpeg = process.env.TINGVIA_FFMPEG || Bun.which("ffmpeg");
    const pending = units.filter((u) =>
      this.needsProbe(u, claims, opts.reprobe ?? false).length > 0 ||
      this.coverToExtract(u, claims) != null ||
      (ffmpeg && this.needsVideoCover(u, claims)),
    );
    let done = 0;
    opts.onProgress?.({ phase: "metadata", done, total: pending.length });
    await runLimited(pending, METADATA_CONCURRENCY, async (u) => {
      if (this.removed(this.db, lib.id)) return;
      const probed = await this.probeUnit(lib, u, claims, opts.reprobe ?? false, ffmpeg);
      stats.probed += probed;
      opts.onProgress?.({ phase: "metadata", done: ++done, total: pending.length });
    });
    if (this.removed(this.db, lib.id)) return aborted();

    return finish("idle", null);
  }

  // ───────────── 认领资源 id ─────────────

  private claim(lib: LibraryRow, present: Entry[], mine: FileRow[], allRows: FileRow[], stats: ScanStats): Map<string, Claim> {
    const presentPaths = new Set(present.map((e) => e.rel));
    const byPath = new Map(mine.map((r) => [r.relPath, r]));
    // 候选：本媒体库里不见了的文件（含 30 天内消失的），以及其他媒体库里原文件确实不在了的记录（跨媒体库移动）
    const roots = new Map(this.db.select({ id: libraries.id, path: libraries.path }).from(libraries).all().map((l) => [l.id, l.path]));
    const candidates = allRows.filter((r) => (r.libraryId === lib.id ? !presentPaths.has(r.relPath) : true));
    const index = (key: (r: FileRow) => string | null) => {
      const m = new Map<string, FileRow[]>();
      for (const r of candidates) {
        const k = key(r);
        if (k) m.set(k, [...(m.get(k) ?? []), r]);
      }
      return m;
    };
    const byInode = index((r) => (r.devIno ? `${r.devIno}|${r.size}` : null));
    const bySizeMtime = index((r) => `${r.size}|${r.mtimeMs}`);
    const bySizeName = index((r) => `${r.size}|${basename(r.relPath)}`);
    const taken = new Set<string>();
    // 其他媒体库的根目录读不到或是空的（多半是磁盘没挂上）：它的文件「不在」不代表被移走了，不能认领，
    // 否则那个媒体库的作品会被删掉，挂回来后文件换了新 id、进度接不上。每个媒体库只看一次
    const online = new Map<string, boolean>();
    const rootOnline = (root: string) => {
      let ok = online.get(root);
      if (ok === undefined) {
        try {
          ok = readdirSync(root).length > 0;
        } catch {
          ok = false;
        }
        online.set(root, ok);
      }
      return ok;
    };
    const available = (r: FileRow) => {
      if (taken.has(r.id)) return false;
      if (r.libraryId === lib.id) return true;
      const root = roots.get(r.libraryId);
      return !root || (rootOnline(root) && !existsSync(join(root, r.relPath)));
    };
    const pick = (m: Map<string, FileRow[]>, key: string, preferName?: string) => {
      const hits = (m.get(key) ?? []).filter(available);
      const hit = hits.find((r) => basename(r.relPath) === preferName) ?? hits[0] ?? null;
      if (hit) taken.add(hit.id);
      return hit;
    };

    const claims = new Map<string, Claim>();
    for (const e of present) {
      const known = byPath.get(e.rel);
      const changed = (r: FileRow) => r.size !== e.size || r.mtimeMs !== e.mtimeMs;
      if (known && (known.devIno === e.devIno || known.size === e.size)) {
        taken.add(known.id);
        claims.set(e.rel, { id: known.id, prev: known, changed: changed(known) });
        if (changed(known)) stats.modified++;
        continue;
      }
      const name = basename(e.rel);
      const moved = pick(byInode, `${e.devIno}|${e.size}`) ?? pick(bySizeMtime, `${e.size}|${e.mtimeMs}`, name) ?? pick(bySizeName, `${e.size}|${name}`);
      if (moved) {
        claims.set(e.rel, { id: moved.id, prev: moved, changed: changed(moved) });
        stats.moved++;
      } else if (known) {
        // 同一路径换成了另一个文件（inode 和大小都变了）：仍算这个资源的修改
        taken.add(known.id);
        claims.set(e.rel, { id: known.id, prev: known, changed: true });
        stats.modified++;
      } else {
        claims.set(e.rel, { id: newId(), prev: null, changed: true });
        stats.added++;
      }
    }
    return claims;
  }

  // ───────────── 分作品、分配作品和集的 id ─────────────

  private buildUnits(lib: LibraryRow, entries: Entry[], claims: Map<string, Claim>): Unit[] {
    const units: Unit[] = [];
    for (const g of groupByWork(entries, lib.depth).flatMap(splitVolumes)) {
      const p = plan(g.name, [...g.files].map(([inner, e]) => ({ path: inner, size: e.size })), g.isFolder);
      if (!p) continue;
      const assetIds = new Map<string, string>();
      for (const ep of p.episodes) for (const a of ep.assets) assetIds.set(a.path, claims.get(g.files.get(a.path)!.rel)!.id);
      units.push({ ...g, plan: p, workId: "", episodeIds: new Map(), assetIds });
    }
    const prevOf = (u: Unit, inner: string) => claims.get(u.files.get(inner)!.rel)?.prev ?? null;
    const ranked = <T>(values: (T | null | undefined)[]) => {
      const votes = new Map<T, number>();
      for (const v of values) if (v != null) votes.set(v, (votes.get(v) ?? 0) + 1);
      return [...votes].sort((a, b) => b[1] - a[1]).map(([v]) => v);
    };

    // 作品：资源原来属于哪部作品，票多的先挑；投不出来就找同一路径的旧作品；再没有就新建
    const libraryWorks = this.db.select({ id: works.id, libraryId: works.libraryId, libraryPath: works.libraryPath }).from(works).where(eq(works.origin, "library")).all();
    const isLibraryWork = new Set(libraryWorks.map((w) => w.id));
    const votes = new Map(units.map((u) => [u, ranked([...u.assetIds.keys()].map((inner) => prevOf(u, inner)?.workId)).filter((id) => isLibraryWork.has(id))]));
    const support = (u: Unit) => [...u.assetIds.keys()].filter((inner) => prevOf(u, inner)?.workId === votes.get(u)![0]).length;
    // 按路径找旧作品、按合并键找旧集都先建索引：逐个 find 是平方复杂度，几万集的媒体库会把事件循环卡住几十秒
    const worksByPath = new Map<string, string[]>();
    for (const w of libraryWorks) {
      if (w.libraryId !== lib.id || w.libraryPath == null) continue;
      const list = worksByPath.get(w.libraryPath);
      if (list) list.push(w.id);
      else worksByPath.set(w.libraryPath, [w.id]);
    }
    const takenWorks = new Set<string>();
    for (const u of [...units].sort((a, b) => support(b) - support(a))) {
      const voted = votes.get(u)!.find((id) => !takenWorks.has(id));
      const byPath = voted ? undefined : worksByPath.get(u.path)?.find((id) => !takenWorks.has(id));
      u.workId = voted ?? byPath ?? newId();
      takenWorks.add(u.workId);
    }

    // 集：同理按资源投票；投不出来就找同一作品里合并键相同的旧集
    const oldEpisodes = this.db.select({ id: episodes.id, workId: episodes.workId, libraryKey: episodes.libraryKey }).from(episodes).all();
    const episodeExists = new Set(oldEpisodes.map((e) => e.id));
    const episodesByKey = new Map<string, string[]>();
    for (const e of oldEpisodes) {
      if (e.libraryKey == null) continue;
      const k = `${e.workId}\n${e.libraryKey}`;
      const list = episodesByKey.get(k);
      if (list) list.push(e.id);
      else episodesByKey.set(k, [e.id]);
    }
    const takenEpisodes = new Set<string>();
    for (const u of units) {
      for (const ep of u.plan.episodes) {
        const voted = ranked(ep.assets.map((a) => prevOf(u, a.path)?.episodeId)).find((id) => episodeExists.has(id) && !takenEpisodes.has(id));
        const byKey = voted ? undefined : episodesByKey.get(`${u.workId}\n${ep.key}`)?.find((id) => !takenEpisodes.has(id));
        const id = voted ?? byKey ?? newId();
        takenEpisodes.add(id);
        u.episodeIds.set(ep.key, id);
      }
    }
    return units;
  }

  // ───────────── 写一部作品 ─────────────

  /** 按计划写作品、集、资源；本作品里不再有的集和资源软删除。有变化时刷新作品的 updatedAt */
  private writeUnit(db: DB, lib: LibraryRow, u: Unit, metaOf: (rel: string) => MediaMetadata | null, now: number, losers: Set<string>): boolean {
    const metadata: Record<string, MediaMetadata> = {};
    for (const [inner, e] of u.files) {
      const m = metaOf(e.rel);
      if (m) metadata[inner] = m;
    }
    const p = applying(metadata, u.plan, u.isFolder);
    let changed = false;

    // 封面：文件夹里的封面图直接用（只读），否则用缓存里抽出来的内嵌封面
    let cover: { path: string; mime: string } | null = null;
    if (p.coverPath) cover = { path: join(lib.path, u.files.get(p.coverPath)!.rel), mime: detectType(p.coverPath).mime };
    else if (p.embeddedCover) cover = findCachedCover(this.coverDir, new TextDecoder().decode(p.embeddedCover));

    if (!cover) {
      const video = this.videoCoverSource(u);
      if (video && existsSync(video.path)) cover = { path: video.path, mime: "image/jpeg" };
    }

    const existing = db.select().from(works).where(eq(works.id, u.workId)).get();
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

    const keepEpisodes = new Set<string>();
    const keepAssets = new Set<string>();
    p.episodes.forEach((ep, i) => {
      const id = u.episodeIds.get(ep.key)!;
      keepEpisodes.add(id);
      const values = { workId: u.workId, index: i + 1, title: ep.title, libraryKey: ep.key };
      const row = db.select().from(episodes).where(eq(episodes.id, id)).get();
      if (row && row.workId !== u.workId) losers.add(row.workId);
      if (!row) {
        db.insert(episodes).values({ id, ...values, createdAt: now, updatedAt: now }).run();
        changed = true;
      } else if (row.deletedAt != null || differs(row, values)) {
        db.update(episodes).set({ ...values, deletedAt: null, updatedAt: now }).where(eq(episodes.id, id)).run();
        changed = true;
      }
      ep.assets.forEach((a, j) => {
        const assetId = u.assetIds.get(a.path)!;
        keepAssets.add(assetId);
        const e = u.files.get(a.path)!;
        const name = basename(a.path);
        const values = {
          episodeId: id,
          role: a.role,
          mediaType: a.mediaType,
          mimeType: detectType(name).mime,
          fileName: name,
          filePath: join(lib.path, e.rel),
          fileSize: e.size,
          duration: a.duration,
          chapters: a.chapters,
          timelineGroup: a.timelineGroup,
          sortOrder: j,
        };
        const row = db.select().from(assets).where(eq(assets.id, assetId)).get();
        if (row && row.episodeId !== id) {
          const from = db.select({ workId: episodes.workId }).from(episodes).where(eq(episodes.id, row.episodeId)).get();
          if (from && from.workId !== u.workId) losers.add(from.workId);
        }
        if (!row) {
          db.insert(assets).values({ id: assetId, ...values, createdAt: now, updatedAt: now }).run();
          changed = true;
        } else if (row.deletedAt != null || differs(row, values)) {
          db.update(assets).set({ ...values, deletedAt: null, updatedAt: now }).where(eq(assets.id, assetId)).run();
          changed = true;
        }
      });
    });

    // 本作品里不再有的集和资源
    const liveEpisodes = db.select({ id: episodes.id }).from(episodes).where(and(eq(episodes.workId, u.workId), isNull(episodes.deletedAt))).all().map((e) => e.id);
    const dropEpisodes = liveEpisodes.filter((id) => !keepEpisodes.has(id));
    const scope = [...keepEpisodes, ...dropEpisodes];
    const dropAssets = db
      .select({ id: assets.id })
      .from(assets)
      .where(and(inArray(assets.episodeId, scope), isNull(assets.deletedAt)))
      .all()
      .map((a) => a.id)
      .filter((id) => !keepAssets.has(id));
    if (dropAssets.length > 0) {
      db.update(assets).set({ deletedAt: now, updatedAt: now }).where(inArray(assets.id, dropAssets)).run();
      changed = true;
    }
    if (dropEpisodes.length > 0) {
      db.update(episodes).set({ deletedAt: now, updatedAt: now }).where(inArray(episodes.id, dropEpisodes)).run();
      changed = true;
    }
    if (changed) db.update(works).set({ updatedAt: now }).where(eq(works.id, u.workId)).run();
    return changed;
  }

  // ───────────── 元数据 ─────────────

  /** 需要读元数据的音视频（相对作品文件夹的路径） */
  private needsProbe(u: Unit, claims: Map<string, Claim>, reprobe: boolean): string[] {
    return u.plan.episodes
      .flatMap((e) => e.assets)
      .filter((a) => a.mediaType === "audio" || a.mediaType === "video")
      .map((a) => a.path)
      .filter((inner) => {
        const c = claims.get(u.files.get(inner)!.rel)!;
        return reprobe || c.changed || c.prev?.probedAt == null;
      });
  }

  /** 没有封面图、已知带内嵌封面的第一个音视频，缓存里还没抽出来：返回它（相对路径） */
  private coverToExtract(u: Unit, claims: Map<string, Claim>): string | null {
    if (u.plan.coverPath) return null;
    for (const a of u.plan.episodes.flatMap((e) => e.assets)) {
      const c = claims.get(u.files.get(a.path)!.rel)!;
      if (c.changed || !c.prev?.hasArtwork) continue;
      return findCachedCover(this.coverDir, c.id) ? null : a.path;
    }
    return null;
  }

  private videoCoverSource(u: Unit) {
    if (u.plan.coverPath) return null;
    const asset = u.plan.episodes.flatMap((e) => e.assets).find((a) => a.mediaType === "video");
    if (!asset) return null;
    const entry = u.files.get(asset.path)!;
    const id = u.assetIds.get(asset.path)!;
    const path = join(this.coverDir, `${id}-frame-${entry.size}-${entry.mtimeMs}.jpg`);
    return { entry, path };
  }

  private needsVideoCover(u: Unit, claims: Map<string, Claim>): boolean {
    const video = this.videoCoverSource(u);
    if (!video || existsSync(video.path)) return false;
    const work = this.db.select({ overrides: works.overrides }).from(works).where(eq(works.id, u.workId)).get();
    if (work?.overrides?.includes("cover")) return false;
    return !u.plan.episodes.flatMap((e) => e.assets).some((a) => {
      const c = claims.get(u.files.get(a.path)!.rel)!;
      return !c.changed && c.prev?.hasArtwork;
    });
  }

  /** 读这部作品里需要读的文件，写进缓存，再按新的元数据重写作品。返回读了几个文件 */
  private async probeUnit(lib: LibraryRow, u: Unit, claims: Map<string, Claim>, reprobe: boolean, ffmpeg: string | null): Promise<number> {
    const targets = new Set(this.needsProbe(u, claims, reprobe));
    const cover = this.coverToExtract(u, claims);
    if (cover) targets.add(cover);
    // 内嵌封面取第一个带封面的音视频（和导入规则一致）：按顺序走，遇到第一个带封面的就从它抽
    let wantCover = !u.plan.coverPath;
    const playable = u.plan.episodes.flatMap((e) => e.assets).filter((a) => a.mediaType === "audio" || a.mediaType === "video");
    for (const inner of playable.map((a) => a.path)) {
      if (!targets.has(inner)) {
        const c = claims.get(u.files.get(inner)!.rel)!;
        if (c.prev?.hasArtwork && !c.changed) wantCover = false;
        continue;
      }
      const e = u.files.get(inner)!;
      const id = u.assetIds.get(inner)!;
      const info = await readMediaInfo(join(lib.path, e.rel), { artwork: wantCover });
      if (info.artwork) {
        await mkdir(this.coverDir, { recursive: true });
        await Bun.write(join(this.coverDir, `${id}${info.artwork.mime.includes("png") ? ".png" : ".jpg"}`), info.artwork.data);
      }
      if (info.hasArtwork) wantCover = false;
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
        .where(eq(libraryFiles.id, id))
        .run();
    }
    const rows = new Map(
      this.db
        .select()
        .from(libraryFiles)
        .where(inArray(libraryFiles.id, [...u.assetIds.values()]))
        .all()
        .map((r) => [r.relPath, r]),
    );
    if (ffmpeg && wantCover && this.needsVideoCover(u, claims)) {
      const video = this.videoCoverSource(u)!;
      const data = await readVideoCover(ffmpeg, join(lib.path, video.entry.rel), rows.get(video.entry.rel)?.duration ?? null);
      if (data && !this.removed(this.db, lib.id)) {
        await mkdir(this.coverDir, { recursive: true });
        await Bun.write(video.path, data);
      }
    }
    const now = Date.now();
    this.db.transaction((tx) => {
      const db = tx as unknown as DB;
      // 读元数据要等文件 IO，期间媒体库可能被删了
      if (this.removed(db, lib.id)) return;
      this.writeUnit(db, lib, u, (rel) => metadataOf(rows.get(rel) ?? null), now, new Set());
    });
    return targets.size;
  }
}

// ───────────── 工具 ─────────────

function basename(p: string) {
  return p.slice(p.lastIndexOf("/") + 1);
}

/**
 * 按作品层级把文件分成作品：比层级深的文件归到对应的作品文件夹，不够深的文件各自是单集作品。
 * 层级 1 = 作品/，2 = 作者/作品/，≥ 3 = …/作者/系列/作品/（作品文件夹名里的卷号是系列里的第几部）
 */
function groupByWork(entries: Entry[], depth: number): Group[] {
  const groups = new Map<string, Group>();
  for (const e of entries) {
    const parts = e.rel.split("/");
    const isFolder = parts.length > depth;
    const path = isFolder ? parts.slice(0, depth).join("/") : e.rel;
    const key = `${isFolder ? "d" : "f"}:${path}`;
    let g = groups.get(key);
    if (!g) {
      const level = isFolder ? depth : parts.length;
      const name = parts[level - 1]!;
      // 层级 ≥ 3 且作品在作品那一级：上一级是系列，再上一级是作者
      const inSeries = depth >= 3 && level === depth;
      const volume = inSeries ? parseVolume(isFolder ? name : deletingExtension(name)) : null;
      g = {
        path,
        isFolder,
        name: isFolder ? (volume?.title ?? name) : name,
        authorHint: depth >= 2 ? (parts[level - (inSeries ? 3 : 2)] ?? null) : null,
        seriesName: inSeries ? parts[level - 2]! : null,
        seriesIndex: volume?.index ?? null,
        files: new Map(),
      };
      groups.set(key, g);
    }
    g.files.set(isFolder ? parts.slice(depth).join("/") : parts.at(-1)!, e);
  }
  return [...groups.values()];
}

/** 作品文件夹是系列（子文件夹都带卷号和书名）：拆成每卷一部作品。根目录的封面等文件不属于任何一卷 */
function splitVolumes(g: Group): Group[] {
  const volumes = g.isFolder ? splitSeries([...g.files].map(([path, e]) => ({ path, size: e.size }))) : null;
  if (!volumes) return [g];
  return volumes.map((v) => {
    const prefix = `${v.folder}/`;
    const files = new Map([...g.files].filter(([inner]) => inner.startsWith(prefix)).map(([inner, e]) => [inner.slice(prefix.length), e]));
    return { path: `${g.path}/${v.folder}`, isFolder: true, name: v.title, authorHint: g.authorHint, seriesName: basename(g.path), seriesIndex: v.index, files };
  });
}

/** 缓存的元数据 → 导入规则的元数据。内嵌封面只用资源 id 做标记，图片本身在 cacheDir/covers/<资源 id> */
function metadataOf(r: FileRow | null): MediaMetadata | null {
  if (!r || r.probedAt == null) return null;
  return {
    duration: r.duration,
    title: r.metaTitle,
    author: r.metaAuthor,
    album: r.metaAlbum,
    chapters: (r.chapters as Chapter[] | null) ?? [],
    artwork: r.hasArtwork ? new TextEncoder().encode(r.id) : null,
  };
}

function findCachedCover(dir: string, assetId: string): { path: string; mime: string } | null {
  for (const [ext, mime] of [[".jpg", "image/jpeg"], [".png", "image/png"]] as const) {
    const path = join(dir, `${assetId}${ext}`);
    if (existsSync(path)) return { path, mime };
  }
  return null;
}

function differs(row: Record<string, unknown>, values: Record<string, unknown>): boolean {
  return Object.entries(values).some(([k, v]) => JSON.stringify(row[k] ?? null) !== JSON.stringify(v ?? null));
}

function softDeleteWork(db: DB, workId: string, now: number) {
  const epIds = db.select({ id: episodes.id }).from(episodes).where(eq(episodes.workId, workId)).all().map((e) => e.id);
  if (epIds.length > 0) {
    db.update(assets).set({ deletedAt: now, updatedAt: now }).where(and(inArray(assets.episodeId, epIds), isNull(assets.deletedAt))).run();
    db.update(episodes).set({ deletedAt: now, updatedAt: now }).where(and(eq(episodes.workId, workId), isNull(episodes.deletedAt))).run();
  }
  db.update(works).set({ deletedAt: now, updatedAt: now }).where(and(eq(works.id, workId), isNull(works.deletedAt))).run();
}

/** 资源被别的作品认领走之后：空了的集、空了的作品软删除 */
function pruneWork(db: DB, workId: string, now: number) {
  const eps = db.select({ id: episodes.id }).from(episodes).where(and(eq(episodes.workId, workId), isNull(episodes.deletedAt))).all();
  let alive = 0;
  for (const e of eps) {
    const live = db.select({ id: assets.id }).from(assets).where(and(eq(assets.episodeId, e.id), isNull(assets.deletedAt))).get();
    if (live) alive++;
    else db.update(episodes).set({ deletedAt: now, updatedAt: now }).where(eq(episodes.id, e.id)).run();
  }
  if (alive === 0) softDeleteWork(db, workId, now);
  else db.update(works).set({ updatedAt: now }).where(eq(works.id, workId)).run();
}

/** 遍历途中被删掉、改名的文件 / 目录（readdir 之后才消失）：当作不存在，不算「读不了」 */
function vanished(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** walk 用到的文件系统调用；测试里换成会在遍历途中删文件的版本 */
export type WalkFs = { readdir: typeof readdir; stat: typeof stat };

/**
 * 遍历媒体库：只 readdir + stat。根目录不在、读不了，或有子目录 / 文件读不了（EACCES、EPERM、EIO 等），都算离线（这次不做任何改动）。
 * 列出来之后才消失的子目录、文件（ENOENT / ENOTDIR：正在整理、改名）跳过就好，下次扫描（监听会触发）再看到新的样子
 */
export async function walk(root: string, fs: WalkFs = { readdir, stat }): Promise<{ entries: Entry[] } | { offline: Msg }> {
  try {
    if (!(await fs.stat(root)).isDirectory()) return { offline: msg("不是目录") };
  } catch (error) {
    return { offline: directoryReadError(root, error) };
  }
  const entries: Entry[] = [];
  const unreadable: string[] = [];
  let rootError: Msg | undefined;
  const visit = async (rel: string) => {
    let items;
    try {
      items = await fs.readdir(rel ? join(root, rel) : root, { withFileTypes: true });
    } catch (error) {
      if (!rel) rootError = directoryReadError(root, error);
      else if (!vanished(error)) unreadable.push(rel);
      return;
    }
    for (const d of items) {
      if (isIgnored(d.name)) continue;
      const childRel = rel ? `${rel}/${d.name}` : d.name;
      // 符号链接既不是 isFile 也不是 isDirectory：不跟，避免循环和跳出媒体库
      if (d.isDirectory()) await visit(childRel);
      else if (d.isFile() && mediaType(d.name) != null) {
        try {
          const st = await fs.stat(join(root, childRel));
          entries.push({ rel: childRel, size: st.size, mtimeMs: Math.floor(st.mtimeMs), devIno: `${st.dev}:${st.ino}` });
        } catch (error) {
          if (!vanished(error)) unreadable.push(childRel);
        }
      }
    }
  };
  await visit("");
  if (rootError) return { offline: rootError };
  if (unreadable.length > 0) {
    const paths = unreadable.slice(0, 3);
    if (unreadable.length > 3) return { offline: msg("无法读取 {paths} 等 {count} 处（检查权限），这次不做改动", { paths, count: unreadable.length }) };
    return { offline: msg("无法读取 {paths}（检查权限），这次不做改动", { paths }) };
  }
  return { entries };
}

async function runLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]!);
    }),
  );
}
