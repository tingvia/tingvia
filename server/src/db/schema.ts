import { sqliteTable, text, integer, real, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { StoredVoice } from "../tts/providers";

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
    // 管理员在后台改过的字段（title、author、kind、cover、series、documents），扫描不再覆盖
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
    // documents：只装着属于整部作品的文档，是个容器，不算一集
    role: text("role", { enum: ["item", "documents"] }).notNull().default("item"),
    // generated：服务端把电子书的一章转成的音频，是真正的一集。扫描器只管 library 的集
    origin: text("origin", { enum: ["library", "generated"] }).notNull().default("library"),
    // 这一集对应电子书的哪一章：文档资源 id、文件在 EPUB 里的路径、第几章（0 起）
    textDocumentId: text("text_document_id"),
    textHref: text("text_href"),
    textChapter: integer("text_chapter"),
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
    // library：管理员给的文件（媒体库扫描到的、后台上传的）；generated：服务端自己生成的（有声版）。
    // 扫描器只管 library 的资源，生成的音频不会被当成消失的文件删掉
    origin: text("origin", { enum: ["library", "generated"] }).notNull().default("library"),
    // work：属于整部作品；episode：属于这一集。归属规则见 library/rules.ts 的 classifyDocuments
    scope: text("scope", { enum: ["episode", "work"] }).notNull().default("episode"),
    // 这部作品的电子书：一部作品至多一个，一定是 scope = work
    isBook: integer("is_book", { mode: "boolean" }).notNull().default(false),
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

/** 一章开头那句话和它的前后文（同一段里）。一个文件拆成几章时，靠它在文件里找分界；从文件开头开始的章是 null */
export type ChapterAnchor = { before: string; highlight: string; after: string };
/** 电子书的一章（顺序就是章节号）：能听的章，不含封面、版权页、目录页 */
export type BookChapter = { title: string; href: string; anchor: ChapterAnchor | null; chars: number };

/**
 * 「生成有声版」任务（README「生成有声版」）：把一份 EPUB 转成有声书。一次只跑一个，按创建顺序排队。
 * 一章一个音频，合成好就能听。进度按字数算；中间结果在 dataDir/generated/<文档资源 id>/<任务 id>/work 下，重启后从断点继续。
 */
export const ttsJobs = sqliteTable(
  "tts_jobs",
  {
    id: text("id").primaryKey(),
    documentAssetId: text("document_asset_id")
      .notNull()
      .references(() => assets.id),
    // 合成来源（设置里的 ttsSources 的 id）和当时的名称、模型，来源删了也能看出是用什么生成的
    sourceId: text("source_id").notNull(),
    sourceName: text("source_name").notNull(),
    model: text("model"),
    voice: text("voice").notNull(),
    // 声音的显示名（创建时选的那个来源给的）；内置语音按请求语言现查
    voiceName: text("voice_name"),
    language: text("language"),
    // queued 排队 / running 进行中 / paused 暂停 / error 出错 / done 完成 / cancelled 已取消
    status: text("status", { enum: ["queued", "running", "paused", "error", "done", "cancelled"] }).notNull().default("queued"),
    // running 时细分：preparing 下载模型 / synthesizing 合成 / merging 合并
    phase: text("phase", { enum: ["preparing", "synthesizing", "merging"] }),
    doneChars: integer("done_chars").notNull().default(0),
    totalChars: integer("total_chars").notNull().default(0),
    doneChapters: integer("done_chapters").notNull().default(0),
    totalChapters: integer("total_chapters").notNull().default(0),
    // 全部章节（顺序就是章节号），没合成的也在里面：客户端据此知道哪章还没好、从哪句开始
    chapters: text("chapters", { mode: "json" }).$type<BookChapter[]>(),
    // 已合成的音频时长（秒），估算剩余时间、显示用
    audioSeconds: real("audio_seconds").notNull().default(0),
    // 本次运行开始以来合成的字数和用时（毫秒），算速度用；暂停 / 重启后重新计
    runChars: integer("run_chars").notNull().default(0),
    runMs: integer("run_ms").notNull().default(0),
    // 出错原因：i18n 的 Msg（encode() 的 JSON），读的时候按请求语言生成
    error: text("error"),
    createdAt: integer("created_at").notNull(),
    startedAt: integer("started_at"),
    finishedAt: integer("finished_at"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("tts_jobs_status").on(t.status, t.createdAt), index("tts_jobs_document").on(t.documentAssetId)],
);

/** 帮忙转有声书的机器（tts/computers.ts）。断开后保留这一行：以前的任务要显示是哪台转的 */
export const ttsComputers = sqliteTable(
  "tts_computers",
  {
    // 任务的 source_id 就是它；agent 的等于 agent_tokens.id
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["computer", "agent"] }).notNull(),
    name: text("name").notNull(),
    // 只存哈希；agent 用自己的令牌，这里为空
    tokenHash: text("token_hash"),
    // 下面几个是它连上来时自己报的
    model: text("model"),
    voices: text("voices", { mode: "json" }).$type<StoredVoice[]>().notNull().default([]),
    program: text("program"),
    version: text("version"),
    createdAt: integer("created_at").notNull(),
    lastSeenAt: integer("last_seen_at"),
    revokedAt: integer("revoked_at"),
  },
  (t) => [uniqueIndex("tts_computers_token").on(t.tokenHash)],
);

/** 生成的音频资源 ↔ 它朗读的文档。一章一个音频、一集；第一次生成时好一章挂一章，重新生成时等新的全部完成再一次换掉 */
export const generatedAudio = sqliteTable(
  "generated_audio",
  {
    assetId: text("asset_id")
      .primaryKey()
      .references(() => assets.id),
    documentAssetId: text("document_asset_id")
      .notNull()
      .references(() => assets.id),
    jobId: text("job_id").notNull(),
    // 第几章（0 起），对应任务的 chapters
    chapter: integer("chapter").notNull().default(0),
    sourceName: text("source_name").notNull(),
    model: text("model"),
    voice: text("voice").notNull(),
    // 产物目录（dataDir/generated/<文档资源 id>/<任务 id>），每章一个 001.m4a 和 001.json（时间轴）
    dir: text("dir").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("generated_audio_document").on(t.documentAssetId)],
);

/** EPUB 的章节目录，解析一次存下来（作品详情每次都要，不能每次都解压）。key 变了（文件换了、解析规则改了）就重新解析 */
export const bookContents = sqliteTable("book_contents", {
  documentAssetId: text("document_asset_id").primaryKey(),
  key: text("key").notNull(),
  // null：这个 EPUB 读不了，不用每次都再试
  chapters: text("chapters", { mode: "json" }).$type<BookChapter[]>(),
  // 正文是哪种语言；null：不是中文也不是英文；encrypted：有加密，读不了
  language: text("language", { enum: ["zh", "en", "encrypted"] }),
});

/** 一章在录音里的一段（秒）；chapter 是目录里的第几章 */
export type RecordedSpan = { chapter: number; start: number; end: number };

/**
 * 「文字跟着录音走」：自己的录音和电子书对上。管理员（或 Agent）点过的作品一行，
 * 有这一行就一直保持最新：录音、电子书变了自动重做受影响的部分。
 */
export const followJobs = sqliteTable("follow_jobs", {
  workId: text("work_id")
    .primaryKey()
    .references(() => works.id),
  status: text("status", { enum: ["queued", "running", "paused", "done", "error"] }).notNull().default("queued"),
  // 正在下载模型
  downloading: integer("downloading", { mode: "boolean" }).notNull().default(false),
  // 最近一次运行听了多少秒录音、用了多少毫秒，算速度用
  runSeconds: real("run_seconds").notNull().default(0),
  runMs: integer("run_ms").notNull().default(0),
  // 出错原因：i18n 的 Msg（encode() 的 JSON）
  error: text("error"),
  // 排队的先后，和 tts_jobs 的 created_at 一起比
  queuedAt: integer("queued_at").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

/**
 * 一个录音文件的结果。听到的字和逐句时间在 dataDir/generated/follow/<作品 id>/<资源 id>.*；
 * audio_key 对不上就要重新听，text_key 对不上只要重新对（几秒钟），对不上的结果不给客户端
 */
export const followFiles = sqliteTable(
  "follow_files",
  {
    assetId: text("asset_id")
      .primaryKey()
      .references(() => assets.id),
    workId: text("work_id").notNull(),
    // 录音文件的大小和修改时间、听写模型
    audioKey: text("audio_key").notNull(),
    // 和哪份电子书的哪个版本对的；还没对过是 null
    textKey: text("text_key"),
    state: text("state", { enum: ["waiting", "running", "done", "mismatch", "error"] }).notNull().default("waiting"),
    // 听到第几秒了，中断后从这里接着
    heardSeconds: real("heard_seconds").notNull().default(0),
    // 念到了几句、对上了几句
    readSentences: integer("read_sentences").notNull().default(0),
    matchedSentences: integer("matched_sentences").notNull().default(0),
    spans: text("spans", { mode: "json" }).$type<RecordedSpan[]>().notNull().default([]),
    // 逐句时间的内容哈希，写在 timelineUrl 里：客户端按地址缓存
    version: text("version"),
    message: text("message"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("follow_files_work").on(t.workId)],
);

// Agent 令牌、改动记录、配对
export { agentConversions, agentTokens, changeBatches, changeEntries, documentLinks } from "../agents/schema";
