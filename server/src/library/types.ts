import type { libraries, libraryFiles } from "../db/schema";
import type { ImportPlan } from "./rules";

// 扫描各步之间传的数据：遍历 → Entry，分作品 → Draft，认领 → Claim，定好 id → Unit

export type LibraryRow = typeof libraries.$inferSelect;

export type Entry = { rel: string; size: number; mtimeMs: number; devIno: string };

/** 一部作品：作品文件夹（或单个文件）和它下面的文件 */
export type Group = {
  /** 相对媒体库根目录的作品文件夹（单文件作品为文件本身） */
  path: string;
  isFolder: boolean;
  /** 给导入规则的名字（文件夹作品即标题；带卷号的已去掉卷号） */
  name: string;
  /** 作者那一级的文件夹名：没有内嵌作者时当作者 */
  authorHint: string | null;
  seriesName: string | null;
  seriesIndex: number | null;
  /** 相对作品文件夹的路径 → 条目 */
  files: Map<string, Entry>;
};

/** 分好集、还没定 id 的作品 */
export type Draft = Group & { plan: ImportPlan };

export type Unit = Draft & {
  workId: string;
  /** 作品、集、资源的 id 都是这次新生成的：库里还没有任何相关的行 */
  fresh: boolean;
  /** 集的合并键 → 集 id */
  episodeIds: Map<string, string>;
  /** 相对作品文件夹的路径 → 资源 id */
  assetIds: Map<string, string>;
};

/** library_files 的一行；chapters 是没解析的 JSON（几万行都解析一遍很慢，大多数用不上） */
export type FileRow = Omit<typeof libraryFiles.$inferSelect, "chapters"> & { chapters: string | null };

/** 每个文件认领到的资源 id；prev 是认领到的旧记录 */
export type Claim<R = FileRow> = { id: string; prev: R | null; changed: boolean };
