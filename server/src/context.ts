import { mkdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import type { Config } from "./config";
import { getSetting, openDatabase, setSetting, type DB } from "./db";
import { isLoopback, lanFallbackUrls } from "./lib/lan";
import { newId, randomToken } from "./lib/crypto";
import { LibraryManager } from "./library";
import { TtsManager } from "./tts";
import { FollowManager } from "./follow";
import { adminSessions } from "./db/schema";
import { relativizeManagedPaths } from "./lib/managed-path";
import { backfillDocuments } from "./library/documents";
import { backfillMediaTypes } from "./media/backfill";

/** 文档和 docker-compose 示例里的占位密码（去掉首尾空白后小写比较）。NAS 安装向导和套件脚本拒绝同一份名单（test/wizard.test.ts 对照） */
export const PLACEHOLDER_PASSWORDS = new Set(["换成你的密码", "换成你自己的密码", "change-me", "changeme", "password", "your-password"]);

export const ACCESS_MODES = ["invite", "private", "public"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

export type AppContext = {
  config: Config;
  db: DB;
  serverId: string;
  libraries: LibraryManager;
  tts: TtsManager;
  /** 文字跟着录音走 */
  follow: FollowManager;
};

export const PROTOCOL_VERSION = "1.4";
/** 服务端实现版本，和 package.json 一致（单文件二进制里也能读到：编译时内联） */
export const SERVER_VERSION: string = pkg.version;

export async function createContext(config: Config, log: (msg: string) => void = console.log): Promise<AppContext> {
  mkdirSync(config.mediaDir, { recursive: true });
  const db = openDatabase(config.dbPath);
  // 老版本给上传的资源、封面存了绝对路径：改成相对数据目录 media 的，数据目录挪了位置也能找到
  const relativized = relativizeManagedPaths(db);
  if (relativized > 0) log(`[tingvia] Changed ${relativized} uploaded file path(s) to be relative to the data directory`);
  const retyped = backfillMediaTypes(db);
  if (retyped > 0) log(`[tingvia] Updated the type of ${retyped} uploaded Word, text or subtitle file(s)`);

  // 1.2 以前上传的作品还没标记哪些文档属于整部作品：升级后补一次。媒体库的作品由启动时的扫描补
  if (!getSetting(db, "documentsBackfilled")) {
    const placed = backfillDocuments(db);
    setSetting(db, "documentsBackfilled", "1");
    if (placed > 0) log(`[tingvia] Sorted out the documents of ${placed} uploaded title(s)`);
  }

  let serverId = getSetting(db, "serverId");
  if (!serverId) {
    serverId = newId();
    setSetting(db, "serverId", serverId);
    setSetting(db, "name", config.defaultServerName);
    setSetting(db, "accessMode", "invite");
  }

  // 文档、docker-compose 里的占位密码没改就启动：不能让一个公开的字符串成为真正的管理员密码
  let envPassword = config.adminPassword;
  if (envPassword && PLACEHOLDER_PASSWORDS.has(envPassword.trim().toLowerCase())) {
    log("[tingvia] Warning: TINGVIA_ADMIN_PASSWORD is still the placeholder from the example, so it was ignored and a random password is used instead. Set a password of your own.");
    envPassword = null;
  }
  const reset = config.resetAdminPassword;
  if (reset || !getSetting(db, "adminPasswordHash")) {
    const password = envPassword ?? randomToken(12);
    setSetting(db, "adminPasswordHash", await Bun.password.hash(password));
    if (reset) {
      db.delete(adminSessions).run();
      log("[tingvia] Admin password reset because TINGVIA_RESET_ADMIN_PASSWORD is set; all admin sessions were signed out. Remove this environment variable once you can sign in.");
    }
    if (!envPassword) {
      log(`[tingvia] Generated ${reset ? "a new" : "an initial"} admin password: ${password}  (change it in the admin after signing in)`);
    }
  }

  await applyPasswordResetFile(db, config.dataDir, log);

  const libraries = new LibraryManager(db, {
    dataDir: config.dataDir,
    cacheDir: config.cacheDir,
    envPaths: config.libraries,
    defaultPath: config.defaultLibrary,
    watchDebounceMs: config.watchDebounceMs,
    scanIntervalMinutes: config.scanIntervalMinutes,
    log,
  });
  libraries.syncEnv();
  libraries.syncDefault();
  libraries.importPending(join(config.dataDir, "pending-libraries"));
  // 任务不在这里开始跑（index.ts 启动后调用 tts.start()），测试里创建上下文不会自己跑起来
  const tts = new TtsManager(db, { dataDir: config.dataDir, ffmpeg: config.ffmpeg, launcher: config.ttsLauncher, log });
  const follow = new FollowManager(db, tts, { dataDir: config.dataDir, launcher: config.ttsLauncher, log });
  libraries.onScanned = () => follow.sync();

  return { config, db, serverId, libraries, tts, follow };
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

/**
 * 写进邀请的地址：同 getAddresses，只是什么都没设置、又在本机用 localhost 打开后台时，换成这台电脑的局域网地址
 * （别的设备打不开 localhost）。查不到局域网地址时照旧。
 * `/server/info` 不走这里：用 localhost 连上来的客户端就该继续用 localhost。
 */
export function getInviteAddresses(ctx: AppContext, requestUrl: string): ServerAddress[] {
  const all = getAddresses(ctx, requestUrl);
  if (all.length !== 1 || all[0]!.url !== new URL(requestUrl).origin || !isLoopback(requestUrl)) return all;
  // 主动把 localhost 填成对外地址的，照他填的来
  if (ctx.config.publicUrl ?? getSetting(ctx.db, "publicUrl") ?? getLanUrls(ctx)[0]) return all;
  const lan = lanFallbackUrls(ctx.config.port);
  return lan.length ? lan.map((url) => ({ url, scope: "lan" as const })) : all;
}

/** 忘记管理员密码时，NAS 套件脚本（群晖升级向导）或用户自己把新密码写进数据目录里的这个文件 */
export const PASSWORD_RESET_FILE = "reset-admin-password";

/**
 * 飞牛 config_callback 把「应用设置 → 重设管理员密码」里的值写到这个文件。和 reset-admin-password 不同：
 * 向导的值之后每次回调（比如改授权目录）都可能还带着，所以只有和上次向导交过的值不同时才重设——
 * 否则管理员在后台改过密码后，一次无关的回调就会把密码改回向导里的旧值。上次的值用 argon2 记在数据库（wizardPasswordHash），
 * 后台改密码不动它：想再用向导重设，要填一个和上次不同的密码（向导说明里写了）
 */
export const WIZARD_PASSWORD_FILE = "wizard-admin-password";
/** 0.10.3 以前的飞牛版本已经交过这个值（旧记号对得上）：只记下来，不重设。config_callback 升级后第一次回调时写 */
export const WIZARD_PASSWORD_KNOWN_FILE = "wizard-admin-password.known";

/** 处理过或读不了的文件记下来（按文件），免得每 15 秒重设一次、把刚登录的人踢出去，或反复刷同一条日志 */
const lastResetStamps = new Map<string, string>();

/** 读出重设文件里的密码；没有、读不了或这个版本已经处理过时返回 null */
function readResetFile(file: string, log: (msg: string) => void): string | null {
  let stamp: string;
  try {
    const st = statSync(file);
    // chmod / chown 只改 ctime：照日志提示改了权限之后要能重新读
    stamp = `${st.ino}:${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
  } catch {
    return null;
  }
  if (lastResetStamps.get(file) === stamp) return null;
  try {
    return readFileSync(file, "utf8").replace(/\r?\n$/, "");
  } catch (e) {
    // 典型情况：NAS 的脚本以 root 写了这个文件、权限 600，服务端（应用用户）读不了。不记日志的话完全看不出为什么没重设
    lastResetStamps.set(file, stamp);
    log(`[tingvia] Couldn't read ${file}: ${(e as Error).message}. Password not reset; make the file readable by the user running Tingvia`);
    return null;
  }
}

function removeResetFile(file: string, log: (msg: string) => void) {
  try {
    unlinkSync(file);
    lastResetStamps.delete(file);
  } catch (e) {
    try {
      const st = statSync(file);
      lastResetStamps.set(file, `${st.ino}:${st.mtimeMs}:${st.ctimeMs}:${st.size}`);
    } catch {}
    log(`[tingvia] Couldn't delete ${file}: ${(e as Error).message}. Please delete it manually`);
  }
}

/** 设管理员密码、让所有后台登录失效；太短的、示例里的占位密码不用，返回 false */
export async function setAdminPassword(db: DB, password: string): Promise<boolean> {
  if (password.length < 8 || PLACEHOLDER_PASSWORDS.has(password.trim().toLowerCase())) return false;
  setSetting(db, "adminPasswordHash", await Bun.password.hash(password));
  db.delete(adminSessions).run();
  return true;
}

async function resetAdminPassword(db: DB, password: string, file: string, log: (msg: string) => void): Promise<boolean> {
  if (password.length < 8) log(`[tingvia] The new password in ${file} is shorter than 8 characters; password not reset`);
  else if (PLACEHOLDER_PASSWORDS.has(password.trim().toLowerCase())) log(`[tingvia] ${file} still contains a placeholder password from the examples; password not reset`);
  else if (await setAdminPassword(db, password)) {
    log(`[tingvia] Admin password reset from ${basename(file)}; all admin sessions were signed out`);
    return true;
  }
  return false;
}

/**
 * 数据目录里有 reset-admin-password（内容就是新密码，只去掉结尾的换行）：重设管理员密码、让所有后台登录失效，然后删掉文件。
 * 飞牛向导写的 wizard-admin-password 同理，但和上次向导的值相同时不重设（见 WIZARD_PASSWORD_FILE）。
 * 启动时看一次，运行中每 15 秒看一次（index.ts），不用重启服务。返回是否重设了
 */
export async function applyPasswordResetFile(db: DB, dataDir: string, log: (msg: string) => void = console.log): Promise<boolean> {
  let ok = false;

  const known = join(dataDir, WIZARD_PASSWORD_KNOWN_FILE);
  const knownPassword = readResetFile(known, log);
  if (knownPassword !== null) {
    setSetting(db, "wizardPasswordHash", await Bun.password.hash(knownPassword));
    removeResetFile(known, log);
  }

  const wizard = join(dataDir, WIZARD_PASSWORD_FILE);
  const wizardPassword = readResetFile(wizard, log);
  if (wizardPassword !== null) {
    const last = getSetting(db, "wizardPasswordHash");
    if (last && (await Bun.password.verify(wizardPassword, last))) {
      // 回调带着上次的值（改授权目录等），不是新的重设请求
    } else {
      ok = await resetAdminPassword(db, wizardPassword, wizard, log);
      if (ok) setSetting(db, "wizardPasswordHash", await Bun.password.hash(wizardPassword));
    }
    removeResetFile(wizard, log);
  }

  const file = join(dataDir, PASSWORD_RESET_FILE);
  const password = readResetFile(file, log);
  if (password !== null) {
    if (await resetAdminPassword(db, password, file, log)) ok = true;
    removeResetFile(file, log);
  }
  return ok;
}
