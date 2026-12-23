import { mkdir, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isNull } from "drizzle-orm";
import type { DB } from "../db";
import { libraryFiles, works } from "../db/schema";
import { inList } from "./rows";
import type { Unit } from "./types";

/** 没有封面图时可以截帧当封面的第一个视频；文件名带大小和 mtime，视频换了会重新截 */
export function videoCoverSource(u: Unit) {
  if (u.plan.coverPath) return null;
  const asset = u.plan.episodes.flatMap((e) => e.assets).find((a) => a.mediaType === "video");
  if (!asset) return null;
  const entry = u.files.get(asset.path)!;
  const id = u.assetIds.get(asset.path)!;
  return { id, entry, name: `${id}-frame-${entry.size}-${entry.mtimeMs}.jpg` };
}

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
/** 封面缓存自己的文件名：<资源 id>.jpg / .png（内嵌封面）、<资源 id>-frame-<大小>-<mtime>.jpg（视频截帧） */
const COVER_FILE = new RegExp(`^(${UUID})(?:\\.(?:jpg|png)|-frame-\\d+-\\d+\\.jpg)$`);
const COVER_TMP = new RegExp(`^\\.${UUID}.*\\.tmp$`);
/** 临时文件放了这么久还在：是写到一半退出留下的，不会是别的扫描正在写 */
const STALE_TMP_MS = 3600_000;

/**
 * 抽出来的封面（数据目录的 cache/covers）。扫描开始时列一次目录，之后查内存：几千部作品逐个 stat 会堵住事件循环。
 * 写不进去（磁盘满、目录没权限）只记日志：封面没有就没有，不能让整个媒体库扫不下去，下次扫描会再抽
 */
export class CoverCache {
  private constructor(
    private readonly dir: string,
    private readonly names: Set<string>,
    private readonly log: (message: string) => void,
  ) {}

  static async open(dir: string, log: (message: string) => void) {
    return new CoverCache(dir, new Set(await readdir(dir).catch(() => [])), log);
  }

  has(name: string) {
    return this.names.has(name);
  }

  path(name: string) {
    return join(this.dir, name);
  }

  embedded(id: string): { path: string; mime: string } | null {
    if (this.has(`${id}.jpg`)) return { path: this.path(`${id}.jpg`), mime: "image/jpeg" };
    if (this.has(`${id}.png`)) return { path: this.path(`${id}.png`), mime: "image/png" };
    return null;
  }

  /** 内嵌封面。换了格式的，旧扩展名那份删掉，不然会一直用旧图 */
  async writeEmbedded(id: string, image: { data: Uint8Array; mime: string }) {
    const [ext, old] = image.mime.includes("png") ? [".png", ".jpg"] : [".jpg", ".png"];
    if (!(await this.write(`${id}${ext}`, image.data)) || !this.has(`${id}${old}`)) return;
    await rm(this.path(`${id}${old}`), { force: true }).then(
      () => this.names.delete(`${id}${old}`),
      (error) => this.failed(error),
    );
  }

  /** 先写临时文件再改名：正在被客户端下载的旧封面、写到一半断电，都不会出现半张图 */
  async write(name: string, data: Uint8Array): Promise<boolean> {
    const tmp = this.path(`.${name}.${process.pid}.tmp`);
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(tmp, data);
      await rename(tmp, this.path(name));
      this.names.add(name);
      return true;
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      this.failed(error);
      return false;
    }
  }

  private failed(error: unknown) {
    this.log(`[tingvia] Couldn't save a cover to ${this.dir}: ${(error as Error).message}`);
  }

  /**
   * 删掉资源已经不在库里的封面。文件消失后记录还留 30 天（回来用回原来的 id 和封面），所以以 library_files 里有没有这个 id 为准。
   * 先列目录再查库：别的媒体库正在扫描时，总是先有记录才写封面，列到的封面这时一定查得到
   */
  async removeOrphans(db: DB) {
    try {
      const names = await readdir(this.dir).catch(() => []);
      const ids = new Map(names.flatMap((n) => (COVER_FILE.test(n) ? [[n, COVER_FILE.exec(n)![1]!] as const] : [])));
      const alive = new Set(ids.size === 0 ? [] : db.select({ id: libraryFiles.id }).from(libraryFiles).where(inList(libraryFiles.id, [...new Set(ids.values())])).all().map((r) => r.id));
      // 作品还指着的不删（例如隐藏作品所在的媒体库被删除之后）
      const used = new Set(ids.size === 0 ? [] : db.select({ path: works.coverPath }).from(works).where(isNull(works.deletedAt)).all().map((w) => w.path));
      for (const [name, id] of ids) if (!alive.has(id) && !used.has(this.path(name))) await unlink(this.path(name));
      for (const name of names) {
        if (COVER_TMP.test(name) && Date.now() - (await stat(this.path(name))).mtimeMs > STALE_TMP_MS) await unlink(this.path(name));
      }
    } catch (error) {
      this.log(`[tingvia] Couldn't clean up unused covers in ${this.dir}: ${(error as Error).message}`);
    }
  }
}
