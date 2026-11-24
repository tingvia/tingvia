import { join, resolve } from "node:path";

export type Config = {
  port: number;
  dataDir: string;
  dbPath: string;
  mediaDir: string;
  // 可写缓存（媒体库的内嵌封面等），删掉会在下次扫描时重建
  cacheDir: string;
  // 媒体库目录（TINGVIA_LIBRARIES，分号分隔），只读扫描
  libraries: string[];
  // 定时全量对账的间隔（分钟），0 = 关闭
  scanIntervalMinutes: number;
  // 文件系统监听：收到变化后等多久再扫描（毫秒）；null = 关闭监听
  watchDebounceMs: number | null;
  // 对外地址，用于生成邀请二维码；未设置时取请求的 origin
  publicUrl: string | null;
  // 局域网地址（TINGVIA_LAN_URL，分号分隔）；设置后后台不可改
  lanUrls: string[] | null;
  // 在反向代理后面：客户端 IP 取 X-Forwarded-For 的最后一跳，https 判断看 X-Forwarded-Proto
  trustProxy: boolean;
  // 首次启动时的管理员密码；未设置则随机生成并打印到日志
  adminPassword: string | null;
  // TINGVIA_RESET_ADMIN_PASSWORD=1：启动时把管理员密码重设成 TINGVIA_ADMIN_PASSWORD（没设就随机生成），并让所有后台登录失效
  resetAdminPassword: boolean;
  defaultServerName: string;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const dataDir = resolve(env.TINGVIA_DATA_DIR ?? "./data");
  return {
    port: Number(env.PORT ?? env.TINGVIA_PORT ?? 8080),
    dataDir,
    dbPath: env.TINGVIA_DB_PATH ?? join(dataDir, "tingvia.db"),
    mediaDir: join(dataDir, "media"),
    cacheDir: join(dataDir, "cache"),
    libraries: (env.TINGVIA_LIBRARIES ?? "")
      .split(";")
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => resolve(p)),
    scanIntervalMinutes: Math.max(0, Number(env.TINGVIA_SCAN_INTERVAL ?? 24 * 60) || 0),
    watchDebounceMs: env.TINGVIA_WATCH === "0" ? null : Math.max(0, Number(env.TINGVIA_WATCH_DEBOUNCE_MS ?? 10_000)),
    publicUrl: env.TINGVIA_PUBLIC_URL?.replace(/\/+$/, "") || null,
    lanUrls: env.TINGVIA_LAN_URL
      ? env.TINGVIA_LAN_URL.split(";").map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean)
      : null,
    trustProxy: env.TINGVIA_TRUST_PROXY === "1" || env.TINGVIA_TRUST_PROXY === "true",
    adminPassword: env.TINGVIA_ADMIN_PASSWORD || null,
    resetAdminPassword: env.TINGVIA_RESET_ADMIN_PASSWORD === "1" || env.TINGVIA_RESET_ADMIN_PASSWORD === "true",
    defaultServerName: env.TINGVIA_SERVER_NAME ?? "Tingvia",
  };
}
