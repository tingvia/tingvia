import { Database } from "bun:sqlite";
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { drizzle, type BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "./schema";
import { MIGRATIONS } from "../embedded.js";

export type DB = BunSQLiteDatabase<typeof schema>;

/**
 * 迁移文件嵌在代码里（单文件二进制里没有 drizzle/ 目录），启动时写到数据目录下的 .migrations 再交给 drizzle 的迁移器。
 * 开发和编译后走同一条路径。
 */
function writeMigrations(dbPath: string): string {
  const dir = join(dbPath === ":memory:" ? mkdtempDir() : dirname(dbPath), ".migrations");
  mkdirSync(join(dir, "meta"), { recursive: true });
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify(MIGRATIONS.journal));
  for (const e of MIGRATIONS.journal.entries) {
    const sql = MIGRATIONS.sql[e.tag];
    if (sql == null) throw new Error(`migration ${e.tag} is not embedded (src/embedded.js)`);
    writeFileSync(join(dir, `${e.tag}.sql`), sql);
  }
  return dir;
}

function mkdtempDir(): string {
  const dir = join(tmpdir(), `tingvia-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function openDatabase(path: string): DB {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const sqlite = new Database(path, { create: true });
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const db = drizzle(sqlite, { schema });
  if (path !== ":memory:") backupBeforeMigrating(sqlite, path);
  migrate(db, { migrationsFolder: writeMigrations(path) });
  return db;
}

/**
 * 升级到有新迁移的版本时，先把旧库完整拷一份（`tingvia.db.before-<迁移名>`），迁移出问题可以换回旧版本 + 旧库。
 * 新装的库（还没有迁移记录）不用备份。
 *
 * 先写成 `.tmp` 再改名：中途断电、磁盘满留下的半截文件不会被当成备份。以前的备份不覆盖（换回旧库、用了一阵再升级时，
 * 两份内容不同，都可能要用），新的一份名字后面加时间；内容一模一样就不留第二份，免得迁移失败反复重启时把磁盘写满。
 */
function backupBeforeMigrating(sqlite: Database, path: string) {
  removeUnfinishedBackups(path);
  const hasTable = sqlite.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'").get();
  if (!hasTable) return;
  const applied = (sqlite.query("SELECT COUNT(*) AS n FROM __drizzle_migrations").get() as { n: number }).n;
  const entries = MIGRATIONS.journal.entries;
  if (applied === 0 || applied >= entries.length) return;
  const first = `${path}.before-${entries[applied]!.tag}`;
  const tmp = `${first}.tmp`;
  try {
    sqlite.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
    // VACUUM INTO 不保证落盘；改名之前先刷，断电后才不会留下名字对、内容空的备份
    const fd = openSync(tmp, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const dir = dirname(path);
    const previous = readdirSync(dir).filter((n) => n === basename(first) || n.startsWith(`${basename(first)}.2`));
    if (previous.some((n) => sameContent(join(dir, n), tmp))) {
      rmSync(tmp);
      return;
    }
    const target = previous.length === 0 ? first : `${first}.${new Date().toISOString().replace(/[-:.]/g, "")}`;
    renameSync(tmp, target);
    console.log(`[tingvia] Database backed up to ${target} before upgrading`);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/** 上次没写完的备份（只认 `<库文件名>.before-<迁移名>.tmp` 和 SQLite 给它建的日志） */
function removeUnfinishedBackups(path: string) {
  const dir = dirname(path);
  const prefix = `${basename(path)}.before-`;
  for (const name of readdirSync(dir)) {
    if (name.startsWith(prefix) && /^\d{4}_\w+\.tmp(-journal|-wal|-shm)?$/.test(name.slice(prefix.length))) rmSync(join(dir, name), { force: true });
  }
}

function sameContent(a: string, b: string): boolean {
  if (statSync(a).size !== statSync(b).size) return false;
  const [fa, fb] = [openSync(a, "r"), openSync(b, "r")];
  try {
    const [x, y] = [Buffer.alloc(1 << 20), Buffer.alloc(1 << 20)];
    for (;;) {
      const [n, m] = [readSync(fa, x), readSync(fb, y)];
      if (n !== m || !x.subarray(0, n).equals(y.subarray(0, m))) return false;
      if (n === 0) return true;
    }
  } finally {
    closeSync(fa);
    closeSync(fb);
  }
}

export function getSetting(db: DB, key: string): string | undefined {
  return db.select().from(schema.settings).where(eq(schema.settings.key, key)).get()?.value;
}

export function setSetting(db: DB, key: string, value: string): void {
  db.insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
    .run();
}

export function deleteSetting(db: DB, key: string): void {
  db.delete(schema.settings).where(eq(schema.settings.key, key)).run();
}
