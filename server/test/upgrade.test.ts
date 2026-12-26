import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { MIGRATIONS } from "../src/embedded.js";
import { loadConfig } from "../src/config";
import { createContext } from "../src/context";
import { makeEpub, SAMPLE_CHAPTERS } from "./tts-fixtures";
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

test("从 0.11（没有文档归属）升级：上传的作品启动时补上，媒体库的作品启动扫描时补上，id 不变", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tingvia-upgrade-docs-"));
  const media = join(dir, "media");
  const config = loadConfig({ TINGVIA_DATA_DIR: join(dir, "data"), TINGVIA_ADMIN_PASSWORD: "x", TINGVIA_LIBRARIES: media });
  try {
    mkdirSync(join(media, "雨夜"), { recursive: true });
    writeFileSync(join(media, "雨夜", "雨夜.epub"), makeEpub(SAMPLE_CHAPTERS));
    mkdirSync(join(dir, "data"));
    // 0.11 发布时的 4 个迁移
    const old = join(dir, "old-migrations");
    mkdirSync(join(old, "meta"), { recursive: true });
    const entries = MIGRATIONS.journal.entries.slice(0, 4);
    expect(entries.at(-1)!.tag).toStartWith("0003");
    writeFileSync(join(old, "meta/_journal.json"), JSON.stringify({ ...MIGRATIONS.journal, entries }));
    for (const e of entries) writeFileSync(join(old, `${e.tag}.sql`), MIGRATIONS.sql[e.tag]!);
    const path = join(dir, "data", "tingvia.db");
    const sqlite = new Database(path, { create: true });
    migrate(drizzle(sqlite), { migrationsFolder: old });
    const insert = (table: string, row: Record<string, string | number | null>) =>
      sqlite.query(`INSERT INTO ${table} (${Object.keys(row).map((k) => `"${k}"`).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`).run(...Object.values(row));
    const t = { created_at: 1000, updated_at: 1000 };
    const asset = (id: string, episode_id: string, file_name: string, media_type: string, role = "primary") =>
      insert("assets", { id, episode_id, role, media_type, mime_type: "x/y", file_name, file_path: `w/${id}`, file_size: 10, ...t });
    // 上传的有声书：两集 + 一集只放着全书的 PDF；第一集还带自己的讲义
    insert("works", { id: "w", title: "上传的课", ...t });
    for (const [i, id] of ["e1", "e2", "e3"].entries()) insert("episodes", { id, work_id: "w", idx: i + 1, title: id, ...t });
    asset("a1", "e1", "01.mp3", "audio");
    asset("d1", "e1", "01.pdf", "pdf", "attachment");
    asset("a2", "e2", "02.mp3", "audio");
    asset("d3", "e3", "上传的课.pdf", "pdf");
    sqlite.close();

    const boot = async () => {
      const ctx = await createContext(config, () => {});
      await ctx.libraries.scan(ctx.libraries.list()[0]!.id);
      return ctx;
    };
    const ctx = await boot();
    const raw = (ctx.db as unknown as { $client: Database }).$client;
    const rows = (work: string) => raw.query(`SELECT a.id, a.scope, a.is_book, e.role, a.role AS use FROM assets a JOIN episodes e ON e.id = a.episode_id WHERE e.work_id = ? ORDER BY a.id`).values(work);
    expect(rows("w")).toEqual([
      ["a1", "episode", 0, "item", "primary"],
      ["a2", "episode", 0, "item", "primary"],
      ["d1", "episode", 0, "item", "attachment"],
      ["d3", "work", 1, "documents", "primary"],
    ]);
    // 客户端增量同步拿得到
    expect((raw.query("SELECT updated_at AS t FROM works WHERE id = 'w'").get() as { t: number }).t).toBeGreaterThan(1000);

    // 媒体库作品：文件一直没变，标记也会在下一次扫描补上
    const lib = raw.query("SELECT id FROM works WHERE origin = 'library'").get() as { id: string };
    const before = rows(lib.id);
    expect(before.map((r) => r.slice(1))).toEqual([["work", 1, "documents", "primary"]]);
    raw.exec("UPDATE assets SET scope = 'episode', is_book = 0; UPDATE episodes SET role = 'item'");
    raw.exec(`UPDATE works SET updated_at = 1000 WHERE id = '${lib.id}'`);
    await ctx.libraries.scan(ctx.libraries.list()[0]!.id);
    expect(rows(lib.id)).toEqual(before);
    expect((raw.query("SELECT updated_at AS t FROM works WHERE id = ?").get(lib.id) as { t: number }).t).toBeGreaterThan(1000);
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
