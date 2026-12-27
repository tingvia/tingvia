import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, max } from "drizzle-orm";
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import QRCode from "qrcode";
import { adminSessions, assets, devices, episodes, invites, works } from "../db/schema";
import { deleteSetting, getSetting, setSetting } from "../db";
import { hostname } from "node:os";
import { ACCESS_MODES, getAccessMode, getDevicePairing, getInviteAddresses, getLanUrls, getPublicUrl, getServerName, type AccessMode, type AppContext } from "../context";
import { isLoopback, lanFallbackUrls, lanIPv4 } from "../lib/lan";
import { ADMIN_COOKIE, adminAuth } from "../auth";
import { isHttps } from "../lib/browser";
import { canRead, nasPlaces } from "../lib/nas";
import { inviteCode, newId, randomToken, sha256 } from "../lib/crypto";
import { apiError, rateLimited } from "../lib/errors";
import { langOf, Msg, msg, renderStored, t } from "../i18n";
import { fileResponse } from "../lib/range";
import { RateLimiter } from "../lib/rate-limit";
import { clientIp, isLanClient, rateKey } from "../lib/client-ip";
import { jsonBody } from "../lib/body";
import { servablePath } from "../lib/safe-path";
import { followAdminRoutes } from "./follow";
import { managedRelative, storedToAbsolute } from "../lib/managed-path";
import { detectType, probeMedia, type MediaType } from "../media/probe";
import { isDocument, isIgnored } from "../library/rules";
import { assignDocuments, convertibleWorks, documentPlacements, DOCUMENTS_OVERRIDE, resetDocuments, settleDocuments, type DocumentChange } from "../library/documents";
import { directoryReadError } from "../library/scanner";
import { workDetail, workSummary, episodeCounts, type EpisodeCount } from "../serialize";
import { assetResponse } from "./asset-file";
import { homeAdminRoutes } from "./home";
import { jobSourceKind, ttsAdminRoutes } from "./tts";
import { agentAdminRoutes } from "./agents";
import { noteDocumentEdits, noteManualEdits } from "../agents/changes";
import { pairingOf, syncPairs } from "../agents/links";
import { isOffline } from "../tts";
import { generatedInfo, syncGenerated } from "../tts/attach";

const SESSION_TTL_MS = 30 * 24 * 3600_000;
const LOGIN_WINDOW_MS = 15 * 60_000;
const MAX_PASSWORD_LENGTH = 256;
const WORK_KINDS = ["audiobook", "series", "course", "ebook", "mixed"] as const;
const ASSET_ROLES = ["primary", "variant", "attachment"] as const;
/** 能单独成集（当主资源）的文档；字幕只能是附件 */
const DOCUMENT_TYPES = new Set<MediaType>(["epub", "pdf", "markdown", "docx", "text"]);

type WorkInput = Partial<{
  title: string;
  subtitle: string | null;
  author: string | null;
  narrator: string | null;
  description: string | null;
  kind: (typeof WORK_KINDS)[number];
  tags: string[];
  seriesName: string | null;
  seriesIndex: number | null;
}>;

/** WorkInput 各字段的运行时类型（kind、tags 的内容由 validateWork 再查） */
const WORK_FIELDS = {
  title: "string",
  subtitle: "string|null",
  author: "string|null",
  narrator: "string|null",
  description: "string|null",
  kind: "string",
  tags: "array",
  seriesName: "string|null",
  seriesIndex: "number|null",
} as const;

/** 系列名去空格，空串当作没有 */
const seriesNameOf = (v: string | null | undefined) => (v == null ? null : v.trim() || null);

export function adminRoutes(ctx: AppContext) {
  const app = new Hono();
  // 按 IP 每 15 分钟 10 次；外网请求再加一个全局上限，换 IP 也只能慢慢试（argon2 校验本身也慢）
  const loginLimiter = new RateLimiter(10, LOGIN_WINDOW_MS);
  const loginGlobal = new RateLimiter(100, LOGIN_WINDOW_MS);
  // 密码被重设（NAS 应用设置、数据目录里的文件、后台改密码）后清零限流：忘记密码的人之前多半已经把次数试光了
  let limiterHash = getSetting(ctx.db, "adminPasswordHash");
  const { db } = ctx;

  const touchWork = (workId: string, now = Date.now()) =>
    db.update(works).set({ updatedAt: now }).where(eq(works.id, workId)).run();

  const liveWork = (id: string) => db.select().from(works).where(and(eq(works.id, id), isNull(works.deletedAt))).get();
  const liveEpisode = (id: string) =>
    db.select().from(episodes).where(and(eq(episodes.id, id), isNull(episodes.deletedAt))).get();
  const liveAsset = (id: string) => db.select().from(assets).where(and(eq(assets.id, id), isNull(assets.deletedAt))).get();

  /** 只删数据目录 media 下的文件。媒体库作品的文件在只读的媒体目录里，任何情况下都不能删。path 可以是数据库里存的相对路径 */
  const removeManaged = async (path: string | null | undefined) => {
    if (!path) return;
    const abs = resolve(storedToAbsolute(ctx.config.mediaDir, path));
    if (abs.startsWith(resolve(ctx.config.mediaDir) + sep)) await rm(abs, { recursive: true, force: true });
  };
  /** 换封面：同一部作品排队 */
  const coverQueue = keyedQueue();
  const isLibrary = (workId: string) => db.select({ origin: works.origin }).from(works).where(eq(works.id, workId)).get()?.origin === "library";
  const generatedLocked = (c: Context) => apiError(c, 409, "generated_episode", "转好的章跟着有声书一起管理，不能单独修改");
  const libraryLocked = (c: Context) =>
    apiError(c, 409, "library_work", "媒体库作品的集和资源由文件夹决定，请直接修改媒体目录里的文件");
  /** 后台用的作品摘要：多带来源（媒体库 / 上传） */
  const adminSummary = (w: typeof works.$inferSelect, count: EpisodeCount | undefined) => ({
    ...workSummary(w, count),
    origin: w.origin,
    libraryId: w.libraryId,
    libraryPath: w.libraryPath,
    overrides: w.overrides,
  });
  /**
   * 后台的作品详情：在客户端的详情上多带来源；每个资源多带 origin，转好的音频带来源和声音（后台注明「AI 合成」），
   * 文档带进行中的任务。sound / ebook / attachments 是作品页「声音、电子书、附件」三块
   */
  const adminDetail = async (c: Context, w: typeof works.$inferSelect) => {
    const lang = langOf(c);
    const d = await workDetail(ctx, w, lang);
    const ids = d.episodes.flatMap((e) => e.assets.map((a) => a.id));
    const gen = generatedInfo(db, ids);
    const jobs = new Map(ctx.tts.activeFor(ids).map((j) => [j.documentAssetId, j]));
    const files = d.episodes.flatMap((e) => e.assets.map((a) => ({ ...a, episodeId: e.id, episodeTitle: e.title })));
    const audio = files.filter((a) => a.mediaType === "audio" || a.mediaType === "video");
    const own = audio.filter((a) => !gen.has(a.id));
    const made = audio.filter((a) => gen.has(a.id));
    const seconds = (list: typeof audio) => Math.round(list.filter((a) => a.role === "primary").reduce((n, a) => n + (a.duration ?? 0), 0));
    const size = (list: typeof audio) => list.reduce((n, a) => n + a.fileSize, 0);
    const docs = files.filter((a) => isDocument(a.mediaType));
    const book = docs.find((a) => a.isBook);
    const bookDoc = book && ctx.tts.document(book.id);
    const blocker = bookDoc ? ctx.tts.blocker(bookDoc) : null;
    const job = book && jobs.get(book.id);
    const g = made[0] && gen.get(made[0].id);
    const documentDto = (a: (typeof docs)[number]) => ({ assetId: a.id, fileName: a.fileName, title: a.title, mediaType: a.mediaType, fileSize: a.fileSize, episodeId: a.episodeId, episodeTitle: a.episodeTitle });
    return {
      ...d,
      episodes: d.episodes.map((e) => ({
        ...e,
        origin: e.assets.some((a) => gen.has(a.id)) ? ("generated" as const) : ("library" as const),
        assets: e.assets.map((a) => {
          const g = gen.get(a.id);
          const j = jobs.get(a.id);
          return {
            ...a,
            origin: g ? ("generated" as const) : ("library" as const),
            generated: g ? { jobId: g.jobId, documentAssetId: g.documentAssetId, sourceName: ctx.tts.labels(g, lang).worker, model: g.model, voice: ctx.tts.labels(g, lang).voice, createdAt: new Date(g.createdAt).toISOString() } : null,
            ttsJob: j ? { id: j.id, status: j.status, offline: isOffline(j) } : null,
          };
        }),
      })),
      /** 多带 sourceKind：转它的那台已经断开时（null）界面请人换一台，不写「在等电脑」 */
      conversion: d.conversion && job ? { ...d.conversion, sourceKind: jobSourceKind(ctx.tts, job) } : d.conversion && { ...d.conversion, sourceKind: null },
      sound: {
        /** own：自己的录音；generated：转出来的；none：还没有 */
        kind: own.length > 0 ? "own" : made.length > 0 ? "generated" : "none",
        files: own.length || made.length,
        seconds: seconds(own.length > 0 ? own : made),
        bytes: size(own.length > 0 ? own : made),
        generated: g ? { jobId: g.jobId, model: g.model, ...ctx.tts.labels(g, lang), createdAt: new Date(g.createdAt).toISOString() } : null,
        /** 现在能不能转成有声书（或换个声音重新转），不能的话为什么 */
        convertible: convertibleWorks(db, w.id).has(w.id),
        reason: blocker ? { code: blocker.code, message: blocker.msg.render(lang) } : null,
        jobId: job?.id ?? null,
      },
      ebook: book ? documentDto(book) : null,
      /** Agent 配对的：pairedEbook 这部有声书配的电子书，pairedInto 这部电子书配给了谁 */
      ...pairingOf(db, w.id),
      attachments: {
        work: docs.filter((a) => a.scope === "work" && !a.isBook).map(documentDto),
        episode: docs.filter((a) => a.scope === "episode").map(documentDto),
      },
      /** 归属是手动定的，规则不再改 */
      documentsPinned: w.overrides.includes(DOCUMENTS_OVERRIDE),
      origin: w.origin,
      libraryId: w.libraryId,
      libraryPath: w.libraryPath,
      overrides: w.overrides,
    };
  };

  // ───────────── 会话 ─────────────

  app.post("/login", async (c) => {
    const hash = getSetting(db, "adminPasswordHash");
    if (hash !== limiterHash) {
      limiterHash = hash;
      loginLimiter.clear();
      loginGlobal.clear();
    }
    const ipKey = rateKey(clientIp(c, ctx.config.trustProxy));
    if (!loginLimiter.take(ipKey)) return rateLimited(c, loginLimiter.retryAfter(ipKey), msg("尝试过于频繁，请 15 分钟后再试"));
    // 局域网里的请求不占全局额度：外网换着 IP 试密码，最多把外网登录堵住，管理员在家里总能登录
    if (!isLanClient(c, ctx.config.trustProxy) && !loginGlobal.take("all")) {
      return rateLimited(c, loginGlobal.retryAfter("all"), msg("登录尝试过于频繁，请稍后再试"));
    }
    const body = await jsonBody<{ password?: string }>(c, { password: "string" });
    if (body instanceof Response) return body;
    const { password } = body;
    // 登录不限长度：老版本或 TINGVIA_ADMIN_PASSWORD 设的密码可能超过新密码的上限；请求体本身有 256 KB 上限
    if (!password || !hash || !(await Bun.password.verify(password, hash))) {
      return apiError(c, 401, "wrong_password", "密码错误");
    }
    loginLimiter.refund(ipKey);
    if (!isLanClient(c, ctx.config.trustProxy)) loginGlobal.refund("all");
    const token = randomToken();
    const now = Date.now();
    db.delete(adminSessions).where(lte(adminSessions.expiresAt, now)).run();
    db.insert(adminSessions).values({ tokenHash: sha256(token), createdAt: now, expiresAt: now + SESSION_TTL_MS }).run();
    setCookie(c, ADMIN_COOKIE, token, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/admin",
      secure: isHttps(c, ctx.config.trustProxy),
      maxAge: SESSION_TTL_MS / 1000,
    });
    return c.json({ ok: true });
  });

  app.post("/logout", (c) => {
    const token = getCookie(c, ADMIN_COOKIE);
    if (token) db.delete(adminSessions).where(eq(adminSessions.tokenHash, sha256(token))).run();
    deleteCookie(c, ADMIN_COOKIE, { path: "/admin" });
    return c.json({ ok: true });
  });

  // 登录页的「忘记密码」按系统给出重设方法（飞牛应用设置 / 群晖任务计划 / 数据目录里的文件），不用登录
  app.get("/login-hint", (c) => c.json({ nas: ctx.config.nas, managed: process.env.TINGVIA_MANAGED === "1" }));

  app.use("*", adminAuth(ctx));
  // 后台删了、隐藏了、改了作品：配对的电子书跟着生效或失效
  app.use("*", async (c, next) => {
    await next();
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      syncPairs(db);
      ctx.follow.sync();
    }
  });

  app.get("/session", (c) => c.json({ ok: true }));

  // 推荐、公告（routes/home.ts）
  app.route("/", homeAdminRoutes(ctx));
  // 生成有声版（routes/tts.ts）
  app.route("/", ttsAdminRoutes(ctx));
  // 文字跟着录音走（routes/follow.ts）
  app.route("/", followAdminRoutes(ctx));
  // Agent 的令牌、改动记录（routes/agents.ts）
  app.route("/", agentAdminRoutes(ctx));

  // ───────────── 设置 ─────────────

  const usesDefault = () => (ctx.config.publicUrl ?? getSetting(db, "publicUrl")) == null;
  const defaultUrl = (c: Context) => (isLoopback(c.req.url) ? lanFallbackUrls(ctx.config.port)[0] : undefined) ?? new URL(c.req.url).origin;
  const settingsDto = (c: Context) => ({
    serverId: ctx.serverId,
    name: getServerName(ctx),
    accessMode: getAccessMode(ctx),
    devicePairing: getDevicePairing(ctx),
    /** 实际在用的对外地址（没设置过时就是这次请求的地址；用 localhost 打开时是局域网地址，和二维码一致） */
    publicUrl: usesDefault() ? defaultUrl(c) : getPublicUrl(ctx, c.req.url),
    /** 后台保存的（或环境变量指定的）对外地址，没设置过是空串：表单里填这个，免得把请求地址当成设置存进去 */
    publicUrlSaved: ctx.config.publicUrl ?? getSetting(db, "publicUrl") ?? "",
    /** 没设置时用的默认值（这次请求的地址），表单里当 placeholder */
    publicUrlDefault: defaultUrl(c),
    publicUrlLocked: ctx.config.publicUrl != null,
    lanUrls: getLanUrls(ctx),
    lanUrlsLocked: ctx.config.lanUrls != null,
    lanSuggestions: lanSuggestions(c),
    addresses: getInviteAddresses(ctx, c.req.url),
  });

  /** 局域网地址建议：网卡上的私有 IPv4 + 主机名.local（Bonjour，DHCP 换 IP 也能用）。Docker bridge 下网卡地址是容器的，没用，所以只做建议 */
  const lanSuggestions = (c: Context) => {
    const port = new URL(c.req.url).port || String(ctx.config.port);
    const out = new Set<string>();
    const host = hostname().replace(/\.local$/, "");
    if (host && !/^[0-9a-f]{12}$/.test(host)) out.add(`http://${host}.local:${port}`); // 12 位十六进制是 Docker 容器 id
    for (const a of lanIPv4()) out.add(`http://${a.address}:${port}`);
    return [...out];
  };

  app.get("/settings", (c) => c.json(settingsDto(c)));

  app.patch("/settings", async (c) => {
    const body = await jsonBody<{ name?: string; accessMode?: string; devicePairing?: boolean; publicUrl?: string; lanUrls?: string[] }>(c, {
      name: "string",
      accessMode: "string",
      devicePairing: "boolean",
      publicUrl: "string",
      lanUrls: "array",
    });
    if (body instanceof Response) return body;
    if (body.name !== undefined) {
      const name = body.name.trim();
      if (!name) return apiError(c, 400, "invalid_request", "名称不能为空");
      setSetting(db, "name", name.slice(0, 100));
    }
    if (body.accessMode !== undefined) {
      if (!(ACCESS_MODES as readonly string[]).includes(body.accessMode)) {
        return apiError(c, 400, "invalid_request", "未知访问模式");
      }
      setSetting(db, "accessMode", body.accessMode as AccessMode);
    }
    if (body.devicePairing !== undefined) {
      if (typeof body.devicePairing !== "boolean") return apiError(c, 400, "invalid_request", "devicePairing 需为布尔值");
      setSetting(db, "devicePairing", body.devicePairing ? "on" : "off");
    }
    if (body.publicUrl !== undefined) {
      const url = body.publicUrl.trim().replace(/\/+$/, "");
      if (url && !/^https?:\/\//.test(url)) return apiError(c, 400, "invalid_request", "地址需以 http:// 或 https:// 开头");
      if (url) setSetting(db, "publicUrl", url);
      else deleteSetting(db, "publicUrl");
    }
    if (body.lanUrls !== undefined && ctx.config.lanUrls == null) {
      if (!Array.isArray(body.lanUrls)) return apiError(c, 400, "invalid_request", "lanUrls 需为数组");
      const urls = [...new Set(body.lanUrls.map((u) => String(u).trim().replace(/\/+$/, "")).filter(Boolean))];
      const bad = urls.find((u) => !/^https?:\/\/[^/]+$/.test(u));
      if (bad) return apiError(c, 400, "invalid_request", "局域网地址格式不对：{url}（如 http://192.168.1.10:8080）", { url: bad });
      setSetting(db, "lanUrls", JSON.stringify(urls));
    }
    return c.json(settingsDto(c));
  });

  app.post("/password", async (c) => {
    const body = await jsonBody<{ current?: string; next?: string }>(c, { current: "string", next: "string" });
    if (body instanceof Response) return body;
    const { current, next } = body;
    const hash = getSetting(db, "adminPasswordHash");
    // 不能用 401：后台把 401 当作登录失效，会直接踢回登录页
    if (!current || !hash || !(await Bun.password.verify(current, hash))) {
      return apiError(c, 403, "wrong_password", "当前密码错误");
    }
    if (!next || next.length < 8) return apiError(c, 400, "invalid_request", "新密码至少 8 位");
    if (next.length > MAX_PASSWORD_LENGTH) return apiError(c, 400, "invalid_request", "新密码最多 {max} 位", { max: MAX_PASSWORD_LENGTH });
    setSetting(db, "adminPasswordHash", await Bun.password.hash(next));
    // 其他会话全部失效，只保留当前
    const token = getCookie(c, ADMIN_COOKIE)!;
    db.delete(adminSessions).run();
    const now = Date.now();
    db.insert(adminSessions).values({ tokenHash: sha256(token), createdAt: now, expiresAt: now + SESSION_TTL_MS }).run();
    return c.json({ ok: true });
  });

  // ───────────── 作品 ─────────────

  /** ?hidden=1：隐藏的媒体库作品 */
  app.get("/works", (c) => {
    const hidden = c.req.query("hidden") === "1";
    const rows = db
      .select()
      .from(works)
      .where(hidden ? isNotNull(works.hiddenAt) : isNull(works.deletedAt))
      .orderBy(desc(works.updatedAt))
      .all();
    const counts = episodeCounts(db, rows.map((w) => w.id));
    const convertible = convertibleWorks(db);
    return c.json({ items: rows.map((w) => ({ ...adminSummary(w, counts.get(w.id)), convertible: convertible.has(w.id) })) });
  });

  app.post("/works", async (c) => {
    const body = await jsonBody<WorkInput>(c, WORK_FIELDS);
    if (body instanceof Response) return body;
    const err = validateWork(body, true);
    if (err) return apiError(c, 400, "invalid_request", err);
    const now = Date.now();
    const id = newId();
    db.insert(works)
      .values({
        id,
        title: body.title!.trim(),
        subtitle: body.subtitle ?? null,
        author: body.author ?? null,
        narrator: body.narrator ?? null,
        description: body.description ?? null,
        kind: body.kind ?? "mixed",
        tags: body.tags ?? [],
        seriesName: seriesNameOf(body.seriesName),
        seriesIndex: body.seriesIndex ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    return c.json(await adminDetail(c, liveWork(id)!), 201);
  });

  app.get("/works/:id", async (c) => {
    const w = liveWork(c.req.param("id"));
    return w ? c.json(await adminDetail(c, w)) : apiError(c, 404, "not_found", "作品不存在");
  });

  app.patch("/works/:id", async (c) => {
    const w = liveWork(c.req.param("id"));
    if (!w) return apiError(c, 404, "not_found", "作品不存在");
    const body = await jsonBody<WorkInput>(c, WORK_FIELDS);
    if (body instanceof Response) return body;
    const err = validateWork(body, false);
    if (err) return apiError(c, 400, "invalid_request", err);
    const patch: Partial<typeof works.$inferInsert> = { updatedAt: Date.now() };
    for (const k of ["title", "subtitle", "author", "narrator", "description", "kind", "tags"] as const) {
      if (body[k] !== undefined) (patch as Record<string, unknown>)[k] = k === "title" ? body.title!.trim() : body[k];
    }
    if (body.seriesName !== undefined) patch.seriesName = seriesNameOf(body.seriesName);
    if (body.seriesIndex !== undefined) patch.seriesIndex = body.seriesIndex;
    // 媒体库作品：扫描会写的字段（标题、作者、类型、系列）改过之后不再被扫描覆盖
    if (w.origin === "library") {
      // 后台表单每次提交全部字段：只有值真的变了才算手动修改
      const owned: string[] = (["title", "author", "kind"] as const).filter((k) => patch[k] !== undefined && patch[k] !== w[k]);
      const series = (["seriesName", "seriesIndex"] as const).some((k) => patch[k] !== undefined && patch[k] !== w[k]);
      if (series) owned.push("series");
      patch.overrides = [...new Set([...w.overrides, ...owned])];
    }
    db.update(works).set(patch).where(eq(works.id, w.id)).run();
    // 电子书先取和作品同名的
    if (patch.title !== undefined && patch.title !== w.title) settleDocuments(db, w.id);
    noteManualEdits(db, w, liveWork(w.id));
    return c.json(await adminDetail(c, liveWork(w.id)!));
  });

  app.delete("/works/:id", async (c) => {
    const w = liveWork(c.req.param("id"));
    if (!w) return apiError(c, 404, "not_found", "作品不存在");
    const now = Date.now();
    // 媒体库作品不删文件，只隐藏：对客户端等于删除，扫描也不会恢复
    if (w.origin === "library") {
      db.update(works).set({ hiddenAt: now, deletedAt: now, updatedAt: now }).where(eq(works.id, w.id)).run();
      return c.body(null, 204);
    }
    db.transaction((tx) => {
      const epIds = tx.select({ id: episodes.id }).from(episodes).where(eq(episodes.workId, w.id)).all().map((e) => e.id);
      if (epIds.length > 0) {
        tx.update(assets).set({ deletedAt: now, updatedAt: now }).where(and(inArray(assets.episodeId, epIds), isNull(assets.deletedAt))).run();
        tx.update(episodes).set({ deletedAt: now, updatedAt: now }).where(and(eq(episodes.workId, w.id), isNull(episodes.deletedAt))).run();
      }
      tx.update(works).set({ deletedAt: now, updatedAt: now, coverPath: null }).where(eq(works.id, w.id)).run();
    });
    await removeManaged(join(ctx.config.mediaDir, w.id));
    return c.body(null, 204);
  });

  /** 恢复隐藏的媒体库作品：重新扫描它所在的媒体库，按文件现状恢复 */
  app.post("/works/:id/unhide", async (c) => {
    const w = db.select().from(works).where(eq(works.id, c.req.param("id"))).get();
    if (!w?.hiddenAt) return apiError(c, 404, "not_found", "没有这个隐藏的作品");
    // 媒体库删掉了（libraryId 已清空）：没有扫描能恢复它，保持隐藏
    if (!w.libraryId || !ctx.libraries.get(w.libraryId)) {
      return apiError(c, 409, "library_missing", "这部作品所在的媒体库已经删除，无法恢复");
    }
    db.update(works).set({ hiddenAt: null }).where(eq(works.id, w.id)).run();
    const result = await ctx.libraries
      .scan(w.libraryId)
      .catch((e: Error) => ({ status: "error" as const, message: msg("扫描出错：{error}", { error: e.message }) }));
    // 没恢复成（目录离线、待确认、文件已经不在）：放回隐藏列表，否则它既不在隐藏列表也不在作品列表里
    if (db.select({ deletedAt: works.deletedAt }).from(works).where(eq(works.id, w.id)).get()?.deletedAt != null) {
      db.update(works).set({ hiddenAt: w.hiddenAt }).where(and(eq(works.id, w.id), isNull(works.hiddenAt))).run();
      const reason = result.status === "idle" ? msg("媒体库里找不到这部作品的文件") : (result.message ?? msg("扫描没有完成"));
      return apiError(c, 409, "unhide_failed", "没能恢复：{reason}", { reason: reason.render(langOf(c)) });
    }
    return c.body(null, 204);
  });

  /** 媒体库作品：丢掉后台改过的标题 / 作者 / 类型 / 系列 / 封面，重新用扫描结果 */
  app.post("/works/:id/reset-overrides", async (c) => {
    const w = liveWork(c.req.param("id"));
    if (!w || w.origin !== "library") return apiError(c, 404, "not_found", "作品不存在");
    if (w.overrides.includes("cover")) await removeManaged(w.coverPath);
    const documents = documentPlacements(db, w.id);
    db.update(works).set({ overrides: [] }).where(eq(works.id, w.id)).run();
    if (w.libraryId && ctx.libraries.get(w.libraryId)) await ctx.libraries.scan(w.libraryId);
    noteManualEdits(db, w, liveWork(w.id));
    noteDocumentEdits(db, w, documents);
    return c.json(await adminDetail(c, liveWork(w.id)!));
  });

  /**
   * 改文档的归属：{ changes: [{ assetId, place: "book" | "work" | "episode", episodeId? }] }，一次改几份，有一份不对就都不改。
   * 媒体库作品也能改（不动文件），之后扫描不再覆盖
   */
  app.put("/works/:id/documents", async (c) => {
    const w = liveWork(c.req.param("id"));
    if (!w) return apiError(c, 404, "not_found", "作品不存在");
    const body = await jsonBody<{ changes?: DocumentChange[] }>(c, { changes: "array" });
    if (body instanceof Response) return body;
    const changes = body.changes ?? [];
    if (changes.some((x) => typeof x?.assetId !== "string" || !["book", "work", "episode"].includes(x.place) || (x.episodeId !== undefined && typeof x.episodeId !== "string"))) {
      return apiError(c, 400, "invalid_request", "place 需为 book、work 或 episode");
    }
    const result = assignDocuments(db, w.id, changes);
    if (result instanceof Msg) return apiError(c, 409, "conflict", result);
    noteDocumentEdits(db, w, result.before);
    return c.json(await adminDetail(c, liveWork(w.id)!));
  });

  /** 归属恢复成自动判断 */
  app.delete("/works/:id/documents", async (c) => {
    const w = liveWork(c.req.param("id"));
    if (!w) return apiError(c, 404, "not_found", "作品不存在");
    const documents = documentPlacements(db, w.id);
    resetDocuments(db, w.id);
    if (w.libraryId && ctx.libraries.get(w.libraryId)) await ctx.libraries.scan(w.libraryId);
    noteDocumentEdits(db, w, documents);
    const now = liveWork(w.id);
    return now ? c.json(await adminDetail(c, now)) : apiError(c, 404, "not_found", "作品不存在");
  });

  // 客户端封面接口走设备令牌，后台预览需要单独的 Cookie 鉴权入口
  app.get("/works/:id/cover", async (c) => {
    const w = liveWork(c.req.param("id"));
    const path = w?.coverPath ? await servablePath(ctx, storedToAbsolute(ctx.config.mediaDir, w.coverPath)) : null;
    if (!path) return apiError(c, 404, "not_found", "没有封面");
    return fileResponse(c.req.raw, path, { mime: w!.coverMime ?? "image/jpeg" });
  });

  app.put("/works/:id/cover", async (c) => {
    const w = liveWork(c.req.param("id"));
    if (!w) return apiError(c, 404, "not_found", "作品不存在");
    const mime = c.req.header("content-type") ?? "";
    const ext = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" }[mime];
    if (!ext) return apiError(c, 415, "unsupported_media", "封面仅支持 JPEG / PNG / WebP");
    if (!c.req.raw.body) return apiError(c, 400, "invalid_request", "请求体为空");
    const dir = join(ctx.config.mediaDir, w.id);
    await mkdir(dir, { recursive: true });
    const path = join(dir, `cover${ext}`);
    // 上传可以同时进行（各写各的临时文件）；换上去、改数据库、删旧封面这几步同一部作品排队做，
    // 不然两次上传交错时会删掉对方刚换上的封面，或者留下没人用的文件
    const tmp = await writeTemp(c, path);
    const saved = await coverQueue(w.id, async () => {
      const now = liveWork(w.id);
      // 上传期间作品被删了
      if (!now) return null;
      await rename(tmp, path);
      if (now.coverPath && storedToAbsolute(ctx.config.mediaDir, now.coverPath) !== path) await removeManaged(now.coverPath);
      const overrides = now.origin === "library" ? [...new Set([...now.overrides, "cover"])] : now.overrides;
      // 存相对 media 的路径（见 lib/managed-path.ts）
      const coverPath = managedRelative(ctx.config.mediaDir, path);
      db.update(works).set({ coverPath, coverMime: mime, overrides, updatedAt: Date.now() }).where(eq(works.id, w.id)).run();
      noteManualEdits(db, now, liveWork(w.id));
      return liveWork(w.id) ?? null;
    }).finally(() => rm(tmp, { force: true }).catch(() => {}));
    if (!saved) return apiError(c, 404, "not_found", "作品不存在");
    return c.json(await adminDetail(c, saved));
  });

  // ───────────── 集 ─────────────

  app.post("/works/:id/episodes", async (c) => {
    const w = liveWork(c.req.param("id"));
    if (!w) return apiError(c, 404, "not_found", "作品不存在");
    if (w.origin === "library") return libraryLocked(c);
    const body = await jsonBody<{ title?: string; description?: string; index?: number }>(c, { title: "string", description: "string|null", index: "number" });
    if (body instanceof Response) return body;
    const title = body.title?.trim();
    if (!title) return apiError(c, 400, "invalid_request", "标题不能为空");
    const now = Date.now();
    const maxIndex =
      db.select({ m: max(episodes.index) }).from(episodes).where(and(eq(episodes.workId, w.id), eq(episodes.origin, "library"), isNull(episodes.deletedAt))).get()?.m ?? 0;
    const id = newId();
    db.insert(episodes)
      .values({ id, workId: w.id, index: body.index ?? maxIndex + 1, title, description: body.description ?? null, createdAt: now, updatedAt: now })
      .run();
    touchWork(w.id, now);
    return c.json(await adminDetail(c, liveWork(w.id)!), 201);
  });

  app.patch("/episodes/:id", async (c) => {
    const e = liveEpisode(c.req.param("id"));
    if (!e) return apiError(c, 404, "not_found", "集不存在");
    if (e.origin === "generated") return generatedLocked(c);
    if (isLibrary(e.workId)) return libraryLocked(c);
    const body = await jsonBody<{ title?: string; description?: string | null; index?: number }>(c, { title: "string", description: "string|null", index: "number" });
    if (body instanceof Response) return body;
    if (body.title !== undefined && !body.title.trim()) return apiError(c, 400, "invalid_request", "标题不能为空");
    const now = Date.now();
    db.update(episodes)
      .set({
        ...(body.title !== undefined && { title: body.title.trim() }),
        ...(body.description !== undefined && { description: body.description }),
        ...(typeof body.index === "number" && { index: body.index }),
        updatedAt: now,
      })
      .where(eq(episodes.id, e.id))
      .run();
    touchWork(e.workId, now);
    return c.json(await adminDetail(c, liveWork(e.workId)!));
  });

  /** 按给定顺序重排（index 从 1 开始） */
  app.post("/works/:id/episodes/reorder", async (c) => {
    const w = liveWork(c.req.param("id"));
    if (!w) return apiError(c, 404, "not_found", "作品不存在");
    if (w.origin === "library") return libraryLocked(c);
    const body = await jsonBody<{ ids?: string[] }>(c, { ids: "array" });
    if (body instanceof Response) return body;
    const { ids } = body;
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) return apiError(c, 400, "invalid_request", "需要 ids 数组");
    const now = Date.now();
    db.transaction((tx) => {
      ids.forEach((id, i) =>
        tx.update(episodes).set({ index: i + 1, updatedAt: now }).where(and(eq(episodes.id, id), eq(episodes.workId, w.id), eq(episodes.origin, "library"))).run(),
      );
      tx.update(works).set({ updatedAt: now }).where(eq(works.id, w.id)).run();
    });
    return c.json(await adminDetail(c, liveWork(w.id)!));
  });

  app.delete("/episodes/:id", async (c) => {
    const e = liveEpisode(c.req.param("id"));
    if (!e) return apiError(c, 404, "not_found", "集不存在");
    if (e.origin === "generated") return generatedLocked(c);
    if (isLibrary(e.workId)) return libraryLocked(c);
    const now = Date.now();
    const files = db.select({ path: assets.filePath }).from(assets).where(and(eq(assets.episodeId, e.id), isNull(assets.deletedAt))).all();
    db.transaction((tx) => {
      tx.update(assets).set({ deletedAt: now, updatedAt: now }).where(and(eq(assets.episodeId, e.id), isNull(assets.deletedAt))).run();
      tx.update(episodes).set({ deletedAt: now, updatedAt: now }).where(eq(episodes.id, e.id)).run();
      tx.update(works).set({ updatedAt: now }).where(eq(works.id, e.workId)).run();
      // 里面有电子书的话，转好的有声书一起删除
      syncGenerated(tx as unknown as typeof db, now);
    });
    settleDocuments(db, e.workId, { now });
    // 逐个删：目录里可能还有归到别的集的文档，归过来的文档也不在这个目录里
    for (const f of files) await removeManaged(f.path);
    return c.body(null, 204);
  });

  // ───────────── 资源 ─────────────

  /**
   * 上传资源：请求体为文件原始字节（流式写盘，支持大文件）。
   * query: fileName（必填）、role、timelineGroup、title
   * 未指定 role 时自动推断：本集第一个音视频 / 文档为 primary；之后的音视频为同组 variant；其余（含字幕）为 attachment。
   */
  app.put("/episodes/:id/assets", async (c) => {
    const e = liveEpisode(c.req.param("id"));
    if (!e) return apiError(c, 404, "not_found", "集不存在");
    if (e.origin === "generated") return generatedLocked(c);
    if (isLibrary(e.workId)) return libraryLocked(c);
    const fileName = c.req.query("fileName")?.trim();
    if (!fileName) return apiError(c, 400, "invalid_request", "缺少 fileName");
    const roleQ = c.req.query("role");
    if (roleQ && !(ASSET_ROLES as readonly string[]).includes(roleQ)) return apiError(c, 400, "invalid_request", "未知 role");

    const { mediaType, mime } = detectType(fileName);
    const existing = db.select().from(assets).where(and(eq(assets.episodeId, e.id), isNull(assets.deletedAt))).all();
    const hasPrimary = existing.some((a) => a.role === "primary");
    const playable = mediaType === "audio" || mediaType === "video";
    const role =
      (roleQ as (typeof ASSET_ROLES)[number] | undefined) ??
      (!hasPrimary && (playable || DOCUMENT_TYPES.has(mediaType)) ? "primary" : hasPrimary && playable ? "variant" : "attachment");
    if (role === "primary" && hasPrimary) return apiError(c, 409, "conflict", "本集已有 primary 资源，请先修改原资源的 role");
    if (!c.req.raw.body) return apiError(c, 400, "invalid_request", "请求体为空");
    const timelineGroup = c.req.query("timelineGroup") || (playable && role !== "attachment" ? "main" : null);

    const id = newId();
    const dir = join(ctx.config.mediaDir, e.workId, e.id);
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${id}${extname(fileName).toLowerCase()}`);
    const size = await writeBody(c, path);
    const probe = playable ? await probeMedia(path) : { duration: null, chapters: null };

    const now = Date.now();
    db.insert(assets)
      .values({
        id,
        episodeId: e.id,
        role,
        mediaType,
        mimeType: mime,
        title: c.req.query("title") || null,
        fileName,
        filePath: managedRelative(ctx.config.mediaDir, path),
        fileSize: size,
        duration: probe.duration,
        chapters: probe.chapters,
        timelineGroup,
        sortOrder: existing.length,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    db.update(episodes).set({ updatedAt: now }).where(eq(episodes.id, e.id)).run();
    touchWork(e.workId, now);
    settleDocuments(db, e.workId, { added: id, now });
    return c.json(await adminDetail(c, liveWork(e.workId)!), 201);
  });

  /** 后台试听转好的章。只给服务端自己生成的音频：用户的书和录音不从后台放 */
  app.on(["GET", "HEAD"], "/assets/:id/stream", (c) => assetResponse(ctx, c, { generatedOnly: true }));

  app.patch("/assets/:id", async (c) => {
    const a = liveAsset(c.req.param("id"));
    if (!a) return apiError(c, 404, "not_found", "资源不存在");
    if (a.origin === "generated") return apiError(c, 409, "generated_asset", "生成的有声版不能修改用途和进度组");
    if (isLibrary(liveEpisode(a.episodeId)!.workId)) return libraryLocked(c);
    const body = await jsonBody<{ role?: string; timelineGroup?: string | null; title?: string | null; sortOrder?: number }>(c, {
      role: "string",
      timelineGroup: "string|null",
      title: "string|null",
      sortOrder: "number",
    });
    if (body instanceof Response) return body;
    if (body.role !== undefined && !(ASSET_ROLES as readonly string[]).includes(body.role)) {
      return apiError(c, 400, "invalid_request", "未知 role");
    }
    const ep = liveEpisode(a.episodeId)!;
    const now = Date.now();
    db.transaction((tx) => {
      // 设为 primary 时，原 primary 自动降级为 variant
      if (body.role === "primary" && a.role !== "primary") {
        tx.update(assets)
          .set({ role: "variant", updatedAt: now })
          .where(and(eq(assets.episodeId, a.episodeId), eq(assets.role, "primary"), isNull(assets.deletedAt)))
          .run();
      }
      tx.update(assets)
        .set({
          ...(body.role !== undefined && { role: body.role as (typeof ASSET_ROLES)[number] }),
          ...(body.timelineGroup !== undefined && { timelineGroup: body.timelineGroup || null }),
          ...(body.title !== undefined && { title: body.title || null }),
          ...(typeof body.sortOrder === "number" && { sortOrder: body.sortOrder }),
          updatedAt: now,
        })
        .where(eq(assets.id, a.id))
        .run();
      tx.update(works).set({ updatedAt: now }).where(eq(works.id, ep.workId)).run();
    });
    return c.json(await adminDetail(c, liveWork(ep.workId)!));
  });

  app.delete("/assets/:id", async (c) => {
    const a = liveAsset(c.req.param("id"));
    if (!a) return apiError(c, 404, "not_found", "资源不存在");
    // 生成的有声版：媒体库作品里也可以删（它不在媒体目录里）。删一章就是删整本，还在生成的先取消
    if (a.origin === "generated") {
      const g = generatedInfo(db, [a.id]).get(a.id);
      if (g) await ctx.tts.remove(g.jobId);
      return c.body(null, 204);
    }
    const ep = liveEpisode(a.episodeId)!;
    if (isLibrary(ep.workId)) return libraryLocked(c);
    const now = Date.now();
    db.transaction((tx) => {
      tx.update(assets).set({ deletedAt: now, updatedAt: now }).where(eq(assets.id, a.id)).run();
      // 删的是电子书：转好的有声书一起删除（产物目录留到保留期后清理）
      syncGenerated(tx as unknown as typeof db, now);
    });
    settleDocuments(db, ep.workId, { now });
    touchWork(ep.workId, now);
    await removeManaged(a.filePath);
    return c.body(null, 204);
  });

  // ───────────── 邀请 ─────────────

  const inviteDto = (i: typeof invites.$inferSelect, c: Context) => {
    const now = Date.now();
    const status =
      i.revokedAt != null ? "revoked" : i.expiresAt != null && i.expiresAt <= now ? "expired" : i.maxUses != null && i.uses >= i.maxUses ? "used_up" : "active";
    return {
      id: i.id,
      code: i.code,
      label: i.label,
      maxUses: i.maxUses,
      uses: i.uses,
      expiresAt: i.expiresAt == null ? null : new Date(i.expiresAt).toISOString(),
      createdAt: new Date(i.createdAt).toISOString(),
      status,
      joinUrl: joinUrl(ctx, c, i.code),
      inviteUrl: inviteUrl(ctx, c, i.code),
    };
  };

  app.get("/invites", (c) => {
    const rows = db.select().from(invites).orderBy(desc(invites.createdAt)).all();
    return c.json({ items: rows.map((i) => inviteDto(i, c)) });
  });

  /** private 模式下强制一次性、默认 24 小时有效；invite 模式下可多次使用，默认 7 天 */
  app.post("/invites", async (c) => {
    const body = await jsonBody<{ label?: string; maxUses?: number | null; expiresInHours?: number | null }>(c, {
      label: "string",
      maxUses: "number|null",
      expiresInHours: "number|null",
    });
    if (body instanceof Response) return body;
    const isPrivate = getAccessMode(ctx) === "private";
    const maxUses = isPrivate ? 1 : body.maxUses === undefined ? 5 : body.maxUses;
    const hours = body.expiresInHours === undefined ? (isPrivate ? 24 : 24 * 7) : body.expiresInHours;
    if (maxUses != null && (!Number.isInteger(maxUses) || maxUses < 1)) return apiError(c, 400, "invalid_request", "maxUses 需为正整数");
    if (hours != null && !(hours > 0)) return apiError(c, 400, "invalid_request", "expiresInHours 需大于 0");
    const now = Date.now();
    const id = newId();
    db.insert(invites)
      .values({
        id,
        code: inviteCode(),
        label: body.label?.trim() || null,
        maxUses,
        expiresAt: hours == null ? null : now + hours * 3600_000,
        createdAt: now,
      })
      .run();
    return c.json(inviteDto(db.select().from(invites).where(eq(invites.id, id)).get()!, c), 201);
  });

  app.delete("/invites/:id", (c) => {
    db.update(invites).set({ revokedAt: Date.now() }).where(and(eq(invites.id, c.req.param("id")), isNull(invites.revokedAt))).run();
    return c.body(null, 204);
  });

  app.get("/invites/:id/qr.svg", async (c) => {
    const i = db.select().from(invites).where(eq(invites.id, c.req.param("id"))).get();
    if (!i) return apiError(c, 404, "not_found", "邀请不存在");
    const svg = await QRCode.toString(inviteUrl(ctx, c, i.code), { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return c.body(svg, 200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" });
  });

  /** public 模式下的免邀请二维码 */
  app.get("/public-qr.svg", async (c) => {
    const svg = await QRCode.toString(inviteUrl(ctx, c, null), { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return c.body(svg, 200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" });
  });

  // ───────────── 媒体库 ─────────────

  /** 状态说明、监听错误存的是词条（Msg），按这次请求的语言生成文字 */
  const libraryDto = (c: Context, l: NonNullable<ReturnType<typeof ctx.libraries.get>>) => {
    const lang = langOf(c);
    const watch = ctx.libraries.watchState(l.id);
    return {
    id: l.id,
    path: l.path,
    name: l.name,
    depth: l.depth,
    fromEnv: l.fromEnv,
    enabled: l.enabled,
    // 数据库里是 scanning 但其实没在扫：上次扫描被进程退出打断了
    status: ctx.libraries.isScanning(l.id) ? "scanning" : l.status === "scanning" ? "idle" : l.status,
    statusMessage: renderStored(lang, l.statusMessage),
    progress: ctx.libraries.progressOf(l.id),
    watch: watch && { ok: watch.ok, error: watch.error?.render(lang) ?? null },
    lastScanAt: l.lastScanAt == null ? null : new Date(l.lastScanAt).toISOString(),
    lastScan: l.lastScan,
    ...ctx.libraries.counts(l.id),
    };
  };

  app.get("/libraries", (c) => c.json({ items: ctx.libraries.list().map((l) => libraryDto(c, l)) }));

  app.post("/libraries", async (c) => {
    const body = await jsonBody<{ path?: string; name?: string; depth?: number }>(c, { path: "string", name: "string", depth: "number" });
    if (body instanceof Response) return body;
    if (!body?.path) return apiError(c, 400, "invalid_request", "缺少目录");
    const result = ctx.libraries.add({ path: body.path, name: body.name, depth: body.depth });
    if (result instanceof Msg) return apiError(c, 400, "invalid_request", result);
    ctx.libraries.scan(result.id).catch(() => {});
    return c.json(libraryDto(c, ctx.libraries.get(result.id)!), 201);
  });

  /**
   * 飞牛：在后台用系统的文件夹选择框（pickSharedFile）授权后，把选中的目录直接加成媒体库并扫描。
   * 和 pending-libraries 一样，已经是媒体库的跳过；读不到的、和已有媒体库互相包含的报错
   */
  app.post("/libraries/import", async (c) => {
    const body = await c.req.json<{ paths?: unknown }>().catch(() => null);
    const paths = Array.isArray(body?.paths) ? body.paths.filter((p): p is string => typeof p === "string" && p.trim() !== "") : [];
    if (!paths.length) return apiError(c, 400, "invalid_request", "缺少目录");
    const lang = langOf(c);
    const added = [];
    const errors: { path: string; message: string }[] = [];
    /** 已经是媒体库的目录：不算错，后台据此提示「已经是媒体库」 */
    const existing: string[] = [];
    for (const path of paths.slice(0, 20)) {
      const result = ctx.libraries.addAuthorized(path);
      if (result instanceof Msg) errors.push({ path, message: result.render(lang) });
      else if (result) {
        ctx.libraries.scan(result.id).catch(() => {});
        added.push(libraryDto(c, ctx.libraries.get(result.id)!));
      } else existing.push(path);
    }
    if (!added.length && errors.length) {
      // 全部失败：error.message 带上每个目录的原因（不然后台只能显示「请求失败（400）」），明细照旧放在 errors 里
      const message = errors.map((e) => (e.message.includes(e.path) ? e.message : t(lang, "{path}：{reason}", { path: e.path, reason: e.message }))).join("\n");
      return c.json({ error: { code: "invalid_request", message }, added, errors, existing }, 400);
    }
    return c.json({ added, errors, existing }, added.length ? 201 : 200);
  });

  app.patch("/libraries/:id", async (c) => {
    const lib = ctx.libraries.get(c.req.param("id"));
    if (!lib) return apiError(c, 404, "not_found", "媒体库不存在");
    const body = await jsonBody<{ path?: string; name?: string; depth?: number; enabled?: boolean }>(c, { path: "string", name: "string", depth: "number", enabled: "boolean" });
    if (body instanceof Response) return body;
    const result = ctx.libraries.update(lib.id, body);
    if (result instanceof Msg) return apiError(c, 400, "invalid_request", result);
    if (result.enabled && (result.path !== lib.path || result.depth !== lib.depth || !lib.enabled)) ctx.libraries.scan(lib.id).catch(() => {});
    return c.json(libraryDto(c, result));
  });

  app.delete("/libraries/:id", (c) => {
    const err = ctx.libraries.remove(c.req.param("id"));
    if (err) return apiError(c, err.key === "媒体库不存在" ? 404 : 409, "invalid_request", err);
    return c.body(null, 204);
  });

  /**
   * 目录选择器的起点。NAS 套件里列出共享文件夹，readable=false 的是还没给 Tingvia 授权的，
   * 后台据此显示「未授权」和对应系统的授权步骤；不在 NAS 套件里时 places 为 null，从根目录浏览
   */
  app.get("/fs/places", async (c) => c.json({ nas: ctx.config.nas, places: await nasPlaces(ctx.config.nas) }));

  /** 目录选择器：列出某个目录下的子目录（不列文件，不跟隐藏目录和 NAS 系统目录） */
  app.get("/fs", async (c) => {
    const query = c.req.query("path") || "/";
    // Windows 没有统一的根目录：最上一层列出有哪些盘（C:\、D:\…），盘的上一层回到这里
    if (process.platform === "win32" && (query === "/" || query === "\\")) {
      const dirs = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((l) => `${l}:\\`).filter((d) => existsSync(d)).map((d) => ({ name: d, path: d, readable: true }));
      return c.json({ path: "", parent: null, dirs });
    }
    const path = resolve(query);
    try {
      const items = await readdir(path, { withFileTypes: true });
      const dirs = items
        .filter((d) => d.isDirectory() && !isIgnored(d.name))
        .map((d) => ({ name: d.name, path: join(path, d.name), readable: canRead(join(path, d.name)) }))
        .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans", { numeric: true }));
      const up = resolve(path, "..");
      return c.json({ path, parent: up !== path ? up : process.platform === "win32" ? "/" : null, dirs });
    } catch (error) {
      return apiError(c, 400, "invalid_request", directoryReadError(path, error));
    }
  });

  /** 扫描。body：confirmDeletions（确认大量删除）、reprobe（重新读元数据）；?wait=1 等扫描完成再返回 */
  app.post("/libraries/:id/scan", async (c) => {
    const lib = ctx.libraries.get(c.req.param("id"));
    if (!lib) return apiError(c, 404, "not_found", "媒体库不存在");
    const body = await c.req.json<{ confirmDeletions?: boolean; reprobe?: boolean }>().catch(() => ({}) as never);
    const run = ctx.libraries.scan(lib.id, { confirmDeletions: body?.confirmDeletions === true, reprobe: body?.reprobe === true });
    if (c.req.query("wait") === "1") {
      const result = await run;
      return c.json({ result: { ...result, message: result.message?.render(langOf(c)) ?? null }, library: libraryDto(c, ctx.libraries.get(lib.id)!) });
    }
    run.catch(() => {});
    return c.json({ library: libraryDto(c, ctx.libraries.get(lib.id)!) }, 202);
  });

  // ───────────── 设备 ─────────────

  app.get("/devices", (c) => {
    const rows = db.select().from(devices).orderBy(asc(devices.revokedAt), desc(devices.lastSeenAt)).all();
    const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());
    return c.json({
      items: rows.map((d) => ({
        id: d.id,
        name: d.name,
        inviteId: d.inviteId,
        createdAt: iso(d.createdAt),
        lastSeenAt: iso(d.lastSeenAt),
        revokedAt: iso(d.revokedAt),
      })),
    });
  });

  app.delete("/devices/:id", (c) => {
    db.update(devices).set({ revokedAt: Date.now() }).where(and(eq(devices.id, c.req.param("id")), isNull(devices.revokedAt))).run();
    return c.body(null, 204);
  });

  return app;
}

function validateWork(body: WorkInput, creating: boolean): Msg | null {
  if (creating || body.title !== undefined) {
    if (typeof body.title !== "string" || !body.title.trim()) return msg("标题不能为空");
  }
  if (body.kind !== undefined && !(WORK_KINDS as readonly string[]).includes(body.kind)) return msg("未知作品类型");
  if (body.tags !== undefined && (!Array.isArray(body.tags) || body.tags.some((t) => typeof t !== "string"))) return msg("tags 需为字符串数组");
  if (body.seriesName !== undefined && body.seriesName !== null && typeof body.seriesName !== "string") return msg("seriesName 需为字符串");
  if (body.seriesIndex !== undefined && body.seriesIndex !== null && (typeof body.seriesIndex !== "number" || !Number.isFinite(body.seriesIndex))) {
    return msg("seriesIndex 需为数字");
  }
  return null;
}

/**
 * 请求体写进临时文件，返回它的路径。名字每次都不同：同一个目标（比如封面）同时上传两次时不能写进同一个文件。
 * 后缀固定是 .uploading：服务启动时靠它清掉上次没写完的（src/index.ts removeStaleUploads）
 */
async function writeTemp(c: Context, path: string): Promise<string> {
  const tmp = `${path}.${newId()}.uploading`;
  try {
    await Bun.write(tmp, new Response(c.req.raw.body));
    return tmp;
  } catch (err) {
    // 中断、磁盘写满：别留下半个临时文件
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** 先写临时文件再原子改名，避免中断的上传留下半个文件被当成资源 */
async function writeBody(c: Context, path: string): Promise<number> {
  const tmp = await writeTemp(c, path);
  try {
    const size = Bun.file(tmp).size;
    await rename(tmp, path);
    return size;
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** 同一个 key 的任务一个接一个做，不同 key 互不影响 */
function keyedQueue() {
  const tails = new Map<string, Promise<unknown>>();
  return async <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(task, task);
    const tail = run.catch(() => {});
    tails.set(key, tail);
    try {
      return await run;
    } finally {
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}

/** 加入参数：每个地址一个 url 参数，外网在前（老客户端只用第一个） */
function joinParams(ctx: AppContext, c: Context, code: string | null) {
  const addresses = getInviteAddresses(ctx, c.req.url);
  const params = new URLSearchParams();
  for (const a of addresses) params.append("url", a.url);
  params.set("sid", ctx.serverId);
  if (code) params.set("code", code);
  return { base: addresses[0]!.url, params };
}

/** App 的加入链接：tingvia://join?url=…&sid=…&code=…（只有装了 App 才打得开） */
export function joinUrl(ctx: AppContext, c: Context, code: string | null): string {
  return `tingvia://join?${joinParams(ctx, c, code).params}`;
}

/**
 * 邀请链接（二维码、复制链接用这个）：服务端自己的网页 <第一个地址>/invite#…，参数和 joinUrl 一样。
 * 参数放在 # 后面：浏览器不把它发给服务器，邀请码不进服务器、反向代理和 CDN 的访问日志。
 * 没装 App 的人用相机扫也能打开：iPhone / iPad 上引导打开或下载 App，电脑上可以直接在浏览器里收听（web/src/pages/Invite.tsx）
 */
export function inviteUrl(ctx: AppContext, c: Context, code: string | null): string {
  const { base, params } = joinParams(ctx, c, code);
  return `${base}/invite#${params}`;
}
