import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createContext } from "../src/context";
import { defaultLibraryPaths } from "../src/library/default";

let root: string;
let media: string;
const mountinfo = (...points: string[]) =>
  ["/", "/proc", "/data", ...points].map((p, i) => `${100 + i} 99 8:1 /src ${p.replace(/ /g, "\\040")} ro,relatime - ext4 /dev/sda1 rw`).join("\n");

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "tingvia-default-"));
  media = join(root, "media");
  for (const d of ["有声书/三体", "my courses/英语", "一本书", "有声书/外挂/书"]) mkdirSync(join(media, d), { recursive: true });
  writeFileSync(join(media, "一本书", "01.mp3"), "x");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("默认媒体库按挂载点分", () => {
  const paths = (...points: string[]) => defaultLibraryPaths(media, mountinfo(...points.map((p) => join(media, p))));

  test("整个目录挂一个、没有挂载：就是它自己", () => {
    expect(paths()).toEqual([media]);
    expect(paths("", "有声书")).toEqual([media]);
    expect(defaultLibraryPaths(media, "")).toEqual([media]);
  });
  test("分别挂了几个：每个一个媒体库，套在里面的不另算", () => {
    expect(paths("有声书", "my courses", "有声书/外挂")).toEqual([join(media, "my courses"), join(media, "有声书")]);
  });
  test("有一个里面没有子文件夹（一本书挂一个）、或者不存在：不拆", () => {
    expect(paths("有声书", "一本书")).toEqual([media]);
    expect(paths("有声书", "没有")).toEqual([media]);
  });
});

describe("第一次启动加默认媒体库", () => {
  const open = (data: string, env: Record<string, string> = {}) =>
    createContext(loadConfig({ TINGVIA_DATA_DIR: join(root, data), TINGVIA_DEFAULT_LIBRARY: media, TINGVIA_WATCH: "0", ...env }), () => {});
  const split = () => [join(media, "my courses"), join(media, "有声书")];
  const list = (ctx: Awaited<ReturnType<typeof open>>) => ctx.libraries.list().map((l) => [l.path, l.fromEnv]);

  test("加成普通媒体库，后台能删，重启不会再加回来", async () => {
    const ctx = await open("a");
    expect(list(ctx)).toEqual([[media, false]]);
    expect(ctx.libraries.remove(ctx.libraries.list()[0]!.id)).toBeNull();
    expect(list(await open("a"))).toEqual([]);
  });

  test("旧版本锁定的默认媒体库（环境变量里是同一个目录）：升级后解锁，记录还是原来那条", async () => {
    const before = await createContext(loadConfig({ TINGVIA_DATA_DIR: join(root, "b"), TINGVIA_LIBRARIES: media, TINGVIA_WATCH: "0" }), () => {});
    const { id, fromEnv } = before.libraries.list()[0]!;
    expect(fromEnv).toBe(true);
    await before.libraries.scan(id);
    const after = await open("b", { TINGVIA_LIBRARIES: media });
    expect(after.libraries.list()).toMatchObject([{ id, path: media, fromEnv: false }]);
    // 已经扫到过文件：挂载变了也不动它
    after.libraries.syncDefault(split);
    expect(after.libraries.list().map((l) => l.id)).toEqual([id]);
  });

  test("自己写了 TINGVIA_LIBRARIES 的照写的来，写成空的就不加", async () => {
    const own = join(media, "有声书");
    expect(list(await open("c", { TINGVIA_LIBRARIES: own }))).toEqual([[own, true]]);
    expect(list(await open("d", { TINGVIA_LIBRARIES: "" }))).toEqual([]);
  });

  test("一个文件都没扫到过时，后来分开挂的目录换掉默认的", async () => {
    const ctx = await open("e");
    ctx.libraries.syncDefault(split);
    expect(list(ctx)).toEqual(split().map((p) => [p, false]));
    ctx.libraries.syncDefault(split);
    expect(list(ctx)).toHaveLength(2);
  });
});
