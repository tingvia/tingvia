import { Hono, type Context } from "hono";
import { and, asc, eq, gt, gte, isNull, or, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { assets, devices, episodes, invites, works } from "../db/schema";
import { getAccessMode, getAddresses, getDevicePairing, getServerName, PROTOCOL_VERSION, SERVER_VERSION, type AppContext } from "../context";
import { clientAuth, type ClientEnv } from "../auth";
import { inviteCode, newId, normalizeCode, randomToken, sha256 } from "../lib/crypto";
import { apiError, rateLimited } from "../lib/errors";
import { langOf, t } from "../i18n";
import { fileResponse } from "../lib/range";
import { RateLimiter } from "../lib/rate-limit";
import { clientIp, isLanClient, rateKey } from "../lib/client-ip";
import { servablePath } from "../lib/safe-path";
import { episodeCounts, workDetail, workSummary } from "../serialize";
import { homeFeed } from "./home";

const PAGE_DEFAULT = 100;
const PAGE_MAX = 500;
const SEARCH_DEFAULT = 50;
const SEARCH_MAX = 200;
const PAIR_CODE_TTL_MS = 10 * 60_000;

export function clientRoutes(ctx: AppContext) {
  const app = new Hono<ClientEnv>();
  const joinLimiter = new RateLimiter(10, 60_000);
  const pairLimiter = new RateLimiter(10, 3600_000);
  const auth = clientAuth(ctx);
  const mediaAuth = clientAuth(ctx, { allowQueryToken: true });

  app.get("/server/info", (c) => {
    const probe = probeAnswer(c.req.header("x-tingvia-probe"));
    // 这个接口不用鉴权：局域网地址只告诉自己人（public 模式、带有效令牌、本来就在局域网里），
    // 不把内网 IP 暴露到公网。客户端加入后第一次同步就会带令牌拿到完整列表。
    // probe 不算：知道设备 id 不代表知道令牌，服务端验证不了，只有客户端能核对回答
    const all = getAddresses(ctx, c.req.url);
    const insider = getAccessMode(ctx) === "public" || hasValidToken(c.req.header("authorization")) || isLanClient(c, ctx.config.trustProxy);
    const addresses = insider ? all : all.filter((a) => a.scope === "internet");
    return c.json({
      serverId: ctx.serverId,
      name: getServerName(ctx),
      version: SERVER_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      accessMode: getAccessMode(ctx),
      capabilities: ["range", "chapters", "multi-asset", "addresses", "home"],
      ...(addresses.length > 0 && { addresses }),
      ...probe,
    });
  });

  function hasValidToken(header: string | undefined): boolean {
    const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) return false;
    return ctx.db.select({ id: devices.id }).from(devices).where(and(eq(devices.tokenHash, sha256(token)), isNull(devices.revokedAt))).get() != null;
  }

  /**
   * 客户端换地址前验证这里真的是它加入过的服务端，而不是同一个局域网 IP 上的别人（spec/openapi.yaml「多个地址」）：
   * 请求头 `X-Tingvia-Probe: <deviceId>.<随机数>`，返回 HMAC-SHA256(key = sha256(令牌) 的十六进制, 随机数)。
   * 服务端只存 sha256(令牌)，冒充者不知道它，算不出来；整个过程不发送令牌。
   */
  function probeAnswer(header: string | undefined): { probe?: string } {
    const m = header?.match(/^([^.]{1,64})\.([A-Za-z0-9_-]{8,128})$/);
    if (!m) return {};
    const device = ctx.db.select().from(devices).where(and(eq(devices.id, m[1]!), isNull(devices.revokedAt))).get();
    if (!device) return {};
    return { probe: new Bun.CryptoHasher("sha256", device.tokenHash).update(m[2]!).digest("hex") };
  }

  app.post("/auth/join", async (c) => {
    const ipKey = rateKey(clientIp(c, ctx.config.trustProxy));
    if (!joinLimiter.take(ipKey)) return rateLimited(c, joinLimiter.retryAfter(ipKey));

    const body = await c.req.json<{ code?: string; deviceName?: string }>().catch(() => null);
    const code = normalizeCode(body?.code ?? "");
    const deviceName = (body?.deviceName ?? "").trim().slice(0, 100) || t(langOf(c), "未命名设备");
    if (!code) return apiError(c, 400, "invalid_request", "缺少邀请码");

    const now = Date.now();
    // 私密模式：每个邀请码只能用一次。切到私密之前建的多次邀请码也按一次算
    const singleUse = getAccessMode(ctx) === "private";
    const result = ctx.db.transaction((tx) => {
      const invite = tx
        .select()
        .from(invites)
        .where(and(eq(invites.code, code), isNull(invites.revokedAt)))
        .get();
      if (!invite) return null;
      if (invite.expiresAt != null && invite.expiresAt <= now) return null;
      if (invite.maxUses != null && invite.uses >= invite.maxUses) return null;
      if (singleUse && invite.uses >= 1) return null;

      const token = randomToken();
      const deviceId = newId();
      tx.insert(devices)
        .values({ id: deviceId, name: deviceName, tokenHash: sha256(token), inviteId: invite.id, createdAt: now, lastSeenAt: now })
        .run();
      tx.update(invites).set({ uses: invite.uses + 1 }).where(eq(invites.id, invite.id)).run();
      return { token, deviceId };
    });

    if (!result) return apiError(c, 403, "invalid_code", "邀请码无效、已过期或已用完");
    return c.json({ ...result, serverId: ctx.serverId, name: getServerName(ctx) });
  });

  app.get("/auth/me", auth, (c) => {
    const d = c.get("device");
    return c.json({
      device: d ? { id: d.id, name: d.name, createdAt: new Date(d.createdAt).toISOString() } : null,
      accessMode: getAccessMode(ctx),
    });
  });

  /**
   * 已加入的设备为新设备（如家里的 Apple TV）生成一次性、10 分钟有效的加入码；新设备用它走 `/auth/join` 拿自己的令牌。
   * public 模式不需要加入码，返回 code: null。
   */
  app.post("/auth/pair", auth, (c) => {
    if (getAccessMode(ctx) === "public") return c.json({ code: null, expiresAt: null });
    const d = c.get("device")!;
    if (!getDevicePairing(ctx)) return apiError(c, 403, "pairing_disabled", "服务器不允许设备配对新设备，请让管理员在后台生成邀请码");
    if (!pairLimiter.take(d.id)) return rateLimited(c, pairLimiter.retryAfter(d.id));
    const now = Date.now();
    const code = inviteCode();
    const expiresAt = now + PAIR_CODE_TTL_MS;
    ctx.db.insert(invites).values({ id: newId(), code, label: t(langOf(c), "由 {device} 配对", { device: d.name }), maxUses: 1, expiresAt, createdAt: now }).run();
    return c.json({ code, expiresAt: new Date(expiresAt).toISOString() });
  });

  /** 设备主动退出（删除源时调用） */
  app.post("/auth/leave", auth, (c) => {
    const d = c.get("device");
    if (d) ctx.db.update(devices).set({ revokedAt: Date.now() }).where(eq(devices.id, d.id)).run();
    return c.body(null, 204);
  });

  /**
   * 作品列表，按 (updatedAt, id) 升序分页。
   * 带 `since`（上次同步的 serverTime）时返回期间变更过的作品，包括已删除的墓碑。
   */
  app.get("/works", auth, (c) => {
    const since = c.req.query("since");
    const sinceMs = since ? Date.parse(since) : NaN;
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || PAGE_DEFAULT, 1), PAGE_MAX);
    const cursor = decodeCursor(c.req.query("cursor"));

    const conds = [];
    // 用 >=：同一毫秒内的变更宁可重复下发也不能漏
    if (Number.isFinite(sinceMs)) conds.push(gte(works.updatedAt, sinceMs));
    else conds.push(isNull(works.deletedAt));
    if (cursor) {
      conds.push(or(gt(works.updatedAt, cursor.t), and(eq(works.updatedAt, cursor.t), gt(works.id, cursor.id))));
    }

    const serverTime = new Date().toISOString();
    const rows = ctx.db
      .select()
      .from(works)
      .where(and(...conds))
      .orderBy(asc(works.updatedAt), asc(works.id))
      .limit(limit + 1)
      .all();
    const page = rows.slice(0, limit);
    const counts = episodeCounts(ctx.db, page.map((w) => w.id));
    const last = page.at(-1);

    return c.json({
      items: page.map((w) => workSummary(w, counts.get(w.id) ?? 0)),
      nextCursor: rows.length > limit && last ? encodeCursor(last.updatedAt, last.id) : null,
      serverTime,
    });
  });

  app.get("/works/:id", auth, (c) => {
    const w = ctx.db
      .select()
      .from(works)
      .where(and(eq(works.id, c.req.param("id")), isNull(works.deletedAt)))
      .get();
    if (!w) return apiError(c, 404, "not_found", "作品不存在");
    return c.json(workDetail(ctx.db, w));
  });

  app.get("/works/:id/cover", mediaAuth, async (c) => {
    const w = ctx.db.select().from(works).where(eq(works.id, c.req.param("id"))).get();
    const path = w?.coverPath && w.deletedAt == null ? await servablePath(ctx, w.coverPath) : null;
    if (!path) return apiError(c, 404, "not_found", "没有封面");
    return fileResponse(c.req.raw, path, { mime: w!.coverMime ?? "image/jpeg" });
  });

  /** 首页推荐和公告：客户端每次同步时整份拉取，替换本地缓存 */
  app.get("/home", auth, (c) => c.json(homeFeed(ctx.db)));

  app.get("/search", auth, (c) => {
    const q = (c.req.query("q") ?? "").trim();
    if (!q) return c.json({ items: [] });
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || SEARCH_DEFAULT, 1), SEARCH_MAX);
    const pattern = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const esc = (col: SQLiteColumn) => sql`${col} LIKE ${pattern} ESCAPE '\\'`;
    const rows = ctx.db
      .select()
      .from(works)
      .where(and(isNull(works.deletedAt), or(esc(works.title), esc(works.subtitle), esc(works.author), esc(works.narrator))))
      .orderBy(asc(works.title))
      .limit(limit)
      .all();
    const counts = episodeCounts(ctx.db, rows.map((w) => w.id));
    return c.json({ items: rows.map((w) => workSummary(w, counts.get(w.id) ?? 0)) });
  });

  const serveAsset = (download: boolean) =>
    async (c: Context<ClientEnv>) => {
      // 作品、集也要还在：隐藏的媒体库作品只标记了作品，资源行本身没有删除
      const a = ctx.db
        .select({ filePath: assets.filePath, mimeType: assets.mimeType, fileName: assets.fileName })
        .from(assets)
        .innerJoin(episodes, eq(episodes.id, assets.episodeId))
        .innerJoin(works, eq(works.id, episodes.workId))
        .where(and(eq(assets.id, c.req.param("id") ?? ""), isNull(assets.deletedAt), isNull(episodes.deletedAt), isNull(works.deletedAt)))
        .get();
      const path = a && (await servablePath(ctx, a.filePath));
      if (!a || !path) return apiError(c, 404, "not_found", "资源不存在");
      return fileResponse(c.req.raw, path, { mime: a.mimeType, downloadName: download ? a.fileName : undefined });
    };

  app.on(["GET", "HEAD"], "/assets/:id/stream", mediaAuth, serveAsset(false));
  app.on(["GET", "HEAD"], "/assets/:id/download", mediaAuth, serveAsset(true));

  return app;
}

function encodeCursor(t: number, id: string) {
  return Buffer.from(`${t}:${id}`).toString("base64url");
}

function decodeCursor(raw: string | undefined): { t: number; id: string } | null {
  if (!raw) return null;
  const s = Buffer.from(raw, "base64url").toString();
  const i = s.indexOf(":");
  const t = Number(s.slice(0, i));
  return i > 0 && Number.isFinite(t) ? { t, id: s.slice(i + 1) } : null;
}
