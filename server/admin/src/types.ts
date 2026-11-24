// 后台接口返回的数据（对应 src/routes/admin.ts、src/routes/home.ts、src/serialize.ts）。
// 手写的：改了服务端的返回字段，这里要跟着改。

export type WorkKind = "audiobook" | "series" | "course" | "ebook" | "mixed";
export type AssetRole = "primary" | "variant" | "attachment";
export type MediaType = "audio" | "video" | "pdf" | "epub" | "markdown" | "image" | "other";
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
  lastScan: { added: number; moved: number; modified: number; removed: number; ms: number } | null;
  works: number;
  files: number;
};

export type DirListing = { path: string; parent: string | null; dirs: { name: string; path: string }[] };

export type Invite = {
  id: string;
  code: string;
  label: string | null;
  maxUses: number | null;
  uses: number;
  expiresAt: string | null;
  createdAt: string;
  status: "active" | "expired" | "used_up" | "revoked";
  joinUrl: string;
};

export type Device = { id: string; name: string; inviteId: string | null; createdAt: string; lastSeenAt: string | null; revokedAt: string | null };

export type Settings = {
  serverId: string;
  name: string;
  accessMode: AccessMode;
  devicePairing: boolean;
  publicUrl: string;
  publicUrlLocked: boolean;
  lanUrls: string[];
  lanUrlsLocked: boolean;
  lanSuggestions: string[];
  addresses: { url: string; scope: "lan" | "internet" }[];
};

export type ServerInfo = { serverId: string; name: string; version: string };
