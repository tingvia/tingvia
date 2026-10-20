import { mkdirSync } from "node:fs";
import pkg from "../package.json" with { type: "json" };
import type { Config } from "./config";
import { getSetting, openDatabase, setSetting, type DB } from "./db";
import { newId, randomToken } from "./lib/crypto";
import { LibraryManager } from "./library";

export const ACCESS_MODES = ["invite", "private", "public"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

export type AppContext = {
  config: Config;
  db: DB;
  serverId: string;
  libraries: LibraryManager;
};

export const PROTOCOL_VERSION = "1.0";
/** 服务端实现版本，和 package.json 一致（单文件二进制里也能读到：编译时内联） */
export const SERVER_VERSION: string = pkg.version;

export async function createContext(config: Config, log: (msg: string) => void = console.log): Promise<AppContext> {
  mkdirSync(config.mediaDir, { recursive: true });
  const db = openDatabase(config.dbPath);

  let serverId = getSetting(db, "serverId");
  if (!serverId) {
    serverId = newId();
    setSetting(db, "serverId", serverId);
    setSetting(db, "name", config.defaultServerName);
    setSetting(db, "accessMode", "invite");
  }

  if (!getSetting(db, "adminPasswordHash")) {
    const password = config.adminPassword ?? randomToken(12);
    setSetting(db, "adminPasswordHash", await Bun.password.hash(password));
    if (!config.adminPassword) {
      log(`[tingvia] 已生成管理员初始密码：${password}  （登录后台后请尽快修改）`);
    }
  }

  const libraries = new LibraryManager(db, {
    dataDir: config.dataDir,
    cacheDir: config.cacheDir,
    envPaths: config.libraries,
    watchDebounceMs: config.watchDebounceMs,
    scanIntervalMinutes: config.scanIntervalMinutes,
    log,
  });
  libraries.syncEnv();

  return { config, db, serverId, libraries };
}

export function getServerName(ctx: AppContext): string {
  return getSetting(ctx.db, "name") ?? ctx.config.defaultServerName;
}

export function getAccessMode(ctx: AppContext): AccessMode {
  const mode = getSetting(ctx.db, "accessMode");
  return (ACCESS_MODES as readonly string[]).includes(mode ?? "") ? (mode as AccessMode) : "invite";
}

/**
 * 已加入的设备能不能给新设备生成一次性加入码（`POST /auth/pair`，见 spec/openapi.yaml）。
 * 后台没设置过时按访问模式：invite 允许，private 不允许（每台设备都要管理员放行）；public 不需要加入码。
 */
export function getDevicePairing(ctx: AppContext): boolean {
  const v = getSetting(ctx.db, "devicePairing");
  if (v === "on") return true;
  if (v === "off") return false;
  return getAccessMode(ctx) !== "private";
}

/** 生成二维码用的对外地址：环境变量 > 后台设置 > 请求 origin */
export function getPublicUrl(ctx: AppContext, requestUrl: string): string {
  return ctx.config.publicUrl ?? getSetting(ctx.db, "publicUrl") ?? new URL(requestUrl).origin;
}

export type AddressScope = "lan" | "internet";
export type ServerAddress = { url: string; scope: AddressScope };

/** 局域网地址：环境变量 > 后台设置 */
export function getLanUrls(ctx: AppContext): string[] {
  if (ctx.config.lanUrls) return ctx.config.lanUrls;
  try {
    const v = JSON.parse(getSetting(ctx.db, "lanUrls") ?? "[]");
    return Array.isArray(v) ? v.filter((u): u is string => typeof u === "string") : [];
  } catch {
    return [];
  }
}

/** 私有 IP、localhost、.local 算局域网；其余（含 Tailscale 的 100.64/10，哪儿都能连）算外网 */
export function addressScope(url: string): AddressScope {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return "internet";
  }
  if (host === "localhost" || host.endsWith(".local") || host === "::1") return "lan";
  if (/^(fc|fd|fe80)/.test(host) && host.includes(":")) return "lan";
  const m = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return "lan";
  }
  return "internet";
}

/**
 * 服务端的全部地址（spec/openapi.yaml「多个地址」）：对外地址 + 局域网地址。都没设置时用这次请求的 origin。
 * 外网地址排在前面：老客户端只认二维码里的第一个地址，外网地址在家也能用的可能性最大。
 */
export function getAddresses(ctx: AppContext, requestUrl: string): ServerAddress[] {
  const pub = ctx.config.publicUrl ?? getSetting(ctx.db, "publicUrl");
  const all: ServerAddress[] = [];
  const add = (url: string, scope: AddressScope) => {
    if (!all.some((a) => a.url === url)) all.push({ url, scope });
  };
  if (pub) add(pub, addressScope(pub));
  for (const u of getLanUrls(ctx)) add(u, "lan");
  if (all.length === 0) {
    const origin = new URL(requestUrl).origin;
    add(origin, addressScope(origin));
  }
  return [...all.filter((a) => a.scope === "internet"), ...all.filter((a) => a.scope === "lan")];
}
