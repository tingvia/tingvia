// 客户端接口返回的数据（spec/openapi.yaml，对应 src/serialize.ts、src/routes/client.ts、src/routes/home.ts）。
// 手写的：协议加了字段，这里要跟着改。基础枚举和后台共用
import type { AccessMode, AssetRole, MediaType, WorkKind } from "../../admin/src/types";

export type { AccessMode, AssetRole, MediaType, WorkKind };

export type ServerInfo = {
  serverId: string;
  name: string;
  version: string;
  protocolVersion: string;
  accessMode: AccessMode;
  capabilities: string[];
  /** 这台服务器的地址（外网在前；不在局域网里的访客只拿到外网地址） */
  addresses?: { url: string; scope: "internet" | "lan" }[];
};

export type Me = { device: { id: string; name: string; createdAt: string } | null; accessMode: AccessMode };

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
  /** 真正的集数：不含只装着整部作品的文档的容器 */
  itemCount: number;
  updatedAt: string;
};

export type Chapter = { title: string; start: number };

export type Asset = {
  id: string;
  role: AssetRole;
  mediaType: MediaType;
  mimeType: string;
  title: string | null;
  fileName: string;
  fileSize: number;
  duration: number | null;
  chapters: Chapter[] | null;
  timelineGroup: string | null;
  streamUrl: string;
  downloadUrl: string;
  /** 属于这一集，还是整部作品（只有文档会是 work） */
  scope: "episode" | "work";
  /** 这部作品的电子书，至多一个 */
  isBook: boolean;
  /** 只有音频有：逐句时间的地址，没有就是 null */
  timelineUrl?: string | null;
  /** AI 合成的声音（服务端把电子书转成的），界面上要注明 */
  aiGenerated?: boolean;
  /** 合成的声音叫什么 */
  voice?: string | null;
};

/** 一段文字和它的前后文，在电子书里定位用 */
export type TextAnchor = { highlight: string; before?: string; after?: string };

export type Episode = {
  id: string;
  index: number;
  title: string;
  description: string | null;
  duration: number | null;
  /** documents：只装着整部作品的文档，不算一集。用 listenRead/structure.ts 的 items() 取真正的集 */
  role: "item" | "documents";
  /** 这一集对应电子书的哪一章（contents 的下标；对不上时 chapter 是 null） */
  text: { documentId: string; href: string; chapter: number | null } | null;
  assets: Asset[];
};

/** 电子书目录里的一章。state：ready 有音频，working 正在转，waiting 还没轮到，none 没有音频也没在转 */
export type BookChapter = {
  title: string;
  href: string;
  /** 几章在同一个文件里时，这一章从哪句开始；从文件开头开始的是 null */
  anchor: TextAnchor | null;
  chars: number;
  /** 合成的声音是哪一集、转到哪了。用户自己的录音看 recorded */
  episodeId: string | null;
  state: "ready" | "working" | "waiting" | "none";
  /** 这一章在用户自己的录音里的哪几段（秒，按念的先后）；没对上、没录是空的，老服务端没有这一项 */
  recorded?: { episodeId: string; start: number; end: number }[];
};

/** 电子书正在转成有声书（没在转是 null） */
export type Conversion = {
  status: "queued" | "running" | "paused" | "offline" | "error";
  done: number;
  total: number;
  etaSeconds: number | null;
  worker: string;
  voice: string;
};

export type WorkDetail = WorkSummary & {
  description: string | null;
  episodes: Episode[];
  /** 没有 EPUB 电子书、读不了、服务端还没读完时是 null */
  contents: BookChapter[] | null;
  conversion: Conversion | null;
};

export type Featured = { id: string; workId: string; blurb: string | null; startsAt: string | null; endsAt: string | null };
export type Notice = { id: string; title: string; body: string; workId: string | null; publishedAt: string; startsAt: string | null; endsAt: string | null };
export type HomeFeed = { featured: Featured[]; notices: Notice[] };
