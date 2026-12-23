import { describe, expect, test } from "bun:test";
import { claimIds, type Entry } from "../src/library/scanner";

// 认领资源 id 的规则（纯函数）：左边是库里的旧记录，右边是这次遍历到的文件，看每个文件拿到谁的 id

/** [路径, 大小, mtime, inode] */
type F = [rel: string, size: number, mtime: number, ino: string | null];
type Row = { id: string; relPath: string; size: number; mtimeMs: number; devIno: string | null; missingSince: number | null };

const row = ([relPath, size, mtimeMs, devIno]: F, extra: Partial<Row> = {}): Row => ({ id: `id:${relPath}`, relPath, size, mtimeMs, devIno, missingSince: null, ...extra });
const entry = ([rel, size, mtimeMs, ino]: F): Entry => ({ rel, size, mtimeMs, devIno: ino ?? "" });

/** 文件 → 认领到的旧路径；新资源是 null */
function claimed(before: (F | Row)[], after: F[], foreign: { row: Row; gone: boolean }[] = []) {
  const { claims, ...counts } = claimIds({
    present: after.map(entry),
    mine: before.map((b) => (Array.isArray(b) ? row(b) : b)),
    foreign: (sizes) => ({ rows: foreign.map((f) => f.row).filter((r) => sizes.includes(r.size)), available: (r) => foreign.find((f) => f.row === r)!.gone }),
  });
  expect(new Set([...claims.values()].map((c) => c.id)).size).toBe(after.length); // 一个 id 不能给两个文件
  return { map: Object.fromEntries([...claims].map(([rel, c]) => [rel, c.prev?.id.replace("id:", "") ?? null])), ...counts };
}

const cases: { name: string; before: (F | Row)[]; after: F[]; want: Record<string, string | null> }[] = [
  {
    name: "前面插一集，整体顺移：id 跟着文件走，新 01 是新资源",
    before: [["01", 10, 1, "d:1"], ["02", 20, 2, "d:2"], ["03", 30, 3, "d:3"]],
    after: [["01", 99, 9, "d:9"], ["02", 10, 1, "d:1"], ["03", 20, 2, "d:2"], ["04", 30, 3, "d:3"]],
    want: { "01": null, "02": "01", "03": "02", "04": "03" },
  },
  {
    name: "顺移，大小全一样（mtime 不同）",
    before: [["01", 10, 1, "d:1"], ["02", 10, 2, "d:2"]],
    after: [["01", 10, 9, "d:9"], ["02", 10, 1, "d:1"], ["03", 10, 2, "d:2"]],
    want: { "01": null, "02": "01", "03": "02" },
  },
  {
    name: "删掉第一集，后面往前顺移",
    before: [["01", 10, 1, "d:1"], ["02", 20, 2, "d:2"], ["03", 30, 3, "d:3"]],
    after: [["01", 20, 2, "d:2"], ["02", 30, 3, "d:3"]],
    want: { "01": "02", "02": "03" },
  },
  {
    name: "顺移后又改了标签（大小没变、mtime 变了）",
    before: [["01", 10, 1, "d:1"], ["02", 20, 2, "d:2"]],
    after: [["01", 99, 9, "d:9"], ["02", 10, 8, "d:1"], ["03", 20, 8, "d:2"]],
    want: { "01": null, "02": "01", "03": "02" },
  },
  {
    name: "两个文件互换名字",
    before: [["甲", 10, 1, "d:1"], ["乙", 20, 2, "d:2"]],
    after: [["甲", 20, 2, "d:2"], ["乙", 10, 1, "d:1"]],
    want: { 甲: "乙", 乙: "甲" },
  },
  {
    name: "原地替换（inode、大小都变了）：算修改，id 不变",
    before: [["01", 10, 1, "d:1"], ["02", 20, 2, "d:2"]],
    after: [["01", 77, 9, "d:9"], ["02", 20, 2, "d:2"]],
    want: { "01": "01", "02": "02" },
  },
  {
    name: "原地替换，新文件正好用了刚删掉的文件的 inode、大小也一样：仍按路径",
    before: [["01", 10, 1, "d:1"], ["02", 10, 2, "d:2"]],
    after: [["01", 10, 9, "d:2"]],
    want: { "01": "01" },
  },
  {
    name: "原地替换后，旧 inode 被别处一个大小相同的新文件用上：两边都按路径",
    before: [["01", 10, 1, "d:1"]],
    after: [["01", 10, 9, "d:9"], ["02", 10, 8, "d:1"]],
    want: { "01": "01", "02": null },
  },
  {
    name: "SMB 重新挂载，dev 全变了：按路径",
    before: [["01", 10, 1, "d:1"], ["02", 20, 2, "d:2"]],
    after: [["01", 10, 1, "e:1"], ["02", 20, 2, "e:2"]],
    want: { "01": "01", "02": "02" },
  },
  {
    name: "重新挂载后 inode 重新编号、互相对上了别人：大小和 mtime 都没变的仍按路径",
    before: [["01", 10, 1, "d:1"], ["02", 10, 2, "d:2"]],
    after: [["01", 10, 1, "d:2"], ["02", 10, 2, "d:1"]],
    want: { "01": "01", "02": "02" },
  },
  {
    name: "不提供 inode（全是 0）的文件系统：不能拿大小当身份",
    before: [["01", 10, 1, "d:0"], ["02", 20, 2, "d:0"]],
    after: [["01", 20, 9, "d:0"], ["02", 10, 9, "d:0"]],
    want: { "01": "01", "02": "02" },
  },
  {
    name: "硬链接：各认各的路径，新加的链接是新资源",
    before: [["01", 10, 1, "d:1"], ["02", 10, 1, "d:1"]],
    after: [["00", 10, 1, "d:1"], ["01", 10, 1, "d:1"], ["02", 10, 1, "d:1"]],
    want: { "00": null, "01": "01", "02": "02" },
  },
  {
    name: "硬链接都改了名：从不见了的里面认领，不重不漏",
    before: [["a/01", 10, 1, "d:1"], ["a/02", 10, 1, "d:1"]],
    after: [["b/01", 10, 1, "d:1"], ["b/02", 10, 1, "d:1"]],
    want: { "b/01": "a/01", "b/02": "a/02" },
  },
  {
    name: "没有 inode 可比的移动：大小 + mtime，同名优先",
    before: [["a/01", 10, 1, null], ["a/02", 10, 1, null]],
    after: [["b/02", 10, 1, "e:8"], ["b/01", 10, 1, "e:7"]],
    want: { "b/01": "a/01", "b/02": "a/02" },
  },
  {
    name: "复制（mtime 没保留）：大小 + 文件名",
    before: [["a/01", 10, 1, "d:1"]],
    after: [["b/01", 10, 9, "d:7"]],
    want: { "b/01": "a/01" },
  },
  {
    name: "30 天内消失的文件回来了；它的旧 inode 不参与「文件还是那个文件」",
    before: [row(["01", 10, 1, "d:1"], { missingSince: 5 }), ["02", 20, 2, "d:2"]],
    after: [["01", 10, 1, "d:7"], ["02", 20, 2, "d:2"]],
    want: { "01": "01", "02": "02" },
  },
];

describe("认领资源 id", () => {
  for (const c of cases) test(c.name, () => expect(claimed(c.before, c.after).map).toEqual(c.want));

  test("统计：顺移算移动，新的算新增", () => {
    expect(claimed(cases[0]!.before, cases[0]!.after)).toMatchObject({ added: 1, moved: 3, modified: 0 });
    expect(claimed(cases[5]!.before, cases[5]!.after)).toMatchObject({ added: 0, moved: 0, modified: 1 });
  });

  test("其他媒体库的记录：原文件确实不在了才认领，自己库里不见了的优先", () => {
    const other = (id: string, gone: boolean) => ({ row: row(["书/01", 10, 1, "d:1"], { id }), gone });
    expect(claimed([], [["书/01", 10, 1, "d:1"]], [other("还在", false)]).map).toEqual({ "书/01": null });
    expect(claimed([], [["书/01", 10, 1, "d:1"]], [other("还在", false), other("移走了", true)]).map).toEqual({ "书/01": "移走了" });
    expect(claimed([["旧/01", 10, 1, "d:1"]], [["书/01", 10, 1, "d:1"]], [other("移走了", true)]).map).toEqual({ "书/01": "旧/01" });
  });

  test("6 万个文件整体改名，inode 对不上、大小和 mtime 全一样也不会变成平方复杂度", () => {
    const n = 60_000;
    const before = Array.from({ length: n }, (_, i) => row([`a/${i}`, 10, 1, `d:${i}`]));
    const started = performance.now();
    const { moved } = claimIds({ present: Array.from({ length: n }, (_, i) => entry([`b/x${i}`, 10, 1, `e:${i}`])), mine: before });
    expect(moved).toBe(n);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
