import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
 */
function backupBeforeMigrating(sqlite: Database, path: string) {
  const hasTable = sqlite.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'").get();
  if (!hasTable) return;
  const applied = (sqlite.query("SELECT COUNT(*) AS n FROM __drizzle_migrations").get() as { n: number }).n;
  const entries = MIGRATIONS.journal.entries;
  if (applied === 0 || applied >= entries.length) return;
  const target = `${path}.before-${entries[applied]!.tag}`;
  if (existsSync(target)) return;
  sqlite.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  console.log(`[tingvia] Database backed up to ${target} before upgrading`);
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
