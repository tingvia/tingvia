import { isAbsolute, join, relative, sep } from "node:path";
import { eq, isNotNull } from "drizzle-orm";
import type { DB } from "../db";
import { assets, episodes, works } from "../db/schema";

/*
 * 后台上传的资源和封面放在数据目录的 media 下（<作品 id>/cover.<扩展名>、<作品 id>/<集 id>/<资源 id><扩展名>），
 * 数据库里存相对 media 的路径（分隔符统一用 /），数据目录整个挪了位置、换了挂载点也能找到。
 * 媒体库扫描进来的文件、缓存里抽出的内嵌封面存的是绝对路径，照旧。
 */

/** 绝对路径：本系统的写法，加上 Windows 的盘符、UNC 写法（数据目录可能是从 Windows 挪到 Linux / Docker 的） */
export const isAnyAbsolute = (p: string) => isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");

/** 数据库里存的路径 → 磁盘上的绝对路径 */
export function storedToAbsolute(mediaDir: string, stored: string): string {
  return isAnyAbsolute(stored) ? stored : join(mediaDir, stored);
}

/** media 下的绝对路径 → 存进数据库的相对路径 */
export function managedRelative(mediaDir: string, abs: string): string {
  return relative(mediaDir, abs).split(sep).join("/");
}

/** 绝对路径的最后 n 段（Windows 和 POSIX 的分隔符都认） */
const lastSegments = (p: string, n: number) => p.split(/[\\/]+/).slice(-n);

const COVER_NAME = /^cover\.(jpg|png|webp)$/;

/**
 * 0.10.1 以前存的是绝对路径：数据目录挪过位置就全找不到了。启动时把认得出的托管文件改成相对路径（幂等，已是相对的不动）。
 * 认法不看路径前缀（数据目录可能已经换了位置），按上传时的目录结构：
 * - 封面：…/<这部作品的 id>/cover.<jpg|png|webp>
 * - 资源：只看上传的作品（媒体库作品不能上传），文件名是 <资源 id><扩展名>，取最后三段 <作品 id>/<集 id>/<文件名>
 * 返回改了几条
 */
export function relativizeManagedPaths(db: DB): number {
  let changed = 0;
  db.transaction((tx) => {
    const covers = tx.select({ id: works.id, coverPath: works.coverPath }).from(works).where(isNotNull(works.coverPath)).all();
    for (const w of covers) {
      if (!w.coverPath || !isAnyAbsolute(w.coverPath)) continue;
      const [dir, name] = lastSegments(w.coverPath, 2);
      if (dir !== w.id || !name || !COVER_NAME.test(name)) continue;
      tx.update(works).set({ coverPath: `${dir}/${name}` }).where(eq(works.id, w.id)).run();
      changed++;
    }
    const uploaded = tx
      .select({ id: assets.id, filePath: assets.filePath })
      .from(assets)
      .innerJoin(episodes, eq(assets.episodeId, episodes.id))
      .innerJoin(works, eq(episodes.workId, works.id))
      .where(eq(works.origin, "upload"))
      .all();
    for (const a of uploaded) {
      if (!isAnyAbsolute(a.filePath)) continue;
      const parts = lastSegments(a.filePath, 3);
      const name = parts[2] ?? "";
      // 文件名必须是「资源 id + 扩展名」，不然不是上传时放进来的
      if (parts.length < 3 || !(name === a.id || (name.startsWith(a.id) && name[a.id.length] === "."))) continue;
      tx.update(assets).set({ filePath: parts.join("/") }).where(eq(assets.id, a.id)).run();
      changed++;
    }
  });
  return changed;
}
