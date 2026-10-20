import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { MIGRATIONS } from "../src/embedded.js";
import { getSetting, openDatabase } from "../src/db";

// 从只有第一个迁移的老库升级：数据还在、迁移跑完、升级前留了备份

test("老版本的库升级：先备份，数据保留", () => {
  const dir = mkdtempSync(join(tmpdir(), "tingvia-upgrade-"));
  try {
    const first = MIGRATIONS.journal.entries[0]!;
    const old = join(dir, "old-migrations");
    mkdirSync(join(old, "meta"), { recursive: true });
    writeFileSync(join(old, "meta/_journal.json"), JSON.stringify({ ...MIGRATIONS.journal, entries: [first] }));
    writeFileSync(join(old, `${first.tag}.sql`), MIGRATIONS.sql[first.tag]!);

    const path = join(dir, "tingvia.db");
    const sqlite = new Database(path, { create: true });
    migrate(drizzle(sqlite), { migrationsFolder: old });
    sqlite.exec("INSERT INTO settings (key, value) VALUES ('serverId', 'keep-me')");
    sqlite.close();

    const db = openDatabase(path);
    expect(getSetting(db, "serverId")).toBe("keep-me");
    const backup = `${path}.before-${MIGRATIONS.journal.entries[1]!.tag}`;
    expect(existsSync(backup)).toBe(true);
    const copy = new Database(backup, { readonly: true });
    expect(copy.query("SELECT COUNT(*) AS n FROM __drizzle_migrations").get()).toEqual({ n: 1 });
    copy.close();

    // 已经是最新：再打开不会再备份
    rmSync(backup);
    openDatabase(path);
    expect(existsSync(backup)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
