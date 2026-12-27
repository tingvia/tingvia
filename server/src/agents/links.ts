import { and, asc, eq, inArray, isNull, ne, notExists, notInArray, sql } from "drizzle-orm";
import type { DB } from "../db";
import { assets, documentLinks, episodes, works } from "../db/schema";
import type { EpisodeCount } from "../serialize";
import { msg } from "../i18n";
import { convertedDocuments, documentPlacements, hasOwnMedia, ownMedia } from "../library/documents";
import { ToolError } from "./errors";

// 配对：一部只有电子书的作品配给一部有声书。只记「文档资源 → 有声书作品」，文件和 id 不动。
// 生效期间：有声书详情里多出那部作品的文档；电子书作品对客户端等于删除（列表、搜索、首页、详情），增量同步时下发墓碑。
// 两边任何一个没了（文件删了、被隐藏），配对自动失效，电子书作品重新出现；回来了又自动生效。

export type LinkRow = typeof documentLinks.$inferSelect;

const DOCUMENT_TYPES = ["epub", "pdf", "docx", "markdown", "text"] as const;

/** 没被配走的作品（客户端列表、搜索的条件） */
export const notPaired = sql`${works.id} NOT IN (SELECT source_work_id FROM document_links WHERE active = 1)`;

/** 被配走的电子书作品 → 有声书作品 */
export function pairedTargets(db: DB): Map<string, string> {
  return new Map(db.select().from(documentLinks).where(eq(documentLinks.active, true)).all().map((l) => [l.sourceWorkId, l.targetWorkId]));
}

export const linkOfTarget = (db: DB, targetWorkId: string): LinkRow | undefined => db.select().from(documentLinks).where(eq(documentLinks.targetWorkId, targetWorkId)).get();
const linkOfSource = (db: DB, sourceWorkId: string): LinkRow | undefined => db.select().from(documentLinks).where(eq(documentLinks.sourceWorkId, sourceWorkId)).get();

const liveWork = (db: DB, id: string) => db.select().from(works).where(and(eq(works.id, id), isNull(works.deletedAt))).get();

/** 作品里还在的文件（不含服务端生成的有声版） */
const ownAssets = (db: DB, workId: string) =>
  db
    .select({ asset: assets })
    .from(assets)
    .innerJoin(episodes, eq(episodes.id, assets.episodeId))
    .where(and(eq(episodes.workId, workId), isNull(assets.deletedAt), isNull(episodes.deletedAt), ne(assets.origin, "generated")))
    .orderBy(asc(episodes.index), asc(assets.sortOrder))
    .all()
    .map((r) => r.asset);

/** 这部作品自己的电子书（不含配对来的） */
const bookOf = (db: DB, workId: string): string | null => documentPlacements(db, workId).find((d) => d.isBook)?.assetId ?? null;

/** 作品的文档有没有转过、正在转成有声书：转好的章是这部作品的集，配走了就看不到了 */
const isConverted = (db: DB, workId: string) => convertedDocuments(db, ownAssets(db, workId).map((a) => a.id)).size > 0;

/** 没指定时用哪一份：已经标成电子书的 → 唯一的 EPUB → 唯一的文档；都不是就定不下来 */
function defaultBook<T extends { isBook: boolean; mediaType: string }>(docs: T[]): T | undefined {
  const epubs = docs.filter((d) => d.mediaType === "epub");
  return docs.find((d) => d.isBook) ?? (epubs.length === 1 ? epubs[0] : docs.length === 1 ? docs[0] : undefined);
}

/** 选出要当电子书的那一份：指定的，或者 defaultBook */
export function pickBook(db: DB, workId: string, documentId?: string) {
  const docs = ownAssets(db, workId).filter((a) => (DOCUMENT_TYPES as readonly string[]).includes(a.mediaType));
  if (documentId) {
    const doc = docs.find((d) => d.id === documentId);
    if (!doc) throw new ToolError(`Document ${documentId} is not in work ${workId}. Use a file id from get_work.`, msg("这份文件不在选的电子书里"), 404);
    return doc;
  }
  const doc = defaultBook(docs);
  if (doc) return doc;
  if (docs.length === 0) throw new ToolError(`Work ${workId} has no documents.`, msg("选的作品里没有电子书"));
  throw new ToolError(`Work ${workId} has several documents. Pass document_id to say which one is the ebook: ${docs.slice(0, 10).map((d) => `${d.id} (${d.fileName})`).join(", ")}`, msg("选的作品里有好几份文档，请选哪一份是电子书"));
}

/** 这部有声书现在能不能再配一本电子书；不能时抛 ToolError */
export function checkTarget(db: DB, targetWorkId: string) {
  const target = liveWork(db, targetWorkId);
  if (!target) throw new ToolError(`Work ${targetWorkId} not found.`, msg("作品不存在"), 404);
  if (!hasOwnMedia(db, target.id)) throw new ToolError(`"${target.title}" (${target.id}) has no audio or video. Pair the ebook with the audiobook work, not the other way round.`, msg("这部作品没有自己的音频或视频，不能配电子书"));
  const old = linkOfTarget(db, target.id);
  if (old) throw new ToolError(`"${target.title}" already has a paired ebook (from work ${old.sourceWorkId}). Call unpair_ebook first.`, msg("这部作品已经配了电子书，要换先取消配对"));
  if (bookOf(db, target.id)) throw new ToolError(`"${target.title}" already has an ebook of its own. Use assign_documents to change it.`, msg("这部作品自己已经有电子书了"));
  return target;
}

/** 新建配对；条件不满足时抛 ToolError */
export function pair(db: DB, sourceWorkId: string, targetWorkId: string, documentId: string | undefined, now: number): LinkRow {
  const source = liveWork(db, sourceWorkId);
  if (!source) throw new ToolError(`Ebook work ${sourceWorkId} not found.`, msg("选的电子书已经不在了"), 404);
  if (source.id === targetWorkId) throw new ToolError("ebook_work_id and work_id are the same work.", msg("不能和自己配对"));
  if (hasOwnMedia(db, source.id)) throw new ToolError(`"${source.title}" (${source.id}) has audio or video of its own. Only a work that contains nothing but documents can be paired as an ebook.`, msg("《{title}》自己有音频或视频，只有纯电子书才能配", { title: source.title }));
  const target = checkTarget(db, targetWorkId);
  const used = linkOfSource(db, source.id);
  if (used) throw new ToolError(`"${source.title}" is already paired with work ${used.targetWorkId}. Call unpair_ebook on that work first.`, msg("《{title}》已经配给别的作品了", { title: source.title }));
  if (isConverted(db, source.id)) throw new ToolError(`"${source.title}" has been converted to an audiobook, or is being converted. Pairing would hide that audio, so it can't be paired. Ask the user to delete the converted audiobook first if they want to pair it.`, msg("《{title}》转成过有声书或正在转，配了就听不到了；要配先删除有声书或取消", { title: source.title }));
  const doc = pickBook(db, source.id, documentId);
  db.insert(documentLinks).values({ documentAssetId: doc.id, targetWorkId: target.id, sourceWorkId: source.id, active: false, createdAt: now }).run();
  syncPairs(db, now, doc.id);
  return linkOfTarget(db, target.id)!;
}

/** 取消配对：电子书作品恢复成单独的一部 */
export function unpair(db: DB, link: LinkRow, now: number) {
  db.delete(documentLinks).where(eq(documentLinks.documentAssetId, link.documentAssetId)).run();
  if (link.active) touch(db, [link.sourceWorkId, link.targetWorkId], now);
}

const touch = (db: DB, ids: string[], now: number) => db.update(works).set({ updatedAt: now }).where(inArray(works.id, ids)).run();

/**
 * 按现状更新每个配对是否生效，变了的刷新两部作品的 updatedAt，客户端增量同步才收得到墓碑 / 恢复。
 * 扫描写库之后、后台每次修改之后调用；没有变化时什么都不写。
 * documentId：只看这一份文档的配对（刚配上时），配对多时不用全部查一遍
 */
export function syncPairs(db: DB, now = Date.now(), documentId?: string) {
  for (const link of db.select().from(documentLinks).where(documentId == null ? undefined : eq(documentLinks.documentAssetId, documentId)).all()) {
    const doc = db
      .select({ workId: episodes.workId })
      .from(assets)
      .innerJoin(episodes, eq(episodes.id, assets.episodeId))
      .innerJoin(works, eq(works.id, episodes.workId))
      .where(and(eq(assets.id, link.documentAssetId), isNull(assets.deletedAt), isNull(episodes.deletedAt), isNull(works.deletedAt)))
      .get();
    const sourceWorkId = doc?.workId ?? link.sourceWorkId;
    const active = doc != null && sourceWorkId !== link.targetWorkId && liveWork(db, link.targetWorkId) != null && !hasOwnMedia(db, sourceWorkId) && !isConverted(db, sourceWorkId);
    if (active === link.active && sourceWorkId === link.sourceWorkId) continue;
    db.update(documentLinks).set({ active, sourceWorkId }).where(eq(documentLinks.documentAssetId, link.documentAssetId)).run();
    touch(db, [...new Set([link.sourceWorkId, sourceWorkId, link.targetWorkId])], now);
  }
}

/**
 * 有声书详情里多出来的文档：配对的电子书作品里的全部文档（电子书本身 + 同一作品里的其他格式），连同它们所在的集。
 * 没有生效的配对时返回 null
 */
export function linkedDocuments(db: DB, targetWorkId: string) {
  const link = linkOfTarget(db, targetWorkId);
  if (!link?.active) return null;
  const list = ownAssets(db, link.sourceWorkId);
  const eps = db.select().from(episodes).where(and(eq(episodes.workId, link.sourceWorkId), isNull(episodes.deletedAt))).orderBy(asc(episodes.index)).all();
  return { bookId: link.documentAssetId, episodes: eps.filter((e) => list.some((a) => a.episodeId === e.id)), assets: list };
}

/** 有声书的集数加上配对来的文档所在的集：和详情里的 episodes 条数一致。只装文档，不算进 items */
export function withLinkedEpisodes(db: DB, counts: Map<string, EpisodeCount>): Map<string, EpisodeCount> {
  for (const target of pairedTargets(db).values()) {
    const n = counts.get(target);
    if (n) counts.set(target, { ...n, all: n.all + (linkedDocuments(db, target)?.episodes.length ?? 0) });
  }
  return counts;
}

/** 给后台作品页：这部有声书配的电子书 / 这部电子书配给了哪部有声书 */
export function pairingOf(db: DB, workId: string) {
  const [mine, into] = [linkOfTarget(db, workId), linkOfSource(db, workId)];
  /** exists：那部作品还在；删了、隐藏了是 false，后台就不给链接 */
  const brief = (id: string) => {
    const w = db.select({ title: works.title, author: works.author, deletedAt: works.deletedAt }).from(works).where(eq(works.id, id)).get();
    return { title: w?.title, author: w?.author, exists: w != null && w.deletedAt == null };
  };
  return {
    pairedEbook: mine ? { workId: mine.sourceWorkId, documentId: mine.documentAssetId, ...brief(mine.sourceWorkId), active: mine.active } : null,
    pairedInto: into ? { workId: into.targetWorkId, ...brief(into.targetWorkId), active: into.active } : null,
  };
}

/** 比书名用：去掉括号里的话、「有声书」这类词和标点，只留字母、数字、汉字 */
const plainTitle = (s: string) => {
  const strip = (x: string) => x.replace(/[^\p{L}\p{N}]/gu, "");
  const n = s.normalize("NFKC").toLowerCase();
  return strip(n.replace(/【[^】]*】|\([^)]*\)|\[[^\]]*\]/g, "").replace(/有声书|有声版|有声小说|电子书|完结版?|全集|播讲|朗读|audiobook|ebook|unabridged|epub|mp3/g, "")) || strip(n);
};

/** 两个书名有多像，0–1：一样是 1，一个包含另一个至少 0.6，其余看相邻两字重合多少 */
export function titleSimilarity(a: string, b: string): number {
  const [x, y] = [[...plainTitle(a)], [...plainTitle(b)]];
  if (x.length === 0 || y.length === 0) return 0;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  if (s.join("") === l.join("")) return 1;
  if (s.length > 1 && l.join("").includes(s.join(""))) return 0.6 + 0.3 * (s.length / l.length);
  const pairs = (c: string[]) => c.slice(1).map((ch, i) => c[i]! + ch);
  const left = pairs(l);
  let hit = 0;
  for (const p of pairs(s)) {
    const at = left.indexOf(p);
    if (at < 0) continue;
    left.splice(at, 1);
    hit++;
  }
  return (hit * 2) / Math.max(1, x.length + y.length - 2);
}

/**
 * 能配给这部有声书的电子书：没有自己的音视频、没配过、没转过也没在转。书名相近的在前，作者一样的加一点。
 * documentId 是默认当电子书的那份；定不下来时为空，要从 documents 里选
 */
export function pairCandidates(db: DB, target: { id: string; title: string; author: string | null }) {
  const rows = db
    .select({ work: works, asset: { id: assets.id, fileName: assets.fileName, mediaType: assets.mediaType, isBook: assets.isBook } })
    .from(assets)
    .innerJoin(episodes, eq(episodes.id, assets.episodeId))
    .innerJoin(works, eq(works.id, episodes.workId))
    .where(
      and(
        inArray(assets.mediaType, [...DOCUMENT_TYPES]),
        ne(assets.origin, "generated"),
        isNull(assets.deletedAt),
        isNull(episodes.deletedAt),
        isNull(works.deletedAt),
        ne(works.id, target.id),
        notExists(ownMedia(db, works.id)),
        notInArray(works.id, db.select({ id: documentLinks.sourceWorkId }).from(documentLinks)),
      ),
    )
    .orderBy(asc(episodes.index), asc(assets.sortOrder))
    .all();
  const converted = convertedDocuments(db, rows.map((r) => r.asset.id));
  const byWork = new Map<string, { work: (typeof rows)[number]["work"]; documents: (typeof rows)[number]["asset"][] }>();
  for (const { work, asset } of rows) {
    const c = byWork.get(work.id);
    if (c) c.documents.push(asset);
    else byWork.set(work.id, { work, documents: [asset] });
  }
  const author = target.author ? plainTitle(target.author) : "";
  return [...byWork.values()]
    .filter((c) => !c.documents.some((d) => converted.has(d.id)))
    .map((c) => {
      const title = titleSimilarity(target.title, c.work.title);
      return { ...c, documentId: defaultBook(c.documents)?.id ?? null, score: title + (title > 0 && author && c.work.author && plainTitle(c.work.author) === author ? 0.1 : 0) };
    })
    .sort((a, b) => b.score - a.score || a.work.title.localeCompare(b.work.title, "zh"));
}
