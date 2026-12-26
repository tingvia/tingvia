import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import { readFileSync } from "node:fs";
import { parsePorts, type Config } from "./config";
import type { AppContext } from "./context";
import { clientRoutes } from "./routes/client";
import { adminRoutes } from "./routes/admin";
import { mcpRoutes } from "./routes/mcp";
import { WORKER_PATH, workerRoutes } from "./routes/worker";
import { apiError } from "./lib/errors";
import { programRoutes } from "./tts/program";
import { ADMIN_FILES, WEB_FILES } from "./embedded.js";

const STATIC_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  webp: "image/webp",
  png: "image/png",
  svg: "image/svg+xml",
  woff2: "font/woff2",
  json: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
};
/** 打包时带内容 hash 的素材（name-xxxxxxxx.ext）：内容变了名字就变，可以让浏览器一直缓存 */
const HASHED_ASSET = /-[a-z0-9]{8}\.(webp|png|svg|woff2)$/;
/** 本身已经压缩过的格式，再 gzip 没用 */
const COMPRESSED = /\.(webp|png|woff2)$/;

/** 后台页面的 CSP：只加载自己的脚本和样式（app.js 里有内联 style 属性），不允许被别的站点嵌进 iframe */
const ADMIN_CSP =
  "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
  "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

/**
 * 飞牛桌面的默认端口（http 5666、https 5667），以及不带端口的 80 / 443（反向代理、远程访问）。
 * 不放行同一主机的任意端口：NAS 上别的应用（别的端口）不能把后台嵌进 iframe 做点击劫持。
 * 改过飞牛桌面端口的：飞牛套件在「应用设置」里填（TINGVIA_NAS_DESKTOP_PORTS_FILE），其他情况用 TINGVIA_NAS_DESKTOP_PORTS（逗号分隔）
 */
export const FNOS_DESKTOP_PORTS = [5666, 5667];

/** 默认端口加上「应用设置」里填的（文件每次现读：改了不用重启） */
export function nasDesktopPortsNow(config: Pick<Config, "nasDesktopPorts" | "nasDesktopPortsFile">): number[] {
  let extra: number[] = [];
  if (config.nasDesktopPortsFile) {
    try {
      extra = parsePorts(readFileSync(config.nasDesktopPortsFile, "utf8")) ?? [];
    } catch {}
  }
  return [...new Set([...config.nasDesktopPorts, ...extra])];
}

/** Host 头 → 同一主机上飞牛桌面的 frame-ancestors 来源；主机名不合法时返回 null（不放行） */
export function nasDesktopAncestors(host: string | undefined, ports: number[] = FNOS_DESKTOP_PORTS): string | null {
  const name = host?.trim().toLowerCase().replace(/:\d+$/, "");
  if (!name || !/^([a-z0-9-]+(\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])$/.test(name)) return null;
  return [`http://${name}`, `https://${name}`, ...ports.flatMap((p) => [`http://${name}:${p}`, `https://${name}:${p}`])].join(" ");
}

/**
 * 网页收听页面的 CSP：只允许同源脚本，封面、音视频都从同源加载；讲义 PDF 用同源 iframe 打开。
 * 只加在页面和静态文件上，不加在 /api 上：资源流在 iframe 里打开 PDF 时不能被 frame-ancestors 'none' 挡住
 */
const WEB_CSP =
  "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
  "connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'; object-src 'none'";

/** 网页收听是单页应用：/works/xxx 这类没有扩展名的页面地址都返回 index.html，由前端路由处理 */
const WEB_PAGE = /^\/(?!(api|admin)(\/|$))[^.]*$/;

const KB = 1024;
const MB = 1024 * KB;
/** JSON 请求体上限：未鉴权的 /auth/join、/admin/api/login 不能被一个几 GB 的请求体撑爆内存 */
const JSON_LIMIT = 256 * KB;
const COVER_LIMIT = 30 * MB;

export function createApp(ctx: AppContext) {
  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    // 直接改 c.res 的头：响应已生成后 c.header() 每次都会重建一次 Response，音视频流会多绕几层
    const h = c.res.headers;
    h.set("X-Content-Type-Options", "nosniff");
    // 资源、封面地址可能带 ?access_token=，别通过 Referer 带出去
    h.set("Referrer-Policy", "no-referrer");
    if (c.req.path.startsWith("/admin")) {
      // 飞牛桌面在 iframe 里打开后台（app/ui/config 的 type: iframe），后台才能用飞牛的文件夹选择框授权目录；
      // 只放行同一台 NAS 上飞牛桌面的端口，别的网站、NAS 上别的应用仍然嵌不进来
      const desktop = ctx.config.nas === "fnos" ? nasDesktopAncestors(c.req.header("host"), nasDesktopPortsNow(ctx.config)) : null;
      h.set("Content-Security-Policy", desktop ? ADMIN_CSP.replace("frame-ancestors 'none'", `frame-ancestors 'self' ${desktop}`) : ADMIN_CSP);
      if (!desktop) h.set("X-Frame-Options", "DENY");
    } else if (!c.req.path.startsWith("/api/")) {
      h.set("Content-Security-Policy", WEB_CSP);
      h.set("X-Frame-Options", "SAMEORIGIN");
    }
  });

  // 帮忙转有声书的电脑、Agent：只认自己的令牌，自己限制请求体大小；排在客户端 API 的跨域、大小限制前面
  app.route(WORKER_PATH, workerRoutes(ctx));

  // 客户端 API 允许跨域，给第三方客户端用；跨域请求只能用 Bearer。
  // 网页收听和服务端同源，用 Cookie；Access-Control-Allow-Origin: * 不允许带 Cookie 的跨域请求读响应，写请求另有同源校验
  // 放在请求体上限前面，413 也带上跨域头，浏览器才能读到错误
  app.use("/api/*", cors({ origin: "*", allowHeaders: ["Authorization", "Content-Type", "Range", "If-Range", "If-None-Match"], exposeHeaders: ["Content-Range", "Content-Length", "Accept-Ranges", "ETag"] }));

  const tooLarge = (c: Context) => apiError(c, 413, "payload_too_large", "请求体太大");
  const jsonLimit = bodyLimit({ maxSize: JSON_LIMIT, onError: tooLarge });
  const coverLimit = bodyLimit({ maxSize: COVER_LIMIT, onError: tooLarge });
  app.use("/api/*", jsonLimit);
  app.use("/admin/api/*", (c, next) => {
    // 只有上传资源不限大小（音视频可能几个 GB）；上传要先登录
    if (c.req.method === "PUT" && /^\/admin\/api\/episodes\/[^/]+\/assets$/.test(c.req.path)) return next();
    if (c.req.method === "PUT" && /^\/admin\/api\/works\/[^/]+\/cover$/.test(c.req.path)) return coverLimit(c, next);
    return jsonLimit(c, next);
  });

  app.route("/api/v1", clientRoutes(ctx));
  app.route("/admin/api", adminRoutes(ctx));
  // Agent（MCP）：自己查令牌和来源，不走上面的跨域设置和 Cookie
  app.route("/mcp", mcpRoutes(ctx));

  app.get("/admin", (c) => c.redirect("/admin/"));
  // 前端静态文件：开发时读仓库里的文件（重新打包后刷新就是新的），单文件二进制里读嵌入的文件。
  // 打包后的脚本有几百 KB：带 ETag，没变就回 304；浏览器支持就 gzip。
  // 每个文件缓存一份内容、ETag 和压缩结果，修改时间变了（开发时重新打包）才重新读
  const cache = new Map<string, { mtime: number; body: Uint8Array<ArrayBuffer>; etag: string; zipped?: Uint8Array<ArrayBuffer> }>();
  const serveFile = async (c: Context, files: Record<string, string>, name: string) => {
    // Object.hasOwn：/admin/constructor 这种名字不能命中原型上的属性
    const path = Object.hasOwn(files, name) ? files[name] : undefined;
    if (!path) return null;
    const file = Bun.file(path);
    let entry = cache.get(path);
    if (!entry || entry.mtime !== file.lastModified) {
      const body = await file.bytes();
      entry = { mtime: file.lastModified, body, etag: `"${Bun.hash(body).toString(36)}"` };
      cache.set(path, entry);
    }
    const { body, etag } = entry;
    const headers: Record<string, string> = {
      "Content-Type": STATIC_TYPES[name.split(".").pop()!] ?? "application/octet-stream",
      "Cache-Control": HASHED_ASSET.test(name) ? "public, max-age=31536000, immutable" : "no-cache",
      ETag: etag,
      Vary: "Accept-Encoding",
    };
    if (c.req.header("if-none-match") === etag) return new Response(null, { status: 304, headers });
    if (COMPRESSED.test(name) || !/\bgzip\b/.test(c.req.header("accept-encoding") ?? "")) return new Response(body, { headers });
    entry.zipped ??= Bun.gzipSync(body);
    return new Response(entry.zipped, { headers: { ...headers, "Content-Encoding": "gzip" } });
  };
  app.get("/admin/*", async (c, next) => (await serveFile(c, ADMIN_FILES, c.req.path.replace(/^\/admin\//, "") || "index.html")) ?? next());
  programRoutes(app);
  // 网页收听挂在根路径；/admin、/api 之外的地址都归它
  app.get("*", async (c, next) => {
    if (/^\/(api|admin)(\/|$)/.test(c.req.path)) return next();
    const name = WEB_PAGE.test(c.req.path) ? "index.html" : c.req.path.slice(1);
    return (await serveFile(c, WEB_FILES, name)) ?? next();
  });

  app.notFound((c) => apiError(c, 404, "not_found", "接口不存在"));
  app.onError((err, c) => {
    console.error(err);
    return apiError(c, 500, "internal", "服务器内部错误");
  });
  return app;
}
