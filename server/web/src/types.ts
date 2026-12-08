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

export type Featured = { id: string; workId: string; blurb: string | null; startsAt: string | null; endsAt: string | null };
export type Notice = { id: string; title: string; body: string; workId: string | null; publishedAt: string; startsAt: string | null; endsAt: string | null };
export type HomeFeed = { featured: Featured[]; notices: Notice[] };
