import { sqliteTable, text, integer, real, index, uniqueIndex } from "drizzle-orm/sqlite-core";

// 时间统一存 Unix 毫秒。软删除（deletedAt）用于客户端增量同步时下发墓碑。

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const works = sqliteTable(
  "works",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    subtitle: text("subtitle"),
    author: text("author"),
    narrator: text("narrator"),
    description: text("description"),
    kind: text("kind", { enum: ["audiobook", "series", "course", "ebook", "mixed"] })
      .notNull()
      .default("mixed"),
    tags: text("tags", { mode: "json" }).$type<string[]>().notNull().default([]),
    // 系列名和卷号（第几部）：扫描从文件夹解析，管理员可改（overrides 含 "series"）
    seriesName: text("series_name"),
    seriesIndex: real("series_index"),
    coverPath: text("cover_path"),
    coverMime: text("cover_mime"),
    // upload：后台手动上传；library：媒体库扫描（集和资源由文件夹决定，文件只读）
    origin: text("origin", { enum: ["upload", "library"] }).notNull().default("upload"),
    libraryId: text("library_id"),
    // 作品文件夹（单文件作品为文件）相对媒体库根目录的路径
    libraryPath: text("library_path"),
    // 管理员在后台改过的字段（title、author、kind、cover、series），扫描不再覆盖
    overrides: text("overrides", { mode: "json" }).$type<string[]>().notNull().default([]),
    // 管理员隐藏的媒体库作品：对客户端等于删除，扫描不会恢复
    hiddenAt: integer("hidden_at"),
    createdAt: integer("created_at").notNull(),
    // 作品下任意集 / 资源变化都会刷新它，客户端据此决定是否重新拉详情
    updatedAt: integer("updated_at").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("works_updated_at").on(t.updatedAt), index("works_library").on(t.libraryId)],
);

export const episodes = sqliteTable(
  "episodes",
  {
    id: text("id").primaryKey(),
    workId: text("work_id")
      .notNull()
      .references(() => works.id),
    index: real("idx").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    // 媒体库作品：导入规则的合并键（去掉扩展名的相对路径，小写）
    libraryKey: text("library_key"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("episodes_work").on(t.workId, t.index)],
);

export type Chapter = { title: string; start: number; end: number };

export const assets = sqliteTable(
  "assets",
  {
    id: text("id").primaryKey(),
    episodeId: text("episode_id")
      .notNull()
      .references(() => episodes.id),
    role: text("role", { enum: ["primary", "variant", "attachment"] }).notNull(),
    mediaType: text("media_type", {
      enum: ["audio", "video", "pdf", "epub", "markdown", "docx", "text", "subtitle", "image", "other"],
    }).notNull(),
    mimeType: text("mime_type").notNull(),
    title: text("title"),
    fileName: text("file_name").notNull(),
    filePath: text("file_path").notNull(),
    fileSize: integer("file_size").notNull(),
    // 秒；仅音视频
    duration: real("duration"),
    chapters: text("chapters", { mode: "json" }).$type<Chapter[]>(),
    // 同组资源共用一条时间轴（视频 ↔ 音频续播）；附件为 null
    timelineGroup: text("timeline_group"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("assets_episode").on(t.episodeId)],
);

export const invites = sqliteTable(
  "invites",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    label: text("label"),
    // null = 不限次数
    maxUses: integer("max_uses"),
    uses: integer("uses").notNull().default(0),
    expiresAt: integer("expires_at"),
    createdAt: integer("created_at").notNull(),
    revokedAt: integer("revoked_at"),
  },
  (t) => [uniqueIndex("invites_code").on(t.code)],
);

export const devices = sqliteTable(
  "devices",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    inviteId: text("invite_id").references(() => invites.id),
    createdAt: integer("created_at").notNull(),
    lastSeenAt: integer("last_seen_at"),
    revokedAt: integer("revoked_at"),
  },
  (t) => [uniqueIndex("devices_token_hash").on(t.tokenHash)],
);

export const adminSessions = sqliteTable("admin_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
});

/** 媒体库：一个只读扫描的目录（server/README.md「媒体库」） */
export const libraries = sqliteTable(
  "libraries",
  {
    id: text("id").primaryKey(),
    // 绝对路径
    path: text("path").notNull(),
    name: text("name").notNull(),
    // 作品层级：1 = 每个一级文件夹是一部作品；2 = 作者/书名
    depth: integer("depth").notNull().default(1),
    // 来自 TINGVIA_LIBRARIES：后台不能删除
    fromEnv: integer("from_env", { mode: "boolean" }).notNull().default(false),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    // idle / scanning / offline（目录不在或为空，不做删除）/ held（大量文件消失，等待确认）
    status: text("status", { enum: ["idle", "scanning", "offline", "held", "error"] }).notNull().default("idle"),
    statusMessage: text("status_message"),
    lastScanAt: integer("last_scan_at"),
    lastScan: text("last_scan", { mode: "json" }).$type<Record<string, number>>(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("libraries_path").on(t.path)],
);

/** 媒体库里每个被识别的文件（图片除外）一行，主键就是资源 id。文件改名 / 移动时靠它把 id 搬到新路径上。 */
export const libraryFiles = sqliteTable(
  "library_files",
  {
    id: text("id").primaryKey(),
    libraryId: text("library_id").notNull(),
    relPath: text("rel_path").notNull(),
    size: integer("size").notNull(),
    mtimeMs: integer("mtime_ms").notNull(),
    // "dev:ino"，同一文件系统里改名 / 移动时不变
    devIno: text("dev_ino"),
    workId: text("work_id"),
    episodeId: text("episode_id"),
    // 文件不见了的时间：保留 30 天，期间回来就用回原来的 id
    missingSince: integer("missing_since"),
    // 元数据缓存；probedAt 为空表示需要（重新）读取
    probedAt: integer("probed_at"),
    duration: real("duration"),
    chapters: text("chapters", { mode: "json" }).$type<Chapter[]>(),
    metaTitle: text("meta_title"),
    metaAuthor: text("meta_author"),
    metaAlbum: text("meta_album"),
    hasArtwork: integer("has_artwork", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [uniqueIndex("library_files_path").on(t.libraryId, t.relPath)],
);

/** 首页推荐：App 首页顶部的推荐轮播（spec/openapi.yaml `/home`） */
export const featured = sqliteTable(
  "featured",
  {
    id: text("id").primaryKey(),
    workId: text("work_id")
      .notNull()
      .references(() => works.id),
    // 推荐语，可以为空
    blurb: text("blurb"),
    sortOrder: integer("sort_order").notNull(),
    // 显示时间段，都可选：没有开始时间 = 立即，没有结束时间 = 一直显示
    startsAt: integer("starts_at"),
    endsAt: integer("ends_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("featured_order").on(t.sortOrder)],
);

/** 服务器公告：App 首页最上面，每台设备看过收起后不再出现 */
export const notices = sqliteTable("notices", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  // 「去听」链接的作品，可选
  workId: text("work_id").references(() => works.id),
  startsAt: integer("starts_at"),
  endsAt: integer("ends_at"),
  // 管理员撤下的时间；重新发布时清空
  withdrawnAt: integer("withdrawn_at"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
