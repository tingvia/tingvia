import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { msg, type Msg } from "../i18n";
import { isIgnored, mediaType } from "./rules";
import type { Entry } from "./types";

export function directoryReadError(path: string, error: unknown): Msg {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return msg("找不到目录 {path}，请核对服务器上的实际路径和存储卷", { path });
  if (code === "EACCES" || code === "EPERM") return msg("服务无权读取 {path}，请检查共享文件夹和子目录的权限", { path });
  if (code === "ENOTDIR") return msg("不是目录");
  return msg("无法读取这个目录");
}

/** 遍历途中被删掉、改名的文件 / 目录（readdir 之后才消失）：当作不存在，不算「读不了」 */
function vanished(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** walk 用到的文件系统调用；测试里换成会在遍历途中删文件的版本 */
export type WalkFs = { readdir: typeof readdir; stat: typeof stat };

export type Walked = { entries: Entry[]; /** 根目录所在的设备 */ dev: number; skippedLinks: number; skippedFiles: number };

/**
 * 遍历媒体库：只 readdir + stat。根目录不在、读不了，或有子目录 / 文件读不了（EACCES、EPERM、EIO 等），都算离线（这次不做任何改动）。
 * 列出来之后才消失的子目录、文件（ENOENT / ENOTDIR：正在整理、改名）跳过就好，下次扫描（监听会触发）再看到新的样子。
 *
 * 磁盘在遍历途中掉线也是一片 ENOENT，不能当成用户删了文件。所以遍历完再核对：根目录还是不是原来那个、
 * 消失的文件所在的目录（目录也没了就看上一级）还能不能读、是不是还在原来那块盘上
 */
export async function walk(root: string, fs: WalkFs = { readdir, stat }): Promise<Walked | { offline: Msg }> {
  let start;
  try {
    start = await fs.stat(root);
    if (!start.isDirectory()) return { offline: msg("不是目录") };
  } catch (error) {
    return { offline: directoryReadError(root, error) };
  }
  const at = (rel: string) => (rel ? join(root, rel) : root);
  const entries: Entry[] = [];
  const unreadable: string[] = [];
  let [skippedLinks, skippedFiles] = [0, 0];
  let rootError: Msg | undefined;
  /** 每个目录列出来时所在的设备 */
  const devs = new Map<string, number>([["", start.dev]]);
  /** 有东西消失的目录 */
  const suspects = new Set<string>();
  const visit = async (rel: string) => {
    let items;
    try {
      if (rel) devs.set(rel, (await fs.stat(at(rel))).dev);
      items = await fs.readdir(at(rel), { withFileTypes: true });
    } catch (error) {
      if (!rel) rootError = directoryReadError(root, error);
      else if (vanished(error)) suspects.add(devs.has(rel) ? rel : parentOf(rel));
      else unreadable.push(rel);
      return;
    }
    for (const d of items) {
      if (isIgnored(d.name)) continue;
      const childRel = rel ? `${rel}/${d.name}` : d.name;
      // 符号链接既不是 isFile 也不是 isDirectory：不跟，避免循环和跳出媒体库
      if (d.isDirectory()) await visit(childRel);
      else if (d.isSymbolicLink()) skippedLinks++;
      else if (mediaType(d.name) == null) continue;
      else if (d.isFile()) {
        try {
          const st = await fs.stat(at(childRel));
          entries.push({ rel: childRel, size: st.size, mtimeMs: Math.floor(st.mtimeMs), devIno: `${st.dev}:${st.ino}` });
        } catch (error) {
          if (!vanished(error)) unreadable.push(childRel);
          else {
            skippedFiles++;
            suspects.add(rel);
          }
        }
      } else skippedFiles++;
    }
  };
  await visit("");
  if (rootError) return { offline: rootError };

  const lost = { offline: msg("{path} 在扫描途中断开了，没扫完的下次再继续", { path: root }) };
  for (const from of suspects) {
    for (let rel = from; ; rel = parentOf(rel)) {
      try {
        const { dev } = await fs.stat(at(rel));
        await fs.readdir(at(rel));
        if (dev !== devs.get(from)) return lost;
        break;
      } catch (error) {
        if (!vanished(error)) {
          unreadable.push(rel || root);
          break;
        }
        if (!rel) return lost;
      }
    }
  }
  if (unreadable.length > 0) {
    const paths = unreadable.slice(0, 3);
    if (unreadable.length > 3) return { offline: msg("无法读取 {paths} 等 {count} 处（检查权限），这次不做改动", { paths, count: unreadable.length }) };
    return { offline: msg("无法读取 {paths}（检查权限），这次不做改动", { paths }) };
  }
  try {
    const end = await fs.stat(root);
    if (end.dev !== start.dev) return lost;
    // 有的网络 / FUSE 文件系统每次给的 inode 不一样：inode 变了时，抽几个刚看到的文件核对，都还在就是同一个目录
    if (end.ino !== start.ino) {
      if (entries.length === 0) return lost;
      for (const e of entries.slice(0, 3)) if ((await fs.stat(at(e.rel))).size !== e.size) return lost;
    }
  } catch {
    return lost;
  }
  return { entries, dev: start.dev, skippedLinks, skippedFiles };
}

const parentOf = (rel: string) => rel.slice(0, Math.max(0, rel.lastIndexOf("/")));

/** 有文件读不了时，看是不是整个媒体库都不在了（掉线、挂载点空了、换了一块盘） */
export async function rootLost(root: string, dev: number): Promise<Msg | null> {
  try {
    if ((await stat(root)).dev === dev && (await readdir(root)).length > 0) return null;
    return msg("{path} 在扫描途中断开了，没扫完的下次再继续", { path: root });
  } catch (error) {
    return directoryReadError(root, error);
  }
}
