import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";
import { and, eq, gt, isNull } from "drizzle-orm";
import { adminSessions, devices } from "./db/schema";
import { getAccessMode, type AppContext } from "./context";
import { sha256 } from "./lib/crypto";
import { apiError } from "./lib/errors";
import { isSameOrigin } from "./lib/browser";

export type DeviceRow = typeof devices.$inferSelect;
export type ClientEnv = { Variables: { device: DeviceRow | null } };

export const ADMIN_COOKIE = "tingvia_admin";
/** 网页收听的设备令牌：HttpOnly，页面脚本读不到；只在客户端接口下发送 */
export const WEB_COOKIE = "tingvia_web";
export const WEB_COOKIE_PATH = "/api/v1";
const LAST_SEEN_THROTTLE_MS = 60_000;

/** 令牌对应的未吊销设备 */
export function deviceByToken(ctx: AppContext, token: string): DeviceRow | undefined {
  return ctx.db
    .select()
    .from(devices)
    .where(and(eq(devices.tokenHash, sha256(token)), isNull(devices.revokedAt)))
    .get();
}

/**
 * 请求带的设备令牌：`Authorization: Bearer` 优先，其次网页收听的 Cookie。
 * 资源 / 封面接口还接受 `?access_token=`（App 的 AVPlayer 等加不了请求头），网页收听不用它，免得令牌进浏览历史和代理日志。
 */
export function requestToken(c: Context, allowQueryToken = false): { token: string; via: "bearer" | "cookie" | "query" } | null {
  const header = c.req.header("authorization");
  const bearer = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (bearer) return { token: bearer, via: "bearer" };
  const cookie = getCookie(c, WEB_COOKIE);
  if (cookie) return { token: cookie, via: "cookie" };
  const query = allowQueryToken ? c.req.query("access_token") : undefined;
  if (query) return { token: query, via: "query" };
  return null;
}

/**
 * 客户端鉴权。public 模式下无 token 也放行；但带了无效 token 一律 401，让客户端知道自己已被吊销
 * （无效的 Cookie 顺手删掉，网页回到加入页）。
 * 用 Cookie 鉴权的写请求要来自本站页面（Sec-Fetch-Site / Origin），防跨站请求伪造；Bearer 不会被浏览器自动带上，不用查。
 */
export function clientAuth(ctx: AppContext, opts: { allowQueryToken?: boolean } = {}): MiddlewareHandler<ClientEnv> {
  return async (c, next) => {
    const found = requestToken(c, opts.allowQueryToken);

    if (!found) {
      if (getAccessMode(ctx) === "public") {
        c.set("device", null);
        return next();
      }
      return apiError(c, 401, "unauthorized", "需要设备令牌");
    }

    if (found.via === "cookie" && c.req.method !== "GET" && c.req.method !== "HEAD" && !isSameOrigin(c, ctx.config.trustProxy)) {
      return apiError(c, 403, "csrf", "请求不是从本站页面发出的");
    }

    const device = deviceByToken(ctx, found.token);
    if (!device) {
      if (found.via === "cookie") deleteCookie(c, WEB_COOKIE, { path: WEB_COOKIE_PATH });
      return apiError(c, 401, "invalid_token", "设备令牌无效或已被吊销");
    }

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
