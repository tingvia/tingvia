import { watch, type FSWatcher } from "node:fs";
import { resolve } from "node:path";
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "../db";
import { assets, episodes, libraries, libraryFiles, works } from "../db/schema";
import { newId } from "../lib/crypto";
import { msg, type Msg } from "../i18n";
import { isIgnored } from "./rules";

/** setInterval / setTimeout 的上限（2^31-1 毫秒），超过会溢出成 1 毫秒 */
const MAX_TIMER_MS = 2 ** 31 - 1;
import { libraryNameFor, Scanner, validateLibraryPath, type ScanOptions, type ScanProgress, type ScanResult } from "./scanner";

export type LibraryRow = typeof libraries.$inferSelect;

export type LibraryManagerOptions = {
  dataDir: string;
  cacheDir: string;
  envPaths: string[];
  /** 文件系统监听：收到变化后等多久再扫描；null = 不监听 */
  watchDebounceMs?: number | null;
  /** 定时全量对账（分钟），0 = 关闭 */
  scanIntervalMinutes?: number;
  log?: (msg: string) => void;
};

/**
 * 媒体库管理：环境变量里的媒体库写进数据库；同一个媒体库的扫描排队串行执行；记录扫描进度给后台看；
 * 文件系统监听（攒一会儿再扫）+ 定时全量对账（监听可能漏事件，网络挂载收不到事件）。
 */
export class LibraryManager {
  private readonly scanner: Scanner;
  private readonly queues = new Map<string, Promise<unknown>>();
  /** 排着队、还没开始的普通扫描（合并重复的触发） */
  private readonly queuedPlain = new Map<string, Promise<ScanResult>>();
  private readonly progress = new Map<string, ScanProgress>();
  private readonly watchers = new Map<string, { watcher: FSWatcher; timer?: Timer }>();
  private readonly watchErrors = new Map<string, Msg>();
  private interval?: Timer;

  constructor(
    private readonly db: DB,
    private readonly opts: LibraryManagerOptions,
  ) {
    this.scanner = new Scanner(db, opts.cacheDir);
  }

  // ───────────── 配置 ─────────────

  /** TINGVIA_LIBRARIES 里的目录：没有就加上；不再在环境变量里的，改成可以在后台删除 */
  syncEnv() {
    const env = new Set(this.opts.envPaths);
    for (const row of this.list()) {
      if (row.fromEnv && !env.has(row.path)) this.db.update(libraries).set({ fromEnv: false }).where(eq(libraries.id, row.id)).run();
    }
    for (const path of this.opts.envPaths) {
      const existing = this.list().find((l) => l.path === path);
      if (existing) {
        if (!existing.fromEnv) this.db.update(libraries).set({ fromEnv: true }).where(eq(libraries.id, existing.id)).run();
        continue;
      }
      const err = validateLibraryPath(path, this.opts.dataDir, this.list().map((l) => l.path));
      if (err) {
        this.opts.log?.(`[tingvia] 忽略媒体库 ${path}：${err.render("zh")}`);
        continue;
      }
      this.db.insert(libraries).values({ id: newId(), path, name: libraryNameFor(path), fromEnv: true, createdAt: Date.now() }).run();
    }
  }

  list(): LibraryRow[] {
    return this.db.select().from(libraries).orderBy(asc(libraries.createdAt)).all();
  }

  get(id: string): LibraryRow | undefined {
    return this.db.select().from(libraries).where(eq(libraries.id, id)).get();
  }

  /** 后台添加媒体库。返回错误信息或新媒体库 */
  add(input: { path: string; name?: string; depth?: number }): Msg | LibraryRow {
    const raw = input.path.trim();
    const path = raw.startsWith("/") ? resolve(raw) : raw;
    const err = validateLibraryPath(path, this.opts.dataDir, this.list().map((l) => l.path)) ?? validateDepth(input.depth);
    if (err) return err;
    const id = newId();
    this.db
      .insert(libraries)
      .values({ id, path, name: input.name?.trim() || libraryNameFor(path), depth: input.depth ?? 1, createdAt: Date.now() })
      .run();
    this.watch(this.get(id)!);
    return this.get(id)!;
  }

  /** 改名称、层级、启用。层级变了要重新分组（资源 id 保留） */
  update(id: string, input: { name?: string; depth?: number; enabled?: boolean }): Msg | LibraryRow {
    const lib = this.get(id);
    if (!lib) return msg("媒体库不存在");
    const err = validateDepth(input.depth);
    if (err) return err;
    if (input.name !== undefined && !input.name.trim()) return msg("名称不能为空");
    this.db
      .update(libraries)
      .set({
        ...(input.name !== undefined && { name: input.name.trim() }),
        ...(input.depth !== undefined && { depth: input.depth }),
        ...(input.enabled !== undefined && { enabled: input.enabled }),
      })
      .where(eq(libraries.id, id))
      .run();
    const next = this.get(id)!;
    if (next.enabled) this.watch(next);
    else this.unwatch(id);
    return next;
  }

  /** 删除媒体库：它的作品对客户端变成墓碑；文件记录一起删掉（再加回来就是新作品） */
  remove(id: string): Msg | null {
    const lib = this.get(id);
    if (!lib) return msg("媒体库不存在");
    if (lib.fromEnv) return msg("这个媒体库来自环境变量 TINGVIA_LIBRARIES，要删除请修改环境变量");
    this.unwatch(id);
    const now = Date.now();
    this.db.transaction((tx) => {
      // 用子查询而不是把 id 展开成参数：SQLite 单条语句最多 65535 个参数，大媒体库会直接报错
      const workIds = tx.select({ id: works.id }).from(works).where(eq(works.libraryId, id));
      const epIds = tx.select({ id: episodes.id }).from(episodes).where(inArray(episodes.workId, workIds));
      tx.update(assets).set({ deletedAt: now, updatedAt: now }).where(inArray(assets.episodeId, epIds)).run();
      tx.update(episodes).set({ deletedAt: now, updatedAt: now }).where(inArray(episodes.workId, workIds)).run();
      tx.update(works).set({ deletedAt: now, updatedAt: now, libraryId: null }).where(eq(works.libraryId, id)).run();
      tx.delete(libraryFiles).where(eq(libraryFiles.libraryId, id)).run();
      tx.delete(libraries).where(eq(libraries.id, id)).run();
    });
    return null;
  }

  // ───────────── 扫描 ─────────────

  progressOf(id: string): ScanProgress | null {
    return this.progress.get(id) ?? null;
  }

  isScanning(id: string): boolean {
    return this.progress.has(id);
  }

  /** 排队扫描：同一个媒体库同时只有一次扫描在跑 */
  scan(id: string, opts: Omit<ScanOptions, "onProgress"> = {}): Promise<ScanResult> {
    // 普通扫描已经在排队（还没开始）：它开始时会看到现在的变化，不用再排一次。
    // 网络挂载卡住时监听和定时还在不停触发，不合并的话队列会无限变长
    const plain = !opts.confirmDeletions && !opts.reprobe;
    const queued = plain ? this.queuedPlain.get(id) : undefined;
    if (queued) return queued;
    const prev = this.queues.get(id) ?? Promise.resolve();
    const run = prev.then(async () => {
      if (this.queuedPlain.get(id) === run) this.queuedPlain.delete(id);
      const lib = this.get(id);
      if (!lib) throw new Error(`media library ${id} not found`);
      this.progress.set(id, { phase: "walk", done: 0, total: 0 });
      try {
        const result = await this.scanner.scan(id, { ...opts, onProgress: (p) => this.progress.set(id, p) });
        // 目录之前不在（监听没建起来），现在回来了：补上监听
        if (result.status === "idle" && lib.enabled && !this.watchers.has(id)) this.watch(lib);
        this.opts.log?.(
          `[tingvia] 扫描 ${lib.path}：${result.status}，${result.works} 部作品 / ${result.files} 个文件，新增 ${result.added}、移动 ${result.moved}、修改 ${result.modified}、删除 ${result.removed}，${result.ms} ms` +
            (result.message ? `（${result.message.render("zh")}）` : ""),
        );
        return result;
      } finally {
        this.progress.delete(id);
      }
    });
    if (plain) this.queuedPlain.set(id, run);
    this.queues.set(id, run.catch(() => {}));
    return run;
  }

  /** 扫描所有启用的媒体库（启动时、定时） */
  async scanAll(): Promise<void> {
    await Promise.all(this.list().filter((l) => l.enabled).map((l) => this.scan(l.id).catch((e) => this.opts.log?.(`[tingvia] 扫描失败 ${l.path}：${e}`))));
  }

  /** 媒体库的作品数和文件数（后台显示） */
  counts(id: string): { works: number; files: number } {
    const w = this.db.select({ n: count() }).from(works).where(and(eq(works.libraryId, id), isNull(works.deletedAt))).get();
    const f = this.db.select({ n: count() }).from(libraryFiles).where(and(eq(libraryFiles.libraryId, id), isNull(libraryFiles.missingSince))).get();
    return { works: w?.n ?? 0, files: f?.n ?? 0 };
  }

  // ───────────── 监听与定时 ─────────────

  /** 启动监听和定时对账（服务启动时调用；测试里按需调用） */
  start() {
    for (const lib of this.list()) if (lib.enabled) this.watch(lib);
    const minutes = this.opts.scanIntervalMinutes ?? 0;
    // setInterval 超过 2^31-1 毫秒（约 24.8 天）会溢出成 1 毫秒，变成不停地全量扫描
    if (minutes > 0) this.interval = setInterval(() => void this.scanAll(), Math.min(minutes * 60_000, MAX_TIMER_MS));
  }

  stop() {
    for (const id of [...this.watchers.keys()]) this.unwatch(id);
    clearInterval(this.interval);
  }

  /** 监听状态：null = 没开监听（关闭了或媒体库停用）；否则 { ok, error } */
  watchState(id: string): { ok: boolean; error: Msg | null } | null {
    if (this.watchErrors.has(id)) return { ok: false, error: this.watchErrors.get(id)! };
    return this.watchers.has(id) ? { ok: true, error: null } : null;
  }

  private watch(lib: LibraryRow) {
    const debounce = this.opts.watchDebounceMs;
    if (debounce == null || this.watchers.has(lib.id)) return;
    this.watchErrors.delete(lib.id);
    try {
      const watcher = watch(lib.path, { recursive: true }, (_event, name) => {
        // 隐藏文件、NAS 系统目录（群晖生成缩略图会一直写 @eaDir）的变化不触发扫描
        if (name && isIgnored(String(name))) return;
        const entry = this.watchers.get(lib.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => void this.scan(lib.id).catch(() => {}), debounce);
      });
      watcher.on("error", (e) => {
        this.watchErrors.set(lib.id, msg("监听中断：{error}，只靠定时扫描", { error: (e as Error).message }));
        this.unwatch(lib.id, true);
      });
      this.watchers.set(lib.id, { watcher });
    } catch (e) {
      // 目录不在、inotify 句柄不够（ENOSPC）、文件系统不支持
      this.watchErrors.set(lib.id, msg("监听不可用：{error}，只靠定时扫描", { error: (e as Error).message }));
    }
  }

  private unwatch(id: string, keepError = false) {
    const entry = this.watchers.get(id);
    if (entry) {
      clearTimeout(entry.timer);
      entry.watcher.close();
      this.watchers.delete(id);
    }
    if (!keepError) this.watchErrors.delete(id);
  }
}

function validateDepth(depth: number | undefined): Msg | null {
  if (depth === undefined) return null;
  return Number.isInteger(depth) && depth >= 1 && depth <= 5 ? null : msg("作品层级需为 1～5 的整数");
}
