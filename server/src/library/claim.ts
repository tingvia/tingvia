import { newId } from "../lib/crypto";
import type { Claim, Entry, FileRow } from "./types";
import { basename, groupBy } from "./util";

type ClaimRow = Pick<FileRow, "id" | "relPath" | "size" | "mtimeMs" | "devIno" | "missingSince">;

/**
 * 认领：遍历到的每个文件是库里的哪个资源。纯函数，规则按可靠程度从高到低：
 *
 * 1. 路径没变，而且 inode 没变、或大小和 mtime 都没变：就是它
 * 2. inode + 大小都对得上的旧记录，哪怕它的旧路径上现在有别的文件、自己的新路径原来是别人的：
 *    前面插一集整体顺移（01→02、02→03…）、两个文件互换名字，进度要跟着文件走，不能留在路径上
 * 3. 路径没变，大小没变：mtime 变了、inode 对不上（SMB 重新挂载后 dev 会变）
 * 4. 旧路径已经没有文件的记录（含 30 天内消失的、其他媒体库的）：inode + 大小 → 大小 + mtime → 大小 + 文件名
 * 5. 路径没变但内容整个换了：算这个资源的修改；路径也没见过：新资源
 *
 * 第 2 条比较激进，inode 靠不住时宁可退回按路径认：
 * - 同一个 inode 在这次遍历或旧记录里不止一个（硬链接、不提供 inode 的文件系统全是 0）不算
 * - 删掉的文件的 inode 会被新文件用上。mtime 也变了、而路径上有大小相同的，分不清是改名还是复用，按路径认
 */
export function claimIds<R extends ClaimRow>(input: {
  present: Entry[];
  /** 这个媒体库的旧记录 */
  mine: R[];
  /** 其他媒体库里大小对得上的旧记录；只在有文件认不出来时才查。available：原文件确实不在了 */
  foreign?: (sizes: number[]) => { rows: R[]; available: (row: R) => boolean };
}): { claims: Map<string, Claim<R>>; added: number; moved: number; modified: number } {
  const { present, mine } = input;
  const counts = { added: 0, moved: 0, modified: 0 };
  const found = new Map<string, R>();
  const taken = new Set<string>();
  const byPath = new Map(mine.map((r) => [r.relPath, r]));
  const entryAt = new Map(present.map((e) => [e.rel, e]));
  const sameStat = (r: R, e: Entry) => r.size === e.size && r.mtimeMs === e.mtimeMs;
  const take = (e: Entry, r: R) => {
    found.set(e.rel, r);
    taken.add(r.id);
  };

  // 1. 路径没变，文件也没变
  for (const e of present) {
    const known = byPath.get(e.rel);
    if (known && (known.devIno === e.devIno || sameStat(known, e))) take(e, known);
  }

  // 2. 文件还是那个文件，路径换了
  if (found.size < present.length) {
    const entriesPerInode = new Map<string, number>();
    for (const e of present) entriesPerInode.set(e.devIno, (entriesPerInode.get(e.devIno) ?? 0) + 1);
    const rowsPerInode = groupBy(mine.filter((r) => r.devIno && r.missingSince == null), (r) => r.devIno!);
    for (const e of present) {
      if (found.has(e.rel) || entriesPerInode.get(e.devIno) !== 1) continue;
      const rows = rowsPerInode.get(e.devIno);
      const r = rows?.length === 1 ? rows[0]! : null;
      if (!r || taken.has(r.id) || r.size !== e.size) continue;
      const inPlace = byPath.get(e.rel)?.size === e.size || entryAt.get(r.relPath)?.size === r.size;
      if (r.mtimeMs !== e.mtimeMs && inPlace) continue;
      take(e, r);
    }
  }

  // 3. 路径没变，大小没变
  for (const e of present) {
    const known = byPath.get(e.rel);
    if (known && !found.has(e.rel) && !taken.has(known.id) && known.size === e.size) take(e, known);
  }

  // 4. 从不见了的文件里找
  const unknown = present.filter((e) => !found.has(e.rel));
  if (unknown.length > 0) {
    const foreign = input.foreign?.([...new Set(unknown.map((e) => e.size))]);
    const foreignRows = new Set(foreign?.rows);
    // 倒过来放、从末尾取：认领过的、不能认领的以后也不会再用，弹掉就行，一大批大小相同的文件也不会反复扫同一个列表
    const candidates = [...mine.filter((r) => !entryAt.has(r.relPath)), ...foreignRows].reverse();
    const byInode = groupBy(candidates.filter((r) => r.devIno), (r) => `${r.devIno}|${r.size}`);
    const bySizeMtimeName = groupBy(candidates, (r) => `${r.size}|${r.mtimeMs}|${basename(r.relPath)}`);
    const bySizeMtime = groupBy(candidates, (r) => `${r.size}|${r.mtimeMs}`);
    const bySizeName = groupBy(candidates, (r) => `${r.size}|${basename(r.relPath)}`);
    const pick = (m: Map<string, R[]>, key: string) => {
      const list = m.get(key);
      for (let r = list?.at(-1); r; list!.pop(), r = list!.at(-1)) {
        if (!taken.has(r.id) && (!foreignRows.has(r) || foreign!.available(r))) return r;
      }
      return null;
    };
    for (const e of unknown) {
      const name = basename(e.rel);
      const known = byPath.get(e.rel);
      const r =
        pick(byInode, `${e.devIno}|${e.size}`) ??
        pick(bySizeMtimeName, `${e.size}|${e.mtimeMs}|${name}`) ??
        pick(bySizeMtime, `${e.size}|${e.mtimeMs}`) ??
        pick(bySizeName, `${e.size}|${name}`);
      if (r) take(e, r);
      // 5. 同一路径换成了另一个文件（inode 和大小都变了）
      else if (known && !taken.has(known.id)) take(e, known);
    }
  }

  const claims = new Map<string, Claim<R>>();
  for (const e of present) {
    const r = found.get(e.rel);
    if (!r) {
      claims.set(e.rel, { id: newId(), prev: null, changed: true });
      counts.added++;
      continue;
    }
    const changed = !sameStat(r, e);
    claims.set(e.rel, { id: r.id, prev: r, changed });
    if (byPath.get(e.rel) !== r) counts.moved++;
    else if (changed) counts.modified++;
  }
  return { claims, ...counts };
}
