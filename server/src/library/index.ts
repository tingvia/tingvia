import { existsSync, opendirSync, readFileSync, statSync, unlinkSync, watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import { getSetting, setSetting, type DB } from "../db";
import { assets, episodes, libraries, libraryFiles, works } from "../db/schema";
import { newId } from "../lib/crypto";
import { msg, Msg } from "../i18n";
import { defaultLibraryPaths } from "./default";
import { isIgnored } from "./rules";

/** setInterval / setTimeout 的上限（2^31-1 毫秒），超过会溢出成 1 毫秒 */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** 一直有变化（正在下载、拷贝一大批文件）时，最多攒这么久也要扫一次 */
const WATCH_MAX_WAIT_MS = 5 * 60_000;
import { directoryReadError, libraryNameFor, Scanner, validateLibraryPath, type ScanOptions, type ScanProgress, type ScanResult } from "./scanner";

export type LibraryRow = typeof libraries.$inferSelect;

export type LibraryManagerOptions = {
  dataDir: string;
  cacheDir: string;
  envPaths: string[];
  /** 没有指定媒体库时第一次启动加的目录（见 config.ts） */
  defaultPath?: string | null;
  /** 文件系统监听：收到变化后等多久再扫描；null = 不监听 */
  watchDebounceMs?: number | null;
  /** 变化一直不停时最多攒多久（默认 5 分钟） */
  watchMaxWaitMs?: number;
  /** 定时全量对账（分钟），0 = 关闭 */
  scanIntervalMinutes?: number;
  log?: (msg: string) => void;
};

/** root 是挂上监听时根目录的 dev:ino；since 是还没扫的变化里最早一个的时间 */
type Watch = { watcher: FSWatcher; root: string | null; timer?: Timer; since?: number };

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
  private readonly watchers = new Map<string, Watch>();
  private readonly watchErrors = new Map<string, Msg>();
  /** 每次扫描写完库之后 */
  onScanned?: () => void;
  private interval?: Timer;
  private pendingTimer?: Timer;

  constructor(
    private readonly db: DB,
    private readonly opts: LibraryManagerOptions,
  ) {
    this.scanner = new Scanner(db, opts.cacheDir, opts.log);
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
        this.opts.log?.(`[tingvia] Ignoring library ${path}: ${err.render("en")}`);
        continue;
      }
      this.db.insert(libraries).values({ id: newId(), path, name: libraryNameFor(path), fromEnv: true, createdAt: Date.now() }).run();
    }
  }

  /**
   * 默认媒体库：只在第一次启动、还没有媒体库时加，之后就是普通媒体库，后台改了、删了都不会再加回来。
   * 例外是它到现在一个文件都没扫到过（先启动、后挂目录）：挂载变了就按现在的重新来。
   */
  syncDefault(paths: (path: string) => string[] = defaultLibraryPaths) {
    const path = this.opts.defaultPath;
    if (!path) return;
    const rows = this.list();
    const unused = rows.length === 1 && rows[0]!.path === path && !this.db.select({ id: libraryFiles.id }).from(libraryFiles).limit(1).get();
    const first = rows.length === 0 && getSetting(this.db, "defaultLibraryAdded") == null;
    setSetting(this.db, "defaultLibraryAdded", "1");
    if (!first && !unused) return;
    const wanted = paths(path);
    if (unused) {
      if (wanted.includes(path)) return;
      this.remove(rows[0]!.id);
    }
    for (const p of wanted) {
      const err = validateLibraryPath(p, this.opts.dataDir, this.list().map((l) => l.path));
      if (err) this.opts.log?.(`[tingvia] Ignoring library ${p}: ${err.render("en")}`);
      else this.db.insert(libraries).values({ id: newId(), path: p, name: libraryNameFor(p), createdAt: Date.now() }).run();
    }
  }

  /**
   * NAS 上刚授权给 Tingvia 的文件夹（群晖安装向导选的共享文件夹、飞牛「授权目录」里新加的）：
   * 套件脚本把路径一行一个写进数据目录的 pending-libraries，这里加成普通媒体库（后台可改可删），然后删掉这个文件，
   * 删掉的媒体库不会再被加回来。启动时读一次；运行中飞牛改授权不重启服务，所以 start() 之后每 15 秒看一眼。
   */
  importPending(file: string, scan = false) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return;
    }
    for (const raw of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
      if (!isAbsolute(raw)) continue;
      const path = resolve(raw);
      const result = this.addAuthorized(path);
      if (!result) continue;
      if (result instanceof Msg) this.opts.log?.(`[tingvia] Folder ${path} was not added as a library: ${result.render("en")}`);
      else {
        this.opts.log?.(`[tingvia] Added library ${path}`);
        if (scan) this.scan(result.id).catch(() => {});
      }
    }
    try {
      unlinkSync(file);
    } catch (e) {
      this.opts.log?.(`[tingvia] Couldn't delete ${file}: ${(e as Error).message}`);
    }
  }

  /** NAS 刚授权的目录加成媒体库：已经是媒体库的返回 null（不算错），其余同 add */
  addAuthorized(raw: string): Msg | LibraryRow | null {
    if (!isAbsolute(raw.trim())) return msg("需要绝对路径");
    const path = resolve(raw.trim());
    if (this.list().some((l) => l.path === path)) return null;
    return this.add({ path });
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
    const path = isAbsolute(raw) ? resolve(raw) : raw;
    const err = validateLibraryPath(path, this.opts.dataDir, this.list().map((l) => l.path)) ?? validateDepth(input.depth);
    if (err) return err;
    const readError = checkDirectory(path);
    if (readError) return readError;
    const id = newId();
    this.db
      .insert(libraries)
      .values({ id, path, name: input.name?.trim() || libraryNameFor(path), depth: input.depth ?? 1, createdAt: Date.now() })
      .run();
    this.watch(this.get(id)!);
    return this.get(id)!;
  }

  /** 更正路径时保留媒体库记录，由下一次扫描认领原有资源。 */
  update(id: string, input: { path?: string; name?: string; depth?: number; enabled?: boolean }): Msg | LibraryRow {
    const lib = this.get(id);
    if (!lib) return msg("媒体库不存在");
    const err = validateDepth(input.depth);
    if (err) return err;
    if (input.name !== undefined && !input.name.trim()) return msg("名称不能为空");
    const raw = input.path?.trim();
    const path = raw !== undefined && isAbsolute(raw) ? resolve(raw) : raw;
    const changedPath = path !== undefined && path !== lib.path;
    if (changedPath) {
      if (lib.fromEnv) return msg("请在环境变量 TINGVIA_LIBRARIES 中修改这个目录");
      if (this.isScanning(id)) return msg("扫描正在进行，请等扫描结束再修改目录");
      const pathError = validateLibraryPath(path, this.opts.dataDir, this.list().filter((l) => l.id !== id).map((l) => l.path));
      if (pathError) return pathError;
      const readError = checkDirectory(path);
      if (readError) return readError;
    }
    this.db
      .update(libraries)
      .set({
        ...(input.name !== undefined && { name: input.name.trim() }),
        ...(input.depth !== undefined && { depth: input.depth }),
        ...(input.enabled !== undefined && { enabled: input.enabled }),
        ...(changedPath && { path, status: "idle", statusMessage: null, lastScanAt: null, lastScan: null }),
      })
      .where(eq(libraries.id, id))
      .run();
    const next = this.get(id)!;
    if (changedPath) this.unwatch(id);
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
      // 扫描结束之后才到的进度不能再记：没人会清掉它，后台会一直显示「扫描中」、也改不了目录
      let running = true;
      try {
        const result = await this.scanner.scan(id, { ...opts, onProgress: (p) => void (running && this.progress.set(id, p)) });
        this.onScanned?.();
        await this.refreshWatch(id, result);
        this.opts.log?.(
          `[tingvia] Scanned ${lib.path}: ${result.status}, ${result.works} titles / ${result.files} files, added ${result.added}, moved ${result.moved}, modified ${result.modified}, removed ${result.removed}, ${result.ms} ms` +
            (result.message ? ` (${result.message.render("en")})` : ""),
        );
        return result;
      } finally {
        running = false;
        this.progress.delete(id);
      }
    });
    if (plain) this.queuedPlain.set(id, run);
    this.queues.set(id, run.catch(() => {}));
    return run;
  }

  /** 扫描所有启用的媒体库（启动时、定时） */
  async scanAll(): Promise<void> {
    await Promise.all(this.list().filter((l) => l.enabled).map((l) => this.scan(l.id).catch((e) => this.opts.log?.(`[tingvia] Scan failed for ${l.path}: ${e}`))));
  }

  /** 媒体库的作品数和文件数（后台显示） */
  counts(id: string): { works: number; files: number } {
    const w = this.db.select({ n: count() }).from(works).where(and(eq(works.libraryId, id), isNull(works.deletedAt))).get();
    const f = this.db.select({ n: count() }).from(libraryFiles).where(and(eq(libraryFiles.libraryId, id), isNull(libraryFiles.missingSince))).get();
    return { works: w?.n ?? 0, files: f?.n ?? 0 };
  }

  // ───────────── 监听与定时 ─────────────

  /** 启动监听和定时对账（服务启动时调用；测试里按需调用） */
  start(pendingFile?: string) {
    for (const lib of this.list()) if (lib.enabled) this.watch(lib);
    if (pendingFile) this.pendingTimer = setInterval(() => existsSync(pendingFile) && this.importPending(pendingFile, true), 15_000);
    const minutes = this.opts.scanIntervalMinutes ?? 0;
    // setInterval 超过 2^31-1 毫秒（约 24.8 天）会溢出成 1 毫秒，变成不停地全量扫描
    if (minutes > 0) this.interval = setInterval(() => void this.scanAll(), Math.min(minutes * 60_000, MAX_TIMER_MS));
  }

  stop() {
    for (const id of [...this.watchers.keys()]) this.unwatch(id);
    clearInterval(this.interval);
    clearInterval(this.pendingTimer);
  }

  /** 监听状态：null = 没开监听（关闭了或媒体库停用）；否则 { ok, error } */
  watchState(id: string): { ok: boolean; error: Msg | null } | null {
    if (this.watchErrors.has(id)) return { ok: false, error: this.watchErrors.get(id)! };
    return this.watchers.has(id) ? { ok: true, error: null } : null;
  }

  /**
   * 扫描后核对监听：根目录不在了、换了一块盘（掉线后重新挂载），原来的监听不会再收到事件，卸掉；目录在就重新挂上。
   * 只是某个子目录读不了的离线不动它：修好权限的那一下正要靠监听触发重扫
   */
  private async refreshWatch(id: string, result: ScanResult) {
    if (this.opts.watchDebounceMs == null) return;
    const path = this.get(id)?.path;
    if (!path) return;
    const root = await stat(path).then((st) => `${st.dev}:${st.ino}`, () => null);
    // 用等完之后的状态：途中媒体库被删除、停用、改了目录，就不能再挂上监听（不然没人会关掉它）
    const lib = this.get(id);
    if (!lib?.enabled || lib.path !== path) return;
    const current = this.watchers.get(id);
    if (current && current.root !== root) {
      this.unwatch(id);
      if (root == null && result.message) this.watchErrors.set(id, result.message);
    }
    if (root != null && !this.watchers.has(id) && (result.status === "idle" || result.status === "held")) this.watch(lib);
  }

  private watch(lib: LibraryRow) {
    const debounce = this.opts.watchDebounceMs;
    if (debounce == null || this.watchers.has(lib.id)) return;
    this.watchErrors.delete(lib.id);
    try {
      const st = statSync(lib.path);
      const root = `${st.dev}:${st.ino}`;
      const watcher = watch(lib.path, { recursive: true }, (_event, name) => {
        // 隐藏文件、NAS 系统目录（群晖生成缩略图会一直写 @eaDir）的变化不触发扫描
        if (name && isIgnored(String(name))) return;
        const entry = this.watchers.get(lib.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        // 每来一个变化就重新等，但从第一个变化算起最多等 maxWait：一直在下载的目录也能隔几分钟看到新文件
        const now = Date.now();
        entry.since ??= now;
        const wait = Math.max(0, Math.min(debounce, entry.since + (this.opts.watchMaxWaitMs ?? WATCH_MAX_WAIT_MS) - now));
        entry.timer = setTimeout(() => {
          entry.since = undefined;
          this.scan(lib.id).catch(() => {});
        }, wait);
      });
      watcher.on("error", (e) => {
        if (this.watchers.get(lib.id)?.watcher !== watcher) return;
        this.watchErrors.set(lib.id, msg("监听中断：{error}，只靠定时扫描", { error: (e as Error).message }));
        this.unwatch(lib.id, true);
      });
      this.watchers.set(lib.id, { watcher, root });
    } catch (e) {
      // 目录不在、inotify 句柄不够（ENOSPC）、文件系统不支持
      const code = (e as NodeJS.ErrnoException).code;
      const error = code === "ENOENT" || code === "EACCES" || code === "EPERM"
        ? directoryReadError(lib.path, e)
        : null;
      this.watchErrors.set(lib.id, error ?? msg("监听不可用：{error}，只靠定时扫描", { error: (e as Error).message }));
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

function checkDirectory(path: string): Msg | null {
  try {
    opendirSync(path).closeSync();
    return null;
  } catch (error) {
    return directoryReadError(path, error);
  }
}

function validateDepth(depth: number | undefined): Msg | null {
  if (depth === undefined) return null;
  return Number.isInteger(depth) && depth >= 1 && depth <= 5 ? null : msg("作品层级需为 1～5 的整数");
}
