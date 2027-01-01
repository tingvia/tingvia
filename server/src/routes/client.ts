import { Hono, type Context } from "hono";
import { and, asc, eq, gt, gte, isNull, or, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { assets, devices, episodes, generatedAudio, invites, works } from "../db/schema";
import { getAccessMode, getAddresses, getDevicePairing, getServerName, PROTOCOL_VERSION, SERVER_VERSION, type AppContext } from "../context";
import { clientAuth, deviceByToken, requestToken, WEB_COOKIE, WEB_COOKIE_PATH, type ClientEnv } from "../auth";
import { deleteCookie, setCookie } from "hono/cookie";
import { describeBrowser, isHttps, isSameOrigin } from "../lib/browser";
import { inviteCode, newId, normalizeCode, randomToken, sha256 } from "../lib/crypto";
import { apiError, rateLimited } from "../lib/errors";
import { langOf, t } from "../i18n";
import { fileResponse } from "../lib/range";
import { jsonBody } from "../lib/body";
import { RateLimiter } from "../lib/rate-limit";
import { behindUntrustedProxy, clientIp, isLanClient, rateKey, sharesProxyIp } from "../lib/client-ip";
import { servablePath } from "../lib/safe-path";
import { join } from "node:path";
import { storedToAbsolute } from "../lib/managed-path";
import { episodeCounts, workDetail, workSummary } from "../serialize";
import { assetResponse } from "./asset-file";
import { homeFeed } from "./home";
import { chapterFile } from "../tts/attach";
import { linkedDocuments, notPaired, pairedTargets, withLinkedEpisodes } from "../agents/links";
import { WebLoginStore } from "../lib/web-login";

const PAGE_DEFAULT = 100;
const PAGE_MAX = 500;
const SEARCH_DEFAULT = 50;
const SEARCH_MAX = 200;
const PAIR_CODE_TTL_MS = 10 * 60_000;
/** 网页收听的 Cookie 有效期：设备令牌本身不过期，取浏览器允许的上限（400 天），撤销设备即失效 */
const WEB_COOKIE_MAX_AGE = 400 * 24 * 3600;

export function clientRoutes(ctx: AppContext) {
  const app = new Hono<ClientEnv>();
  const joinLimiter = new RateLimiter(10, 60_000);
  // 自动采用的代理头可能是伪造的，换着 IP 就绕过了按来源的限流：这类请求另外共用一个总数
  const proxiedJoins = new RateLimiter(100, 60_000);
  const proxiedWebLogins = new RateLimiter(100, 60_000);
  const pairLimiter = new RateLimiter(10, 3600_000);
  /** 扫码登录的二维码：一个 IP 每分钟 10 个（页面 5 分钟才刷新一次） */
  const webLoginLimiter = new RateLimiter(10, 60_000);
  const webLogins = new WebLoginStore();
  const auth = clientAuth(ctx);
  const mediaAuth = clientAuth(ctx, { allowQueryToken: true });

  app.get("/server/info", (c) => {
    const probe = probeAnswer(c.req.header("x-tingvia-probe"));
    // 这个接口不用鉴权：局域网地址只告诉自己人（public 模式、带有效令牌、本来就在局域网里），
    // 不把内网 IP 暴露到公网。客户端加入后第一次同步就会带令牌拿到完整列表。
    // probe 不算：知道设备 id 不代表知道令牌，服务端验证不了，只有客户端能核对回答
    const all = getAddresses(ctx, c.req.url);
    const insider = getAccessMode(ctx) === "public" || hasValidToken(c) || isLanClient(c, ctx.config.trustProxy);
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

  function hasValidToken(c: Context): boolean {
    const found = requestToken(c);
    return found != null && deviceByToken(ctx, found.token) != null;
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
    if (behindUntrustedProxy(c, ctx.config.trustProxy) && !proxiedJoins.take("all")) return rateLimited(c, proxiedJoins.retryAfter("all"));

    const body = await jsonBody<{ code?: string; deviceName?: string; cookie?: boolean }>(c, { code: "string", deviceName: "string", cookie: "boolean" });
    if (body instanceof Response) return body;
    const code = normalizeCode(body.code ?? "");
    // 网页收听（cookie: true）：令牌放进 HttpOnly Cookie，不出现在响应体里，页面脚本拿不到；
    // 只接受本站页面发起的请求，别的网站不能让访客悄悄用别人的邀请码加入。设备名按浏览器起，后台设备列表里看得出是哪台电脑
    const web = body.cookie === true;
    if (web && !isSameOrigin(c, ctx.config.trustProxy)) return apiError(c, 403, "csrf", "请求不是从本站页面发出的");
    const lang = langOf(c);
    const browser = describeBrowser(c.req.header("user-agent") ?? "");
    const fallbackName = web ? (browser ? t(lang, "浏览器 · {browser}", { browser }) : t(lang, "浏览器")) : t(lang, "未命名设备");
    const deviceName = (body.deviceName ?? "").trim().slice(0, 100) || fallbackName;
    if (!code) return apiError(c, 400, "invalid_request", "缺少邀请码");

    const result = redeemInvite(code, deviceName);
    if (!result) return apiError(c, 403, "invalid_code", "邀请码无效、已过期或已用完");
    if (web) {
      setWebCookie(c, result.token);
      return c.json({ deviceId: result.deviceId, serverId: ctx.serverId, name: getServerName(ctx) });
    }
    return c.json({ ...result, serverId: ctx.serverId, name: getServerName(ctx) });
  });

  /** 用邀请码建设备、发令牌；码无效、过期、用完返回 null */
  function redeemInvite(code: string, deviceName: string): { token: string; deviceId: string } | null {
    const now = Date.now();
    // 私密模式：每个邀请码只能用一次。切到私密之前建的多次邀请码也按一次算
    const singleUse = getAccessMode(ctx) === "private";
    return ctx.db.transaction((tx) => {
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
  }

  function setWebCookie(c: Context, token: string) {
    setCookie(c, WEB_COOKIE, token, {
      httpOnly: true,
      sameSite: "Lax",
      path: WEB_COOKIE_PATH,
      secure: isHttps(c, ctx.config.trustProxy),
      maxAge: WEB_COOKIE_MAX_AGE,
    });
  }

  /** 已加入的设备给新设备开一个一次性加入码（/auth/pair、扫码登录共用），备注「由 <设备> 配对」 */
  function pairingCode(c: Context, deviceName: string): { code: string; expiresAt: number } {
    const now = Date.now();
    const code = inviteCode();
    const expiresAt = now + PAIR_CODE_TTL_MS;
    ctx.db.insert(invites).values({ id: newId(), code, label: t(langOf(c), "由 {device} 配对", { device: deviceName }), maxUses: 1, expiresAt, createdAt: now }).run();
    return { code, expiresAt };
  }

  // ---- 网页扫码登录（spec/openapi.yaml「/auth/web-login」）----
  // 浏览器发起 → 二维码 tingvia://web-login?sid=&id= → 已加入的 App 扫码、确认 → 浏览器轮询取走，拿到它自己的令牌（Cookie）。
  // 和 /auth/pair 同一个开关（devicePairing）：private 模式默认不允许，后台没开就只能输邀请码。

  app.post("/auth/web-login", (c) => {
    if (!isSameOrigin(c, ctx.config.trustProxy)) return apiError(c, 403, "csrf", "请求不是从本站页面发出的");
    if (getAccessMode(ctx) === "public") return apiError(c, 400, "invalid_request", "这台服务器不需要加入，直接打开就能收听");
    if (!getDevicePairing(ctx)) return apiError(c, 403, "pairing_disabled", "服务器不允许扫码登录，请输入管理员给的邀请码");
    const ipKey = rateKey(clientIp(c, ctx.config.trustProxy));
    if (!webLoginLimiter.take(ipKey)) return rateLimited(c, webLoginLimiter.retryAfter(ipKey));
    if (behindUntrustedProxy(c, ctx.config.trustProxy) && !proxiedWebLogins.take("all")) return rateLimited(c, proxiedWebLogins.retryAfter("all"));
    const created = webLogins.create(describeBrowser(c.req.header("user-agent") ?? ""), isLanClient(c, ctx.config.trustProxy), sharesProxyIp(c, ctx.config.trustProxy) ? null : ipKey);
    if (!created) return rateLimited(c, 60);
    const { request, secret } = created;
    const link = `tingvia://web-login?sid=${encodeURIComponent(ctx.serverId)}&id=${request.id}`;
    return c.json({ id: request.id, secret, link, expiresAt: new Date(request.expiresAt).toISOString() });
  });

  /** 浏览器轮询：确认了就用加入码建设备、写 Cookie；拒绝、过期、不存在都告诉它，让它换一个二维码 */
  app.post("/auth/web-login/poll", async (c) => {
    if (!isSameOrigin(c, ctx.config.trustProxy)) return apiError(c, 403, "csrf", "请求不是从本站页面发出的");
    const body = await c.req.json<{ id?: unknown; secret?: unknown }>().catch(() => null);
    if (typeof body?.id !== "string" || typeof body?.secret !== "string") return apiError(c, 400, "invalid_request", "缺少参数");
    const r = webLogins.owned(body.id, body.secret);
    if (!r) return c.json({ status: "expired" });
    if (r.status === "pending") return c.json({ status: "pending" });
    webLogins.delete(r.id);
    if (r.status === "denied" || !r.code) return c.json({ status: "denied" });
    const lang = langOf(c);
    const name = r.browser ? t(lang, "浏览器 · {browser}", { browser: r.browser }) : t(lang, "浏览器");
    const result = redeemInvite(r.code, name);
    // 加入码 10 分钟有效、比请求长，正常不会失效；后台在这期间作废了它就按拒绝算
    if (!result) return c.json({ status: "denied" });
    setWebCookie(c, result.token);
    return c.json({ status: "approved", deviceId: result.deviceId, serverId: ctx.serverId, name: getServerName(ctx) });
  });

  /** App 扫码后先看是哪个浏览器，给用户确认 */
  app.get("/auth/web-login/:id", auth, (c) => {
    const r = webLogins.get(c.req.param("id"));
    if (!r || r.status !== "pending") return apiError(c, 404, "not_found", "二维码已过期，请在网页上刷新后重扫");
    return c.json({ browser: r.browser || null, lan: r.lan, expiresAt: new Date(r.expiresAt).toISOString() });
  });

  /** App 确认或拒绝。确认要能配对新设备（devicePairing），和 /auth/pair 同一个限额 */
  app.post("/auth/web-login/:id", auth, async (c) => {
    const d = c.get("device");
    // public 模式没有设备（也不需要扫码登录）
    if (!d) return apiError(c, 403, "pairing_disabled", "这台服务器不需要加入，直接打开就能收听");
    const body = await c.req.json<{ approve?: unknown }>().catch(() => null);
    if (typeof body?.approve !== "boolean") return apiError(c, 400, "invalid_request", "缺少参数");
    const r = webLogins.get(c.req.param("id"));
    if (!r || r.status !== "pending") return apiError(c, 404, "not_found", "二维码已过期，请在网页上刷新后重扫");
    if (!body.approve) {
      r.status = "denied";
      return c.body(null, 204);
    }
    if (!getDevicePairing(ctx)) return apiError(c, 403, "pairing_disabled", "服务器不允许设备配对新设备，请让管理员在后台生成邀请码");
    if (!pairLimiter.take(d.id)) return rateLimited(c, pairLimiter.retryAfter(d.id));
    r.code = pairingCode(c, d.name).code;
    r.approvedBy = d.name;
    r.status = "approved";
    return c.body(null, 204);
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
    const { code, expiresAt } = pairingCode(c, d.name);
    return c.json({ code, expiresAt: new Date(expiresAt).toISOString() });
  });

  /** 设备主动退出（App 删除源、网页退出登录时调用）；网页的 Cookie 一并删掉 */
  app.post("/auth/leave", auth, (c) => {
    const d = c.get("device");
    if (d) ctx.db.update(devices).set({ revokedAt: Date.now() }).where(eq(devices.id, d.id)).run();
    deleteCookie(c, WEB_COOKIE, { path: WEB_COOKIE_PATH });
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
    else conds.push(isNull(works.deletedAt), notPaired);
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
    const counts = withLinkedEpisodes(ctx.db, episodeCounts(ctx.db, page.map((w) => w.id)));
    // 配给了有声书的电子书作品：对客户端等于删除，下发墓碑
    const paired = pairedTargets(ctx.db);
    const last = page.at(-1);

    return c.json({
      items: page.map((w) => workSummary(paired.has(w.id) ? { ...w, deletedAt: w.updatedAt } : w, counts.get(w.id))),
      nextCursor: rows.length > limit && last ? encodeCursor(last.updatedAt, last.id) : null,
      serverTime,
    });
  });

  app.get("/works/:id", auth, async (c) => {
    const w = ctx.db
      .select()
      .from(works)
      .where(and(eq(works.id, c.req.param("id")), isNull(works.deletedAt), notPaired))
      .get();
    if (!w) return apiError(c, 404, "not_found", "作品不存在");
    return c.json(await workDetail(ctx, w, langOf(c), linkedDocuments(ctx.db, w.id)));
  });

  app.get("/works/:id/cover", mediaAuth, async (c) => {
    const w = ctx.db.select().from(works).where(eq(works.id, c.req.param("id"))).get();
    const path = w?.coverPath && w.deletedAt == null ? await servablePath(ctx, storedToAbsolute(ctx.config.mediaDir, w.coverPath)) : null;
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
      .where(and(isNull(works.deletedAt), notPaired, or(esc(works.title), esc(works.subtitle), esc(works.author), esc(works.narrator))))
      .orderBy(asc(works.title))
      .limit(limit)
      .all();
    const counts = withLinkedEpisodes(ctx.db, episodeCounts(ctx.db, rows.map((w) => w.id)));
    return c.json({ items: rows.map((w) => workSummary(w, counts.get(w.id))) });
  });

  app.on(["GET", "HEAD"], "/assets/:id/stream", mediaAuth, (c) => assetResponse(ctx, c));
  app.on(["GET", "HEAD"], "/assets/:id/download", mediaAuth, (c) => assetResponse(ctx, c, { download: true }));

  /**
   * 时间轴（格式见 spec/openapi.yaml 的 Timeline）：播放位置 → 书里的位置。转好的一章，或者和电子书对上了的自己的录音。
   * 带 ETag（没变回 304），客户端支持就 gzip。地址里的 v 只用来让客户端换缓存，这里不看，总是给最新的
   */
  app.get("/assets/:id/timeline", mediaAuth, async (c) => {
    const a = ctx.db
      .select({ id: assets.id, dir: generatedAudio.dir, chapter: generatedAudio.chapter })
      .from(assets)
      .leftJoin(generatedAudio, eq(assets.id, generatedAudio.assetId))
      .innerJoin(episodes, eq(episodes.id, assets.episodeId))
      .innerJoin(works, eq(works.id, episodes.workId))
      .where(and(eq(assets.id, c.req.param("id")), isNull(assets.deletedAt), isNull(episodes.deletedAt), isNull(works.deletedAt)))
      .get();
    const stored = a && (a.dir != null ? chapterFile(a.dir, a.chapter!, "json") : ctx.follow.timeline(a.id));
    const path = stored && (await servablePath(ctx, stored));
    if (!path) return apiError(c, 404, "not_found", "这个资源没有时间轴");
    const file = Bun.file(path);
    const etag = `"${file.size.toString(36)}-${Math.round(file.lastModified).toString(36)}"`;
    const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", ETag: etag, "Cache-Control": "no-cache", Vary: "Accept-Encoding" };
    if (c.req.header("if-none-match") === etag) return new Response(null, { status: 304, headers });
    const body = await file.bytes();
    if (!/\bgzip\b/.test(c.req.header("accept-encoding") ?? "")) return new Response(body, { headers });
    return new Response(Bun.gzipSync(body), { headers: { ...headers, "Content-Encoding": "gzip" } });
  });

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
