import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// Agent：令牌、改动记录、配对。由 db/schema.ts 一起导出。
// 不加指向 works / assets 的外键：避免和 db/schema.ts 循环引用；作品和资源只软删除，不会留下悬空的 id。

export const AGENT_PERMISSIONS = ["organize", "convert"] as const;
export type AgentPermission = (typeof AGENT_PERMISSIONS)[number];
export const AGENT_CLIENTS = ["claude-code", "codex", "claude-desktop", "other"] as const;
export type AgentClient = (typeof AGENT_CLIENTS)[number];

/** 接入的 Agent。令牌只存哈希，创建时给一次；断开后保留这一行，改动记录里还要显示是谁改的 */
export const agentTokens = sqliteTable(
  "agent_tokens",
  {
    id: text("id").primaryKey(),
    client: text("client", { enum: AGENT_CLIENTS }).notNull().default("other"),
    // 用户起的名字，如「我的 MacBook」
    name: text("name"),
    tokenHash: text("token_hash").notNull(),
    // 查看总是有，不写在里面
    permissions: text("permissions", { mode: "json" }).$type<AgentPermission[]>().notNull().default([]),
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
  },
  (t) => [uniqueIndex("agent_tokens_hash").on(t.tokenHash)],
);

/** 一批改动：Agent 自己写标题和说明，可以整批撤销 */
export const changeBatches = sqliteTable(
  "change_batches",
  {
    id: text("id").primaryKey(),
    tokenId: text("token_id")
      .notNull()
      .references(() => agentTokens.id),
    title: text("title").notNull(),
    note: text("note"),
    createdAt: integer("created_at").notNull(),
    // 最后一次改动的时间
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("change_batches_updated").on(t.updatedAt)],
);

/**
 * 改动明细：一部作品的一个字段一行。seq 递增，撤销时据此判断「后来又被改过」。
 * batchId 为空的是管理员在后台改的：只有 Agent 改过的字段才记，用来让撤销认出它
 */
export const changeEntries = sqliteTable(
  "change_entries",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    batchId: text("batch_id").references(() => changeBatches.id),
    workId: text("work_id").notNull(),
    // 改之前的书名：作品以后改名、删掉了也看得出是哪一部
    workTitle: text("work_title").notNull(),
    field: text("field").notNull(),
    before: text("before", { mode: "json" }).$type<unknown>(),
    after: text("after", { mode: "json" }).$type<unknown>(),
    // 改之前这个字段是不是已经不受扫描管（works.overrides）：不是的话撤销时交还给扫描
    hadOverride: integer("had_override", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
    undoneAt: integer("undone_at"),
  },
  (t) => [index("change_entries_batch").on(t.batchId, t.seq), index("change_entries_work").on(t.workId, t.field)],
);

/**
 * 配对：一份电子书（文档资源）→ 有声书作品。文件和 id 都不动。
 * active：现在是否生效（电子书作品、有声书都还在）；生效时电子书作品不再单独下发。由 links.ts 的 syncPairs 维护
 */
export const documentLinks = sqliteTable(
  "document_links",
  {
    documentAssetId: text("document_asset_id").primaryKey(),
    targetWorkId: text("target_work_id").notNull(),
    // 文档现在所在的作品（文件挪了文件夹会变）
    sourceWorkId: text("source_work_id").notNull(),
    active: integer("active", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("document_links_target").on(t.targetWorkId), index("document_links_source").on(t.sourceWorkId)],
);

/** 哪些有声版是 Agent 排的：限制一个令牌同时最多排几本 */
export const agentConversions = sqliteTable("agent_conversions", {
  jobId: text("job_id").primaryKey(),
  tokenId: text("token_id")
    .notNull()
    .references(() => agentTokens.id),
  // 排好时没指定谁来转、后来被 Agent 领走的：退回时放回队列。否则是领书时才建的，退回就取消
  adopted: integer("adopted", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at").notNull(),
});
