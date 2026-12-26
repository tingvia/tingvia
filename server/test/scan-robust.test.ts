import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { openDatabase, type DB } from "../src/db";
import { assets, episodes, libraries, libraryFiles, works } from "../src/db/schema";
import { LibraryManager } from "../src/library";
import { MISSING_RETENTION_MS, runLimited, Scanner, walk, type ScanProgress } from "../src/library/scanner";
import { MediaReadError, probeMedia, readMediaInfo } from "../src/media/probe";

// 扫描遇到磁盘掉线、读不了的文件、整理到一半的目录、并发的扫描时：不丢进度、不误删、不半途停下

// root 能读任何文件，权限相关的断言只在普通用户下成立
const isRoot = process.getuid?.() === 0;

let root: string;
let media: string;
let db: DB;
let logs: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tingvia-scan-"));
  media = join(root, "media");
  mkdirSync(media);
  db = openDatabase(join(root, "t.db"));
  addLibrary("L", media);
  logs = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const covers = () => join(root, "cache", "covers");
const addLibrary = (id: string, path: string) => db.insert(libraries).values({ id, path, name: id, createdAt: 1 }).run();
const scanner = () => new Scanner(db, join(root, "cache"), (m) => logs.push(m));
const scan = (opts: Parameters<Scanner["scan"]>[1] = {}, id = "L") => scanner().scan(id, opts);
const rowAt = (relPath: string) => db.select().from(libraryFiles).where(eq(libraryFiles.relPath, relPath)).get()!;
const assetAt = (relPath: string) => db.select().from(assets).where(eq(assets.id, rowAt(relPath).id)).get()!;
/** 在读元数据之前做点什么 */
const beforeMetadata = (fn: () => void) => {
  let ran = false;
  return (p: ScanProgress) => {
    if (p.phase !== "metadata" || ran) return;
    ran = true;
    fn();
  };
};

function put(rel: string, data: Uint8Array | number, base = media) {
  const path = join(base, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof data === "number" ? new Uint8Array(data).fill(rel.length % 251) : data);
}

/** 带标题、内嵌封面、时长的最小 mp3：ID3v2.3 标签 + 几十个静音帧 */
function mp3(opts: { title?: string; cover?: "image/png" | "image/jpeg"; frames?: number } = {}): Uint8Array {
  const frame = (id: string, body: Buffer) => {
    const head = Buffer.alloc(10);
    head.write(id, 0, "latin1");
    head.writeUInt32BE(body.length, 4);
    return Buffer.concat([head, body]);
  };
  const tags = Buffer.concat([
    ...(opts.title ? [frame("TIT2", Buffer.concat([Buffer.from([0]), Buffer.from(opts.title, "latin1")]))] : []),
    ...(opts.cover ? [frame("APIC", Buffer.concat([Buffer.from([0]), Buffer.from(`${opts.cover}\0`, "latin1"), Buffer.from([3, 0]), Buffer.from(`picture:${opts.cover}`)]))] : []),
  ]);
  const n = tags.length;
  const head = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
  // MPEG1 Layer3 128kbps 44.1kHz，一帧 417 字节、约 26 毫秒
  const audio = Buffer.concat(Array.from({ length: opts.frames ?? 80 }, () => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413)])));
  return new Uint8Array(Buffer.concat([head, tags, audio]));
}

describe("读不了和格式不认识是两回事", () => {
  test("readMediaInfo：格式不认识返回空，文件读不了抛 MediaReadError；上传用的 probeMedia 不抛", async () => {
    put("a.mp3", mp3({ title: "ok" }));
    put("junk.mp3", 5000);
    mkdirSync(join(media, "dir.mp3"));
    expect((await readMediaInfo(join(media, "a.mp3"))).duration).toBeGreaterThan(1);
    expect(await readMediaInfo(join(media, "junk.mp3"))).toMatchObject({ title: null, hasArtwork: false });
    const failure = (name: string) => readMediaInfo(join(media, name)).then(() => null, (e) => e);
    expect(await failure("没有.mp3")).toBeInstanceOf(MediaReadError);
    expect((await failure("没有.mp3")).code).toBe("ENOENT");
    // 打得开、读的时候才出错
    expect(await failure("dir.mp3")).toBeInstanceOf(MediaReadError);
    if (!isRoot) {
      chmodSync(join(media, "a.mp3"), 0);
      expect((await failure("a.mp3")).code).toBe("EACCES");
      chmodSync(join(media, "a.mp3"), 0o644);
    }
    expect(await probeMedia(join(media, "没有.mp3"))).toEqual({ duration: null, chapters: null });
  });

  test("读元数据时文件不见了：不算读过、旧元数据留着，报出数量，下次再读", async () => {
    put("书/01.mp3", mp3({ title: "one" }));
    put("书/02.mp3", mp3({ title: "two" }));
    await scan();
    const before = rowAt("书/02.mp3");
    expect(before.duration).toBeGreaterThan(1);

    const away = join(root, "away.mp3");
    const r = await scan({ reprobe: true, onProgress: beforeMetadata(() => renameSync(join(media, "书/02.mp3"), away)) });
    expect(r).toMatchObject({ status: "idle", probed: 1, unreadable: 1 });
    expect(r.message?.render("en")).toContain("1");
    expect(rowAt("书/02.mp3")).toMatchObject({ probedAt: null, duration: before.duration, metaTitle: "two" });
    expect(assetAt("书/02.mp3").duration).toBe(before.duration);

    renameSync(away, join(media, "书/02.mp3"));
    expect(await scan()).toMatchObject({ probed: 1, unreadable: 0, message: null });
    expect(rowAt("书/02.mp3").probedAt).not.toBeNull();
  });

  test("读元数据途中整个目录掉线：停下来报离线，什么都不删，回来后接着读", async () => {
    for (let i = 0; i < 8; i++) put(`书${i}/01.mp3`, mp3({ title: `t${i}` }));
    const r = await scan({ onProgress: beforeMetadata(() => renameSync(media, join(root, "unmounted"))) });
    expect(r).toMatchObject({ status: "offline", unreadable: 0, probed: 0 });
    expect(db.select().from(libraries).get()).toMatchObject({ status: "offline" });
    expect(db.select().from(libraryFiles).all().every((f) => f.probedAt == null && f.missingSince == null)).toBe(true);
    renameSync(join(root, "unmounted"), media);
    expect(await scan()).toMatchObject({ status: "idle", probed: 8 });
  });

  test("重新读取元数据：读到新的之前，时长和标题一直在", async () => {
    put("单集.mp3", mp3({ title: "Old" }));
    await scan();
    const duration = assetAt("单集.mp3").duration;
    let during: { title: string; duration: number | null } | undefined;
    await scan({
      reprobe: true,
      onProgress: beforeMetadata(() => (during = { title: db.select().from(works).get()!.title, duration: assetAt("单集.mp3").duration })),
    });
    expect(during).toEqual({ title: "Old", duration });
  });
});

describe("id 跟着文件走", () => {
  const ids = () => Object.fromEntries(db.select().from(libraryFiles).all().filter((r) => r.missingSince == null).map((r) => [r.relPath, [r.id, r.episodeId]]));

  test("前面插一集整体顺移：资源、集的 id 和文件记录都跟着文件", async () => {
    for (let i = 1; i <= 5; i++) put(`书/0${i}.mp3`, 1000 + i);
    await scan();
    const before = ids();
    for (let i = 5; i >= 1; i--) renameSync(join(media, `书/0${i}.mp3`), join(media, `书/0${i + 1}.mp3`));
    put("书/01.mp3", 5000);
    expect(await scan()).toMatchObject({ added: 1, moved: 5, modified: 0, removed: 0 });
    const after = ids();
    for (let i = 1; i <= 5; i++) expect(after[`书/0${i + 1}.mp3`]).toEqual(before[`书/0${i}.mp3`]!);
    expect(Object.values(before).map(String)).not.toContain(String(after["书/01.mp3"]));
    expect(assetAt("书/06.mp3")).toMatchObject({ fileName: "06.mp3", deletedAt: null });
    expect(db.select().from(episodes).all().filter((e) => e.deletedAt == null).map((e) => e.title).sort()).toEqual(["01", "02", "03", "04", "05", "06"]);
    expect(await scan()).toMatchObject({ added: 0, moved: 0, modified: 0, removed: 0 });
  });

  test("两个文件互换名字", async () => {
    put("书/甲.mp3", 1000);
    put("书/乙.mp3", 2000);
    await scan();
    const before = ids();
    renameSync(join(media, "书/甲.mp3"), join(root, "x"));
    renameSync(join(media, "书/乙.mp3"), join(media, "书/甲.mp3"));
    renameSync(join(root, "x"), join(media, "书/乙.mp3"));
    expect(await scan()).toMatchObject({ moved: 2, added: 0, removed: 0 });
    expect(ids()).toEqual({ "书/甲.mp3": before["书/乙.mp3"]!, "书/乙.mp3": before["书/甲.mp3"]! });
  });

  test("一集盖掉另一集（mv 02 01）：02 的 id 留着，被盖掉的 01 让位", async () => {
    put("书/01.mp3", 1000);
    put("书/02.mp3", 2000);
    await scan();
    const before = ids();
    renameSync(join(media, "书/02.mp3"), join(media, "书/01.mp3"));
    expect(await scan()).toMatchObject({ moved: 1, removed: 1 });
    expect(ids()).toEqual({ "书/01.mp3": before["书/02.mp3"]! });
    expect(db.select().from(assets).where(eq(assets.id, before["书/01.mp3"]![0]!)).get()?.deletedAt).not.toBeNull();
  });

  test("一部作品只搬了一部分到另一个媒体库：各是一部，反复扫描不互相抢", async () => {
    const other = join(root, "other");
    addLibrary("M", other);
    for (let i = 1; i <= 3; i++) put(`书/0${i}.mp3`, 1000 + i);
    put("书/01.mp4", 2000);
    await scan();
    const before = db.select().from(works).get()!;
    mkdirSync(join(other, "书"), { recursive: true });
    for (const n of ["01.mp4", "03.mp3"]) renameSync(join(media, "书", n), join(other, "书", n));
    const live = () => db.select().from(works).all().filter((w) => w.deletedAt == null).map((w) => [w.libraryId, w.id, db.select().from(episodes).where(eq(episodes.workId, w.id)).all().filter((e) => e.deletedAt == null).map((e) => e.title).sort().join()]).sort();
    await scan({}, "M");
    await scan();
    const settled = live();
    expect(settled).toEqual([["L", before.id, "01,02"], ["M", expect.any(String), "01,03"]]);
    for (const id of ["M", "L", "M"]) await scan({}, id);
    expect(live()).toEqual(settled);
  });

  test("读元数据途中，文件被另一个媒体库认领走：不把作品抢回来", async () => {
    const other = join(root, "other");
    mkdirSync(other);
    addLibrary("M", other);
    put("书/01.mp3", mp3({ title: "one" }));
    await scan();
    const { id } = rowAt("书/01.mp3");
    const before = db.select().from(works).get()!;
    appendFileSync(join(media, "书/01.mp3"), "x");
    await scan({
      onProgress: beforeMetadata(() => {
        // 另一个媒体库的扫描在这时完成：文件记录、作品都归它了
        db.update(libraryFiles).set({ libraryId: "M", relPath: "搬走/01.mp3" }).where(eq(libraryFiles.id, id)).run();
        db.update(works).set({ libraryId: "M", libraryPath: "搬走", title: "搬走" }).where(eq(works.id, before.id)).run();
      }),
    });
    expect(db.select().from(works).get()).toMatchObject({ id: before.id, libraryId: "M", libraryPath: "搬走", title: "搬走" });
    // 按旧位置读到的元数据也不能写进已经归别人的记录
    expect(rowAt("搬走/01.mp3").probedAt).toBeNull();
  });
});

describe("遍历", () => {
  const errno = (code: string) => Object.assign(new Error(code), { code });
  const stats = async (path: string, over: object) => Object.assign(Object.create(Object.getPrototypeOf(await stat(path))), await stat(path), over) as never;

  beforeEach(() => {
    for (const rel of ["甲/01.mp3", "甲/02.mp3", "乙/01.mp3"]) put(rel, 100);
  });

  test("遍历途中根目录换了一块盘（掉线后露出空挂载点）：算离线", async () => {
    let calls = 0;
    const result = await walk(media, { readdir, stat: (async (p: string) => (p === media && ++calls > 1 ? stats(p, { dev: 999999 }) : stat(p))) as never });
    expect(calls).toBeGreaterThan(1);
    expect("offline" in result).toBe(true);
  });

  test("遍历途中根目录不见了：算离线", async () => {
    let gone = false;
    const result = await walk(media, {
      readdir,
      stat: (async (p: string) => {
        if (p.endsWith(".mp3")) gone = true;
        if (gone) throw errno("ENOENT");
        return stat(p);
      }) as never,
    });
    expect("offline" in result).toBe(true);
  });

  test("子目录是另一块盘，遍历途中掉线、挂载点自动删掉：算离线；普通子目录删掉照常", async () => {
    const run = (dev: number | null) => {
      let gone = false;
      const inside = (p: string) => p.startsWith(join(media, "乙"));
      return walk(media, {
        readdir: (async (p: string, o: never) => {
          if (inside(p) && gone) throw errno("ENOENT");
          return readdir(p, o);
        }) as never,
        stat: (async (p: string) => {
          if (!inside(p)) return stat(p);
          if (p.endsWith(".mp3")) gone = true;
          if (gone) throw errno("ENOENT");
          return dev == null ? stat(p) : stats(p, { dev });
        }) as never,
      });
    };
    expect("offline" in (await run(4242))).toBe(true);
    const normal = await run(null);
    expect("entries" in normal && normal.entries.map((e) => e.rel).sort()).toEqual(["甲/01.mp3", "甲/02.mp3"]);
    expect(normal).toMatchObject({ skippedFiles: 1 });
  });

  test("inode 每次都不一样的文件系统：目录还在就不算离线", async () => {
    let ino = 1;
    const result = await walk(media, { readdir, stat: (async (p: string) => stats(p, { ino: ino++ })) as never });
    expect("entries" in result && result.entries.length).toBe(3);
  });

  test("跳过的符号链接计数，存进扫描统计", async () => {
    symlinkSync(join(media, "甲"), join(media, "链接的作品"));
    symlinkSync(join(media, "甲/01.mp3"), join(media, "乙/02.mp3"));
    symlinkSync(join(media, "甲/01.mp3"), join(media, ".hidden.mp3"));
    expect(await scan()).toMatchObject({ files: 3, skippedLinks: 2, skippedFiles: 0 });
    expect(db.select().from(libraries).get()!.lastScan).toMatchObject({ skippedLinks: 2, skippedFiles: 0, unreadable: 0 });
  });
});

describe("封面缓存", () => {
  const coverOf = () => db.select().from(works).get()!;

  test("封面写不进去：只记日志，扫描照常完成，下次再抽", async () => {
    put("书/01.mp3", mp3({ title: "one", cover: "image/png" }));
    mkdirSync(join(root, "cache"));
    writeFileSync(covers(), "占住目录名");
    expect(await scan()).toMatchObject({ status: "idle", probed: 1 });
    expect(logs.some((l) => l.includes("cover"))).toBe(true);
    expect(rowAt("书/01.mp3").duration).toBeGreaterThan(1);
    expect(coverOf().coverPath).toBeNull();
    rmSync(covers());
    await scan();
    expect(existsSync(coverOf().coverPath!)).toBe(true);
  });

  test("内嵌封面从 jpg 换成 png：用新的，旧文件删掉，不留临时文件", async () => {
    put("书/01.mp3", mp3({ cover: "image/jpeg" }));
    await scan();
    expect(coverOf()).toMatchObject({ coverMime: "image/jpeg" });
    put("书/01.mp3", mp3({ cover: "image/png", frames: 90 }));
    await scan();
    const id = rowAt("书/01.mp3").id;
    expect(coverOf()).toMatchObject({ coverMime: "image/png", coverPath: join(covers(), `${id}.png`) });
    expect(readdirSync(covers())).toEqual([`${id}.png`]);
    expect(readFileSync(coverOf().coverPath!, "latin1")).toBe("picture:image/png");
  });

  test("孤儿封面：资源还在 30 天保留期内的留着，过期的删；不是自己写的文件不动", async () => {
    put("书/01.mp3", mp3({ cover: "image/png" }));
    put("另一本/01.mp3", 1000);
    await scan();
    const id = rowAt("书/01.mp3").id;
    writeFileSync(join(covers(), "my-cover.jpg"), "用户放的");
    const orphan = Bun.randomUUIDv7();
    for (const name of [`${orphan}.jpg`, `${orphan}-frame-100-200.jpg`]) writeFileSync(join(covers(), name), "x");
    const [oldTmp, newTmp] = [`.${orphan}.jpg.1.tmp`, `.${id}.png.1.tmp`];
    for (const name of [oldTmp, newTmp]) writeFileSync(join(covers(), name), "x");
    utimesSync(join(covers(), oldTmp), 1, 1);

    rmSync(join(media, "书"), { recursive: true });
    await scan();
    expect(readdirSync(covers()).sort()).toEqual([newTmp, `${id}.png`, "my-cover.jpg"].sort());

    db.update(libraryFiles).set({ missingSince: Date.now() - MISSING_RETENTION_MS - 1000 }).where(eq(libraryFiles.id, id)).run();
    await scan(); // 这次清掉过期的记录
    expect(readdirSync(covers()).sort()).toEqual([newTmp, "my-cover.jpg"].sort());
  });
});

test("没有章节的资源（讲义、还没读元数据的音频）重扫不刷新作品，库里存的是 NULL 不是文字 null", async () => {
  put("课/01.pdf", 10);
  put("课/02.mp3", 5000);
  await scan();
  const before = db.select().from(works).all();
  await Bun.sleep(5);
  await scan();
  expect(db.select().from(works).all()).toEqual(before);
  expect((db as unknown as { $client: import("bun:sqlite").Database }).$client.query("SELECT count(*) AS n FROM assets WHERE chapters IS NULL").get()).toEqual({ n: 2 });
});

describe("并发与收尾", () => {
  test("runLimited：一个出错后不再派新的，等手上的收尾了再抛", async () => {
    const started: number[] = [];
    let running = 0;
    const run = runLimited([0, 1, 2, 3, 4, 5], 2, async (i) => {
      started.push(i);
      running++;
      await Bun.sleep(i === 0 ? 5 : 40);
      running--;
      if (i === 0) throw new Error("坏了");
    });
    expect(await run.then(() => null, (e) => e.message)).toBe("坏了");
    expect(running).toBe(0);
    await Bun.sleep(60);
    expect(started).toEqual([0, 1]);
  });

  test("扫描结束后才到的进度不算：不会一直显示「扫描中」", async () => {
    const manager = new LibraryManager(db, { dataDir: root, cacheDir: join(root, "cache"), envPaths: [] });
    (manager as unknown as { scanner: unknown }).scanner = {
      scan: async (_: string, { onProgress }: { onProgress: (p: ScanProgress) => void }) => {
        setTimeout(() => onProgress({ phase: "metadata", done: 1, total: 2 }), 10);
        throw new Error("磁盘错误");
      },
    };
    await manager.scan("L").catch(() => {});
    await Bun.sleep(40);
    expect(manager.isScanning("L")).toBe(false);
  });

  test("首次扫描分批写：途中不长时间占住事件循环，删掉媒体库就停下", async () => {
    for (let w = 0; w < 300; w++) for (let e = 0; e < 5; e++) put(`书${w}/${e}.pdf`, 1);
    let seen = 0;
    let removed = false;
    const manager = new LibraryManager(db, { dataDir: root, cacheDir: join(root, "cache"), envPaths: [] });
    const poll = () => {
      const n = db.select().from(works).all().length;
      if (n > 0 && n < 300 && !removed) {
        seen = n;
        removed = true;
        expect(manager.remove("L")).toBeNull();
      }
      if (!done) setImmediate(poll);
    };
    let done = false;
    poll();
    const r = await scan();
    done = true;
    expect(seen).toBeGreaterThan(0);
    expect(r.message?.key).toBe("媒体库已删除，扫描中止");
    expect(db.select().from(libraryFiles).all()).toEqual([]);
    expect(db.select().from(works).all().every((w) => w.deletedAt != null)).toBe(true);
  });
});

test("一部作品超过 65535 集：能扫、能重扫、能删", async () => {
  // 真建七万个文件太慢：直接写库，再让扫描发现它们都不在了
  const n = 70_000;
  put("别的/01.pdf", 1);
  await scan();
  db.insert(works).values({ id: "W", title: "大", kind: "ebook", origin: "library", libraryId: "L", libraryPath: "大", createdAt: 1, updatedAt: 1 }).run();
  const raw = (db as unknown as { $client: import("bun:sqlite").Database }).$client;
  raw.exec(`WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${n}) INSERT INTO episodes (id, work_id, idx, title, library_key, created_at, updated_at) SELECT 'e' || i, 'W', i, i, i, 1, 1 FROM s`);
  raw.exec("INSERT INTO assets (id, episode_id, role, media_type, mime_type, file_name, file_path, file_size, created_at, updated_at) SELECT 'a' || title, id, 'primary', 'pdf', 'application/pdf', 'x', 'x', 1, 1, 1 FROM episodes WHERE work_id = 'W'");
  raw.exec("INSERT INTO library_files (id, library_id, rel_path, size, mtime_ms, work_id, episode_id) SELECT 'a' || title, 'L', '大/' || title || '.pdf', 7, 1, 'W', id FROM episodes WHERE work_id = 'W'");
  // 只剩一集：其余六万多集要从这部作品里去掉
  put("大/1.pdf", 7);
  expect(await scan({ confirmDeletions: true })).toMatchObject({ status: "idle", removed: n - 1 });
  expect(db.select().from(episodes).where(eq(episodes.workId, "W")).all().filter((e) => e.deletedAt == null)).toHaveLength(1);
  rmSync(join(media, "大"), { recursive: true });
  await scan({ confirmDeletions: true });
  expect(db.select().from(works).where(eq(works.id, "W")).get()!.deletedAt).not.toBeNull();
}, 30_000);

describe("监听", () => {
  const until = async (ok: () => boolean, ms = 5000) => {
    for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await Bun.sleep(20);
    return ok();
  };
  const manager = (opts: object = {}) => new LibraryManager(db, { dataDir: root, cacheDir: join(root, "cache"), envPaths: [], watchDebounceMs: 300, ...opts });

  test("文件一直在变：最多攒 watchMaxWaitMs 就扫一次", async () => {
    const m = manager({ watchMaxWaitMs: 700 });
    m.start();
    try {
      let i = 0;
      const writing = setInterval(() => put(`书/${i++}.pdf`, 1), 60);
      const scanned = await until(() => m.get("L")!.lastScanAt != null, 3000);
      clearInterval(writing);
      expect(scanned).toBe(true);
      expect(i).toBeGreaterThan(5);
    } finally {
      m.stop();
      await Bun.sleep(50);
    }
  });

  test("目录掉线：卸下监听、说明原因；回来扫一次后重新挂上，新文件照常触发扫描", async () => {
    put("书/01.pdf", 1);
    const m = manager({ watchDebounceMs: 50 });
    m.start();
    try {
      await m.scan("L");
      expect(m.watchState("L")).toEqual({ ok: true, error: null });
      renameSync(media, join(root, "unmounted"));
      expect((await m.scan("L")).status).toBe("offline");
      expect(m.watchState("L")).toMatchObject({ ok: false });
      expect(m.watchState("L")!.error!.render("en")).toContain(media);

      // 换成另一个目录（重新挂载）：旧监听盯着的是原来那个
      mkdirSync(media);
      put("书/01.pdf", 1);
      await m.scan("L");
      expect(m.watchState("L")).toEqual({ ok: true, error: null });
      put("书/02.pdf", 2);
      expect(await until(() => m.counts("L").files === 2)).toBe(true);
    } finally {
      m.stop();
      await Bun.sleep(50);
    }
  }, 30_000);

  test.if(!isRoot)("只是子目录读不了的离线：监听留着，修好权限后自动重扫", async () => {
    put("书/01.pdf", 1);
    put("别的/01.pdf", 1);
    const m = manager({ watchDebounceMs: 50 });
    m.start();
    try {
      await m.scan("L");
      chmodSync(join(media, "别的"), 0);
      expect((await m.scan("L")).status).toBe("offline");
      expect(m.watchState("L")).toEqual({ ok: true, error: null });
      chmodSync(join(media, "别的"), 0o755);
      put("书/02.pdf", 2);
      expect(await until(() => m.get("L")!.status === "idle" && m.counts("L").files === 3)).toBe(true);
    } finally {
      chmodSync(join(media, "别的"), 0o755);
      m.stop();
      await Bun.sleep(50);
    }
  });
});
