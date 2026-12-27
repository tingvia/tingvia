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
  /** 真正的一集有几个：不算只装着整部作品的文档的容器 */
  itemCount: number;
  updatedAt: string;
  origin: "upload" | "library";
  libraryId: string | null;
  libraryPath: string | null;
  overrides: string[];
  /** 能不能转成有声书（或换个声音重新转） */
  convertible: boolean;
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
  /** work：属于整部作品的文档（电子书、附件），不在集里列 */
  scope: "episode" | "work";
  isBook: boolean;
  /** library：管理员给的文件；generated：服务端生成的有声版 */
  origin: "library" | "generated";
  /** 转好的章：朗读的文档、来源和声音（后台注明 AI 合成） */
  generated: { jobId: string; documentAssetId: string; sourceName: string; model: string | null; voice: string } | null;
};

export type Episode = {
  id: string;
  index: number;
  title: string;
  description: string | null;
  duration: number | null;
  /** documents：里面只有整部作品的文档，不算一集，目录里不列 */
  role: "item" | "documents";
  /** generated：电子书转出来的一章 */
  origin: "library" | "generated";
  assets: Asset[];
};

/** 电子书的一章；state：ready 转好了，working / waiting 正在转、还没轮到，none 没在转 */
export type BookChapter = { title: string; chars: number; episodeId: string | null; state: "ready" | "working" | "waiting" | "none" };

export type ConversionStatus = "queued" | "running" | "paused" | "offline" | "error";
export type Conversion = { status: ConversionStatus; done: number; total: number; etaSeconds: number | null; worker: string; voice: string; sourceKind: JobSourceKind };

/** 作品里的一份文档；episodeId：文件挂在哪一集上（属于整部作品的也有） */
export type WorkDocument = { assetId: string; fileName: string; title: string | null; mediaType: MediaType; fileSize: number; episodeId: string; episodeTitle: string };

export type WorkSound = {
  kind: "own" | "generated" | "none";
  files: number;
  seconds: number;
  bytes: number;
  generated: { jobId: string; model: string | null; worker: string; voice: string; createdAt: string } | null;
  /** 现在能不能转成有声书（或换个声音重新转） */
  convertible: boolean;
  reason: { code: string; message: string } | null;
  /** 正在进行或停下来的那次 */
  jobId: string | null;
};

/** 详情里没有 convertible，看 sound.convertible */
/** Agent 做的配对：这部有声书配的电子书 / 这部电子书配给了哪部。active 为 false：有一边不在了或不合适了，暂时不生效 */
export type Pairing = { workId: string; title?: string; author?: string | null; active: boolean; /** 那部作品还在；删了、隐藏了是 false */ exists: boolean };

export type WorkDetail = Omit<WorkSummary, "convertible"> & {
  description: string | null;
  episodes: Episode[];
  /** 只有电子书是 EPUB、读得出目录时有 */
  contents: BookChapter[] | null;
  conversion: Conversion | null;
  sound: WorkSound;
  ebook: WorkDocument | null;
  attachments: { work: WorkDocument[]; episode: WorkDocument[] };
  /** 文档的位置手动改过，不再自动判断 */
  documentsPinned: boolean;
  pairedEbook: (Pairing & { documentId: string }) | null;
  pairedInto: Pairing | null;
};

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

// ───────────── 生成有声版（src/routes/tts.ts） ─────────────

export type TtsSourceKind = "openai" | "worker" | "builtin";

export type TtsSource = {
  id: string;
  name: string;
  kind: TtsSourceKind;
  baseUrl: string;
  model: string | null;
  voice: string | null;
  hasKey: boolean;
  keyHint: string | null;
  createdAt: string;
  /** 转出 1 小时声音要几秒，按最近一次算；没转过是 null */
  secondsPerAudioHour: number | null;
};

/** 内置语音（这台服务器自己合成）：能不能用、模型下了没有 */
export type TtsBuiltin = TtsSource & { unsupported: string | null; state: "absent" | "downloading" | "ready"; downloadedBytes: number; totalBytes: number };

/** 能选的来源：自己添加的在前（音质更好），内置语音在后 */
export type TtsSources = { items: TtsSource[]; builtin: TtsBuiltin; computers: TtsComputer[]; ffmpeg: boolean };

/** 主动连上来帮忙转的电脑 */
export type TtsComputer = {
  id: string;
  kind: "computer";
  name: string;
  /** 两分钟内有动静 */
  online: boolean;
  /** 从来没连上来过是 null */
  lastSeenAt: string | null;
  createdAt: string;
  model: string | null;
  program: string | null;
  version: string | null;
  voices: Voice[];
  currentJobId: string | null;
  /** 没转完的一共几本 */
  jobs: number;
  secondsPerAudioHour: number | null;
};
/** 每个地址一条连接命令；没生成时密钥处是 {token} */
export type ComputerConnect = { url: string; scope: "lan" | "internet"; command: string };

export type Voice = { id: string; name: string; language: string | null; gender: string | null };

export type TtsEstimate = { title: string | null; language: "zh" | "en"; /** null：看着不是中文也不是英文 */ spoken: "zh" | "en" | null; chapters: number; chars: number; seconds: number };

export type TtsJobStatus = "queued" | "running" | "paused" | "error" | "done" | "cancelled";

/** any：还没有电脑来领；null：转它的那台已经删了、断开了 */
export type JobSourceKind = TtsSourceKind | "computer" | "agent" | "any" | null;

export type TtsJob = {
  id: string;
  documentAssetId: string;
  fileName: string | null;
  episodeTitle: string | null;
  workId: string | null;
  workTitle: string | null;
  sourceId: string;
  sourceName: string;
  model: string | null;
  voice: string;
  /** 声音的显示名 */
  voiceName: string;
  language: string | null;
  status: TtsJobStatus;
  sourceKind: JobSourceKind;
  /** 停下来是因为连不上来源 */
  offline: boolean;
  phase: "preparing" | "synthesizing" | null;
  chapters: { title: string; chars: number; state: "ready" | "working" | "waiting" }[];
  doneChars: number;
  totalChars: number;
  doneChapters: number;
  totalChapters: number;
  audioSeconds: number;
  expectedSeconds: number;
  remainingSeconds: number | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

/** 「文字跟着录音走」 */
export type FollowStatus = "none" | "queued" | "downloading" | "running" | "paused" | "done" | "error";
export type FollowFile = { episodeId: string; assetId: string; title: string; state: "waiting" | "running" | "done" | "mismatch" | "error"; matched: number | null; message: string | null };
export type Follow = {
  available: boolean;
  reason: "no_ebook" | "not_epub" | "no_audio" | "language" | "encrypted" | "unsupported" | null;
  /** 按界面语言写好的：为什么不能做、为什么停下来 */
  message: string | null;
  status: FollowStatus;
  /** 录音的秒数 */
  done: number;
  total: number;
  etaSeconds: number | null;
  /** 念到的句子里对上了多少，0–1 */
  matched: number | null;
  files: FollowFile[];
};
/** 有声版页：这台服务器正在做、排着的「文字跟着录音走」，和转书排一个队 */
export type FollowWork = Pick<Follow, "done" | "total" | "etaSeconds"> & { workId: string; workTitle: string; status: "queued" | "downloading" | "running"; queuedAt: string };

/** 能配给一部有声书的电子书。documentId 为空：有好几份文档，要从 documents 里选一份 */
export type PairCandidate = { id: string; title: string; author: string | null; coverUrl: string | null; updatedAt: string; documentId: string | null; documents: { assetId: string; fileName: string; mediaType: MediaType }[] };

// ───────────── Agent ─────────────

export type AgentClient = "claude-code" | "codex" | "claude-desktop" | "other";
/** 查看总是允许，不在里面 */
export type AgentPermission = "organize" | "convert";

export type Agent = {
  id: string;
  client: AgentClient;
  name: string | null;
  permissions: AgentPermission[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  activeConversions: number;
};

export type AgentSnippet = { client: AgentClient; format: "shell" | "toml" | "json" | "text"; file: string | null; text: string };
/** 每个服务器地址一份；没创建时密钥处是 {token} */
export type AgentConnect = { url: string; scope: "lan" | "internet"; snippets: AgentSnippet[] };

export type ChangeField = "title" | "subtitle" | "author" | "narrator" | "description" | "kind" | "tags" | "series" | "cover" | "ebook" | "documents";

export type ChangeBatch = {
  id: string;
  title: string;
  note: string | null;
  agent: { id: string; client: AgentClient; name: string | null; revoked: boolean } | null;
  createdAt: string;
  updatedAt: string;
  works: number;
  changes: number;
  fields: Partial<Record<ChangeField, number>>;
  status: "applied" | "partly_undone" | "undone";
};

export type KeptReason = "edited_by_admin" | "changed_by_batch" | "changed" | "converted" | "work_gone" | "cannot_restore";

/** before / after / current 的形状跟着 field 走，见 pages/Changes.tsx 的 Value */
export type Change = { id: number; field: ChangeField; before: unknown; after: unknown; state: "undone" | "undoable" | "kept"; reason: KeptReason | null; current?: unknown; createdAt: string };

export type ChangeBatchDetail = ChangeBatch & {
  undoableWorks: number;
  keptWorks: number;
  items: { workId: string; title: string; currentTitle: string | null; coverUrl: string | null; changes: Change[] }[];
  nextCursor: string | null;
};
