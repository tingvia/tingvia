import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

describe("备份文件", () => {
  let dir: string;
  let path: string;
  const tag = MIGRATIONS.journal.entries[1]!.tag;
  const backups = () => readdirSync(dir).filter((n) => n.includes(".before-")).sort();

  /** 停在第一个迁移的老库；换回旧库再升级时内容不同 */
  function oldDatabase(serverId: string) {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
    const first = MIGRATIONS.journal.entries[0]!;
    const old = join(dir, "old-migrations");
    mkdirSync(join(old, "meta"), { recursive: true });
    writeFileSync(join(old, "meta/_journal.json"), JSON.stringify({ ...MIGRATIONS.journal, entries: [first] }));
    writeFileSync(join(old, `${first.tag}.sql`), MIGRATIONS.sql[first.tag]!);
    const sqlite = new Database(path, { create: true });
    migrate(drizzle(sqlite), { migrationsFolder: old });
    sqlite.query("INSERT INTO settings (key, value) VALUES ('serverId', ?)").run(serverId);
    sqlite.close();
  }
  const serverIdIn = (file: string) => {
    const copy = new Database(join(dir, file), { readonly: true });
    try {
      return (copy.query("SELECT value FROM settings WHERE key = 'serverId'").get() as { value: string }).value;
    } finally {
      copy.close();
    }
  };

  const upgrade = () => (openDatabase(path) as unknown as { $client: Database }).$client.close();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tingvia-backup-"));
    path = join(dir, "tingvia.db");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("已有旧备份：不覆盖，另存一份带时间的", () => {
    oldDatabase("第一次");
    upgrade();
    oldDatabase("换回旧版用了一阵");
    upgrade();
    const names = backups();
    expect(names).toHaveLength(2);
    expect(names[0]).toBe(`tingvia.db.before-${tag}`);
    expect(names[1]).toMatch(new RegExp(`^tingvia\\.db\\.before-${tag}\\.\\d{8}T\\d{9}Z$`));
    expect(names.map(serverIdIn)).toEqual(["第一次", "换回旧版用了一阵"]);
  });

  test("内容一样（迁移失败反复重启）：不会越存越多", () => {
    oldDatabase("a");
    const saved = join(dir, "saved");
    copyFileSync(path, saved);
    upgrade();
    for (let i = 0; i < 2; i++) {
      for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
      copyFileSync(saved, path);
      upgrade();
    }
    expect(backups()).toEqual([`tingvia.db.before-${tag}`]);
  });

  test("没写完的临时备份清掉，不会被当成备份；别的文件不动", () => {
    oldDatabase("a");
    writeFileSync(`${path}.before-${tag}.tmp`, "写到一半");
    writeFileSync(`${path}.before-我自己存的.tmp`, "留着");
    upgrade();
    expect(backups()).toEqual([`tingvia.db.before-${tag}`, "tingvia.db.before-我自己存的.tmp"]);
    expect(serverIdIn(`tingvia.db.before-${tag}`)).toBe("a");
  });

  test("备份写不了：不升级，不留半截文件", () => {
    oldDatabase("a");
    // 占住临时文件的名字：目录清不掉（不递归删），VACUUM INTO 也写不进去
    mkdirSync(`${path}.before-${tag}.tmp`);
    writeFileSync(`${path}.before-${tag}.tmp/x`, "");
    const before = readFileSync(path);
    expect(upgrade).toThrow();
    expect(existsSync(`${path}.before-${tag}`)).toBe(false);
    expect(readFileSync(path).length).toBe(before.length);
  });
});
