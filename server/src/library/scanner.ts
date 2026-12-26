import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename as fileName, dirname, isAbsolute, join, resolve as resolvePath, sep } from "node:path";
import { and, eq, isNull, lt, ne, sql } from "drizzle-orm";
import type { DB } from "../db";
import { libraries, libraryFiles, works } from "../db/schema";
import { msg, type Msg } from "../i18n";
import { claimIds } from "./claim";
import { CoverCache } from "./covers";
import { metadataOf, MetadataReader } from "./metadata";
import { EMPTY_STATE, inList, loadFileRows } from "./rows";
import { isCompanion, isCore, mediaType } from "./rules";
import type { FileRow, LibraryRow, Unit } from "./types";
import { assignIds, planUnits } from "./units";
import { syncGenerated } from "../tts/attach";
import { syncPairs } from "../agents/links";
import { memo, runLimited, SLICE_MS, sliced, yieldToEventLoop } from "./util";
import { walk } from "./walk";
import { libraryRemoved, pruneWork, softDeleteWork, UnitWriter } from "./write";

export { claimIds } from "./claim";
export type { Entry } from "./types";
export { runLimited } from "./util";
export { directoryReadError, walk, type Walked, type WalkFs } from "./walk";

/**
 * 媒体库只读扫描（规则见 server/README.md「媒体库」）。这个文件管整个流程，每一步在各自的文件里：
 * walk.ts 遍历、claim.ts 认领、units.ts 分作品和定 id、rows.ts 批量读库、write.ts 写库、metadata.ts 读元数据、covers.ts 封面缓存。
 *
 * 1. 遍历目录（只 readdir + stat，不打开文件）
 * 2. 认领 id：文件还是那个文件（inode + 大小）就跟着它走，哪怕新旧路径都有人（整体顺移、互换名字）；
 *    路径没变就是原来的资源；新路径按 inode + 大小 → 大小 + mtime → 大小 + 文件名，
 *    从消失的文件（含其他媒体库的、30 天内消失的）里认领，客户端进度不丢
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

export type ScanOptions = {
  /** 确认删除（媒体库处于 held 状态时由管理员触发） */
  confirmDeletions?: boolean;
  /** 忽略缓存，重新读所有文件的元数据 */
  reprobe?: boolean;
  onProgress?: (p: ScanProgress) => void;
};

export type ScanProgress = { phase: "walk" | "metadata"; done: number; total: number };

/**
 * 存进 libraries.last_scan（JSON）；老版本存的没有后加的字段。
 * unreadable：读元数据时打不开的文件；skippedLinks：没跟的符号链接；skippedFiles：遍历时列出来却 stat 不到、类型认不出的条目
 */
export type ScanStats = { works: number; files: number; added: number; moved: number; modified: number; removed: number; probed: number; unreadable: number; skippedLinks: number; skippedFiles: number; ms: number };
/** message 是词条，响应时按请求语言生成；存进 libraries.status_message 时用 Msg.encode() */
export type ScanResult = ScanStats & { status: LibraryRow["status"]; message: Msg | null };

export function libraryNameFor(path: string): string {
  // Windows 路径用反斜杠；盘符根目录（D:\）没有文件夹名，就用路径本身
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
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
  private readonly writer: UnitWriter;

  constructor(
    private readonly db: DB,
    private readonly cacheDir: string,
    private readonly log: (message: string) => void = () => {},
  ) {
    this.writer = new UnitWriter(db);
  }

  async scan(libraryId: string, opts: ScanOptions = {}): Promise<ScanResult> {
    const started = Date.now();
    const lib = this.db.select().from(libraries).where(eq(libraries.id, libraryId)).get();
    if (!lib) throw new Error(`media library ${libraryId} not found`);
    const stats: ScanStats = { works: 0, files: 0, added: 0, moved: 0, modified: 0, removed: 0, probed: 0, unreadable: 0, skippedLinks: 0, skippedFiles: 0, ms: 0 };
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
    stats.skippedLinks = walked.skippedLinks;
    stats.skippedFiles = walked.skippedFiles;
    // 分作品、分集只看文件清单，不碰数据库：先分段算好，不占用下面那段不能停的时间
    const drafts = await planUnits(entries, lib.depth);
    const covers = await CoverCache.open(join(this.cacheDir, "covers"), this.log);

    // 从这里到「写库」的事务结束，中间不能有 await：认领结果依赖此刻的数据库，
    // 让出去的话，别的媒体库的扫描、读元数据可能把同一行改掉，再写就会把作品抢回来或写重
    const mine = loadFileRows(this.db, eq(libraryFiles.libraryId, lib.id));
    const liveCount = mine.filter((r) => r.missingSince == null).length;
    // 整个目录空了多半是磁盘没挂上：先不动，等管理员确认（held 状态，后台有「确认移除」）
    // 只剩几个 txt、字幕也一样：挂载点里可能留着一份「说明.txt」
    const onlyCompanions = entries.every((e) => isCompanion(mediaType(e.rel)));
    const hadMedia = mine.some((r) => r.missingSince == null && isCore(mediaType(r.relPath)));
    if (((entries.length === 0 && liveCount > 0) || (onlyCompanions && hadMedia)) && !opts.confirmDeletions) {
      return finish("held", msg("目录是空的（可能是磁盘没挂上或权限变了），确认后才会删除"));
    }

    // ── 2. 认领 id ──
    // 只管计划里用到的：忽略的 txt、字幕不进库，也不能去认领别的文件的旧记录
    const planned = new Set(drafts.flatMap((d) => d.plan.episodes.flatMap((ep) => ep.assets.map((a) => d.files.get(a.path)!))));
    const present = entries.filter((e) => planned.has(e));
    const claimed = claimIds({ present, mine, foreign: (sizes) => this.foreignRows(lib.id, sizes) });
    const claims = claimed.claims;
    stats.added = claimed.added;
    stats.moved = claimed.moved;
    stats.modified = claimed.modified;
    const claimedIds = new Set([...claims.values()].map((c) => c.id));
    const vanished = mine.filter((r) => !claimedIds.has(r.id) && r.missingSince == null);
    stats.removed = vanished.length;
    if (!opts.confirmDeletions && vanished.length > HOLD_MIN_FILES && vanished.length > liveCount * HOLD_RATIO) {
      return finish("held", msg("有 {missing} 个文件不见了（共 {total} 个），确认后才会删除", { missing: vanished.length, total: liveCount }));
    }

    // ── 3. 分配作品和集的 id ──
    const { units, state } = assignIds(this.db, lib, drafts, claims);

    // ── 4. 写库 ──
    const reprobe = opts.reprobe ?? false;
    // 要重读的文件先用着旧的元数据，读到新的再换：清空的话，读完之前（或磁盘掉线读不了时）时长、章节、封面都没了
    const cachedMeta = (rel: string) => metadataOf(claims.get(rel)?.prev ?? null);
    // 全新的作品（作品、集、资源的 id 都是刚生成的）和库里已有的数据没有关系，放到后面分批写；
    // 其余的连同删除必须在一个事务里：认领时占用、让出的路径和 id 互相牵连，只写一半就乱了
    const fresh = units.filter((u) => u.fresh);
    const known = units.filter((u) => !u.fresh);
    const now = Date.now();
    const written = this.db.transaction((tx) => {
      const db = tx as unknown as DB;
      if (libraryRemoved(db, lib.id)) return false;
      const presentPaths = new Set(present.map((e) => e.rel));
      // 路径被另一个文件占用了（原文件被替换）、自己又没被认领走：旧记录让位
      const evicted = mine.filter((r) => presentPaths.has(r.relPath) && !claimedIds.has(r.id)).map((r) => r.id);
      if (evicted.length > 0) db.delete(libraryFiles).where(inList(libraryFiles.id, evicted)).run();
      // 换了路径、原路径又给了别的文件（顺移、互换名字）：先挪到不会和任何文件重名的临时路径（相对路径不会以 / 开头），
      // 否则逐行更新时会撞上 (library_id, rel_path) 唯一索引
      const parked = [...claims].filter(([rel, c]) => c.prev?.libraryId === lib.id && c.prev.relPath !== rel && presentPaths.has(c.prev.relPath)).map(([, c]) => c.id);
      if (parked.length > 0) db.update(libraryFiles).set({ relPath: sql`'//' || ${libraryFiles.id}` }).where(inList(libraryFiles.id, parked)).run();
      for (const u of known) this.writer.writeFileRows(lib, u, claims, reprobe);
      if (vanished.length > 0) db.update(libraryFiles).set({ missingSince: now }).where(inList(libraryFiles.id, vanished.map((r) => r.id))).run();
      db.delete(libraryFiles).where(and(eq(libraryFiles.libraryId, lib.id), lt(libraryFiles.missingSince, now - MISSING_RETENTION_MS))).run();

      const keep = new Set(units.map((u) => u.workId));
      // 集或资源被别的作品认领走的原作品：它自己的 writeUnit 看不出变化（按作品查已经查不到），单独刷新 updatedAt，
      // 客户端按 updatedAt 增量同步，才会把挪走的集从缓存里去掉
      const losers = new Set<string>();
      for (const u of known) this.writer.writeUnit(db, lib, u, state, cachedMeta, covers, now, losers);
      for (const id of losers) db.update(works).set({ updatedAt: now }).where(eq(works.id, id)).run();
      // 这个媒体库里不再有文件的作品：连同集和资源软删除
      const gone = db.select({ id: works.id }).from(works).where(and(eq(works.libraryId, lib.id), isNull(works.deletedAt))).all();
      for (const w of gone) if (!keep.has(w.id)) softDeleteWork(db, w.id, now);
      // 从其他媒体库移过来的文件：原来的作品可能空了
      const emptied = new Set<string>();
      for (const c of claims.values()) {
        if (c.prev && c.prev.libraryId !== lib.id && c.prev.workId && !keep.has(c.prev.workId)) emptied.add(c.prev.workId);
      }
      for (const id of emptied) pruneWork(db, id, now);
      // 转好的有声书跟着它的文档走（文档消失 → 一起删除；文档回来 / 换了作品 → 跟过去）
      syncGenerated(db, now);
      syncPairs(db, now);
      return true;
    });
    if (!written) return aborted();
    // 全新的作品分批提交，批与批之间让出事件循环。安全的理由：
    // - 这些 id 是刚生成的，别处不可能有；它们的路径只有这个媒体库的扫描会写，而同一个媒体库的扫描排队串行
    // - 一部作品的文件记录、集、资源总在同一批里，中途退出时已写的都是完整的作品，没写的下次扫描当新文件加上
    // - 每批重新确认媒体库还在；updatedAt 用提交那一刻的时间，两批之间同步过的客户端下次才不会漏掉后面的作品
    for (let i = 0; i < fresh.length; ) {
      await yieldToEventLoop();
      const alive = this.db.transaction((tx) => {
        const db = tx as unknown as DB;
        if (libraryRemoved(db, lib.id)) return false;
        const at = Date.now();
        do {
          const u = fresh[i++]!;
          this.writer.writeFileRows(lib, u, claims, reprobe);
          this.writer.writeUnit(db, lib, u, EMPTY_STATE, cachedMeta, covers, at, new Set());
        } while (i < fresh.length && Date.now() - at < SLICE_MS);
        return true;
      });
      if (!alive) return aborted();
    }
    stats.works = units.length;
    stats.files = present.length;

    // ── 5. 元数据 ──
    const ffmpeg = process.env.TINGVIA_FFMPEG || Bun.which("ffmpeg");
    const reader = new MetadataReader(this.db, this.writer, claims, covers, reprobe, ffmpeg);
    const pending: Unit[] = [];
    await sliced(units, (u) => {
      if (reader.needed(u)) pending.push(u);
    });
    let done = 0;
    let offline: Msg | null = null;
    opts.onProgress?.({ phase: "metadata", done, total: pending.length });
    await runLimited(pending, METADATA_CONCURRENCY, async (u) => {
      if (offline || libraryRemoved(this.db, lib.id)) return;
      const probed = await reader.probeUnit(lib, u, walked.dev);
      stats.probed += probed.read;
      stats.unreadable += probed.unreadable;
      if (probed.offline) offline = probed.offline;
      else opts.onProgress?.({ phase: "metadata", done: ++done, total: pending.length });
    });
    if (libraryRemoved(this.db, lib.id)) return aborted();
    if (offline) return finish("offline", offline);

    await covers.removeOrphans(this.db);
    return finish("idle", stats.unreadable > 0 ? msg("有 {count} 个文件读不了（检查权限和磁盘），下次扫描会再试", { count: stats.unreadable }) : null);
  }

  /**
   * 其他媒体库里可能是移过来的文件（大小对得上）：原文件确实不在了才能认领。
   * 它的根目录读不到或是空的（多半是磁盘没挂上）时，「不在」不代表被移走了，不能认领，
   * 否则那个媒体库的作品会被删掉，挂回来后文件换了新 id、进度接不上。每个媒体库、每个文件只看一次
   */
  private foreignRows(libraryId: string, sizes: number[]) {
    const rows = loadFileRows(this.db, and(ne(libraryFiles.libraryId, libraryId), inList(libraryFiles.size, sizes)));
    const roots = new Map(this.db.select({ id: libraries.id, path: libraries.path }).from(libraries).all().map((l) => [l.id, l.path]));
    const online = memo((root: string) => {
      try {
        return readdirSync(root).length > 0;
      } catch {
        return false;
      }
    });
    const available = memo((r: FileRow) => {
      const root = roots.get(r.libraryId);
      return !root || (online(root) && !existsSync(join(root, r.relPath)));
    });
    return { rows, available };
  }
}
