import { eq, inArray } from "drizzle-orm";
import { stat } from "node:fs/promises";
import { pairedTargets } from "../agents/links";
import type { DB } from "../db";
import { assets, bookContents, episodes, libraryFiles, works, type BookChapter } from "../db/schema";
import { bookChapters, EncryptedBookError, extractEpub } from "./epub";

/** 取章节、拆章、跳过哪些页、分句的规则变了就加一，老的缓存作废，对过的录音重新对（不重新听） */
const PARSER_VERSION = 7;
/** 作品详情最多等解析这么久，超过就先不给目录，解析完刷新作品让客户端再来取 */
const WAIT_MS = 4000;
/** 文件暂时读不到（磁盘掉线）：过这么久再试，不记成坏文件 */
const RETRY_MS = 60_000;

type Doc = Pick<typeof assets.$inferSelect, "id" | "filePath" | "fileSize">;

/**
 * 电子书的章节目录：解析一次存进 book_contents，之后只查库、不碰文件（NAS 的硬盘不会因为打开作品页被唤醒）。
 * 文件换没换看扫描记下的大小和修改时间；上传的文件不会变。读不了的 EPUB 也记下来，返回 null。
 */
export class BookContents {
  private readonly parsing = new Map<string, Promise<BookChapter[] | null>>();
  private readonly failedAt = new Map<string, number>();
  /** 一次只解析一本：一堆作品页同时打开时不抢内存 */
  private tail: Promise<unknown> = Promise.resolve();
  waitMs = WAIT_MS;

  constructor(
    private readonly db: DB,
    /** 库里存的路径 → 绝对路径 */
    private readonly resolvePath: (stored: string) => string,
    private readonly log?: (message: string) => void,
  ) {}

  /** 这份文件和分章规则的版本：变了，按它算出来的东西（章节号、录音里的位置）就作废 */
  key(doc: Pick<Doc, "id" | "fileSize">): string {
    const file = this.db.select({ mtimeMs: libraryFiles.mtimeMs }).from(libraryFiles).where(eq(libraryFiles.id, doc.id)).get();
    return `${PARSER_VERSION}:${doc.fileSize}:${file?.mtimeMs ?? 0}`;
  }

  /** 已经解析过的；undefined = 还没解析 */
  cached(doc: Doc): BookChapter[] | null | undefined {
    const row = this.db.select().from(bookContents).where(eq(bookContents.documentAssetId, doc.id)).get();
    return row?.key === this.key(doc) ? row.chapters : undefined;
  }

  /** 正文的语言，和目录一起记下来的；null：不是中文也不是英文，或者读不了；undefined：还没解析 */
  language(doc: Doc): "zh" | "en" | null | undefined {
    const row = this.db.select().from(bookContents).where(eq(bookContents.documentAssetId, doc.id)).get();
    return row?.key === this.key(doc) ? (row.language === "encrypted" ? null : row.language) : undefined;
  }

  /** 解析过，知道它有加密 */
  encrypted(doc: Doc): boolean {
    const row = this.db.select().from(bookContents).where(eq(bookContents.documentAssetId, doc.id)).get();
    return row?.key === this.key(doc) && row.language === "encrypted";
  }

  async get(doc: Doc): Promise<BookChapter[] | null> {
    const hit = this.cached(doc);
    if (hit !== undefined) return hit;
    if (Date.now() - (this.failedAt.get(doc.id) ?? -Infinity) < RETRY_MS) return null;
    const key = this.key(doc);
    const id = `${doc.id}:${key}`;
    let run = this.parsing.get(id);
    if (!run) {
      run = this.tail.then(() => this.parse(doc, key)).finally(() => this.parsing.delete(id));
      this.tail = run.catch(() => {});
      this.parsing.set(id, run);
    }
    let timer: Timer | undefined;
    const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), this.waitMs)));
    const result = await Promise.race([run, late]);
    clearTimeout(timer);
    if (result !== "late") return result;
    void run.then((chapters) => chapters && this.touchWork(doc.id));
    return null;
  }

  private async parse(doc: Doc, key: string): Promise<BookChapter[] | null> {
    const path = this.resolvePath(doc.filePath);
    let chapters: BookChapter[] | null = null;
    let language: "zh" | "en" | "encrypted" | null = null;
    try {
      // 先看文件在不在：掉线和「不是 zip」要分得开
      await stat(path);
      const text = await extractEpub(path);
      chapters = text.chapters.length > 0 ? bookChapters(text.chapters) : null;
      language = text.spoken;
    } catch (e) {
      // 文件系统的错（不在、没权限、掉线）有 code；解析出来的错没有
      if (typeof (e as { code?: unknown }).code === "string" && !/^Z_|^ERR_/.test((e as { code: string }).code)) {
        this.failedAt.set(doc.id, Date.now());
        return null;
      }
      if (e instanceof EncryptedBookError) language = "encrypted";
      this.log?.(`[tingvia] Couldn't read the contents of ${path}: ${(e as Error).message}`);
    }
    this.failedAt.delete(doc.id);
    this.db.insert(bookContents).values({ documentAssetId: doc.id, key, chapters, language }).onConflictDoUpdate({ target: bookContents.documentAssetId, set: { key, chapters, language } }).run();
    return chapters;
  }

  private touchWork(assetId: string) {
    const w = this.db.select({ id: episodes.workId }).from(assets).innerJoin(episodes, eq(episodes.id, assets.episodeId)).where(eq(assets.id, assetId)).get();
    // 配给了有声书的，目录显示在有声书的详情里
    const target = w && pairedTargets(this.db).get(w.id);
    if (w) this.db.update(works).set({ updatedAt: Date.now() }).where(inArray(works.id, [w.id, ...(target ? [target] : [])])).run();
  }
}

/** 某一章在目录里是第几个：序号、地址、标题都一样最好；分章规则升级、文件换过后序号会错开，按地址和标题找；标题变了才只看序号和地址。都不行返回 null */
export function locateChapter(contents: BookChapter[], c: { chapter: number; href: string; title: string }): number | null {
  const same = contents[c.chapter]?.href === c.href;
  if (same && contents[c.chapter]!.title === c.title) return c.chapter;
  const named = contents.flatMap((x, i) => (x.href === c.href && x.title === c.title ? [i] : []));
  if (named.length === 1 || (named.length > 0 && !same)) return named[0]!;
  return same ? c.chapter : null;
}
