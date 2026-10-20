import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { and, eq, gt, isNull } from "drizzle-orm";
import { adminSessions, devices } from "./db/schema";
import { getAccessMode, type AppContext } from "./context";
import { sha256 } from "./lib/crypto";
import { apiError } from "./lib/errors";

export type DeviceRow = typeof devices.$inferSelect;
export type ClientEnv = { Variables: { device: DeviceRow | null } };

export const ADMIN_COOKIE = "tingvia_admin";
const LAST_SEEN_THROTTLE_MS = 60_000;

/**
 * 客户端鉴权。token 来自 `Authorization: Bearer`，资源 / 封面接口额外接受 `?access_token=`
 * （方便 AVPlayer、<img> 等无法加请求头的场景）。
 * public 模式下无 token 也放行；但带了无效 token 一律 401，让客户端知道自己已被吊销。
 */
export function clientAuth(ctx: AppContext, opts: { allowQueryToken?: boolean } = {}): MiddlewareHandler<ClientEnv> {
  return async (c, next) => {
    const header = c.req.header("authorization");
    let token = header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
    if (!token && opts.allowQueryToken) token = c.req.query("access_token") || undefined;

    if (!token) {
      if (getAccessMode(ctx) === "public") {
        c.set("device", null);
        return next();
      }
      return apiError(c, 401, "unauthorized", "需要设备令牌");
    }

    const device = ctx.db
      .select()
      .from(devices)
      .where(and(eq(devices.tokenHash, sha256(token)), isNull(devices.revokedAt)))
      .get();
    if (!device) return apiError(c, 401, "invalid_token", "设备令牌无效或已被吊销");

    const now = Date.now();
    if (!device.lastSeenAt || now - device.lastSeenAt > LAST_SEEN_THROTTLE_MS) {
      ctx.db.update(devices).set({ lastSeenAt: now }).where(eq(devices.id, device.id)).run();
    }
    c.set("device", device);
    return next();
  };
}

/** 管理后台鉴权：Cookie 会话；写操作额外要求自定义请求头，防 CSRF。 */
export function adminAuth(ctx: AppContext): MiddlewareHandler {
  return async (c, next) => {
    const token = getCookie(c, ADMIN_COOKIE);
    const session =
      token &&
      ctx.db
        .select()
        .from(adminSessions)
        .where(and(eq(adminSessions.tokenHash, sha256(token)), gt(adminSessions.expiresAt, Date.now())))
        .get();
    if (!session) return apiError(c, 401, "unauthorized", "请先登录");
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("x-tingvia-admin") !== "1") {
      return apiError(c, 403, "csrf", "缺少 X-Tingvia-Admin 请求头");
    }
    return next();
  };
}
