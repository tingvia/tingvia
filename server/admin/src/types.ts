// 后台接口返回的数据（对应 src/routes/admin.ts、src/routes/home.ts、src/serialize.ts）。
// 手写的：改了服务端的返回字段，这里要跟着改。

export type WorkKind = "audiobook" | "series" | "course" | "ebook" | "mixed";
export type AssetRole = "primary" | "variant" | "attachment";
export type MediaType = "audio" | "video" | "pdf" | "epub" | "markdown" | "docx" | "text" | "subtitle" | "image" | "other";
export type AccessMode = "invite" | "private" | "public";

export type WorkSummary = {
  id: string;
  title: string;
  subtitle: string | null;
  author: string | null;
  narrator: string | null;
  kind: WorkKind;
  tags: string[];
  seriesName: string | null;
  seriesIndex: number | null;
  coverUrl: string | null;
  episodeCount: number;
  updatedAt: string;
  origin: "upload" | "library";
  libraryId: string | null;
  libraryPath: string | null;
  overrides: string[];
};

export type Asset = {
  id: string;
  role: AssetRole;
  mediaType: MediaType;
  mimeType: string;
  title: string | null;
  fileName: string;
  fileSize: number;
  duration: number | null;
  chapters: { title: string; start: number }[] | null;
  timelineGroup: string | null;
};

export type Episode = {
  id: string;
  index: number;
  title: string;
  description: string | null;
  duration: number | null;
  assets: Asset[];
};

export type WorkDetail = WorkSummary & { description: string | null; episodes: Episode[] };

export type WorkBrief = { id: string; title: string; author: string | null; deleted: boolean; coverUrl: string | null; updatedAt: string };

export type HomeStatus = "live" | "scheduled" | "ended" | "withdrawn" | "unavailable";

export type Featured = {
  id: string;
  workId: string;
  blurb: string | null;
  startsAt: string | null;
  endsAt: string | null;
  sortOrder: number;
  work: WorkBrief | null;
  status: HomeStatus;
};

export type Notice = {
  id: string;
  title: string;
  body: string;
  workId: string | null;
  publishedAt: string;
  startsAt: string | null;
  endsAt: string | null;
  withdrawnAt: string | null;
  work: WorkBrief | null;
  status: HomeStatus;
};

export type LibraryStatus = "idle" | "scanning" | "offline" | "held" | "error";

export type Library = {
  id: string;
  path: string;
  name: string;
  depth: number;
  fromEnv: boolean;
  enabled: boolean;
  status: LibraryStatus;
  statusMessage: string | null;
  progress: { phase: "walk" | "metadata"; done: number; total: number } | null;
  watch: { ok: boolean; error: string | null } | null;
  lastScanAt: string | null;
  /** 最后三个是后来加的，之前扫描留下的记录里没有。unreadable（读不了的文件）已经写进 statusMessage */
  lastScan: { added: number; moved: number; modified: number; removed: number; ms: number; unreadable?: number; skippedLinks?: number; skippedFiles?: number } | null;
  works: number;
  files: number;
};

export type DirEntry = { name: string; path: string; readable: boolean };
export type DirListing = { path: string; parent: string | null; dirs: DirEntry[] };
/** 目录选择器的起点：NAS 套件里是共享文件夹列表（含未授权的），其他环境 places 为 null */
export type FsPlaces = { nas: "synology" | "fnos" | null; places: DirEntry[] | null };

export type Invite = {
  id: string;
  code: string;
  label: string | null;
  maxUses: number | null;
  uses: number;
  expiresAt: string | null;
  createdAt: string;
  status: "active" | "expired" | "used_up" | "revoked";
  /** App 的 tingvia://join 链接 */
  joinUrl: string;
  /** 邀请网页（二维码、复制链接用它）：没装 App 也打得开 */
  inviteUrl: string;
};

export type Device = { id: string; name: string; inviteId: string | null; createdAt: string; lastSeenAt: string | null; revokedAt: string | null };

export type Settings = {
  serverId: string;
  name: string;
  accessMode: AccessMode;
  devicePairing: boolean;
  /** 实际在用的对外地址（没设置过时是请求的地址） */
  publicUrl: string;
  /** 保存过的对外地址，没设置过是空串 */
  publicUrlSaved: string;
  /** 没设置时的默认值（请求的地址） */
  publicUrlDefault: string;
  publicUrlLocked: boolean;
  lanUrls: string[];
  lanUrlsLocked: boolean;
  lanSuggestions: string[];
  addresses: { url: string; scope: "lan" | "internet" }[];
};

export type ServerInfo = { serverId: string; name: string; version: string };
