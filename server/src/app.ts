import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import type { AppContext } from "./context";
import { clientRoutes } from "./routes/client";
import { adminRoutes } from "./routes/admin";
import { apiError } from "./lib/errors";
import { ADMIN_FILES } from "./embedded.js";

const ADMIN_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  webp: "image/webp",
  png: "image/png",
  svg: "image/svg+xml",
  woff2: "font/woff2",
};
/** 打包时带内容 hash 的素材（name-xxxxxxxx.ext）：内容变了名字就变，可以让浏览器一直缓存 */
const HASHED_ASSET = /-[a-z0-9]{8}\.(webp|png|svg|woff2)$/;
/** 本身已经压缩过的格式，再 gzip 没用 */
const COMPRESSED = /\.(webp|png|woff2)$/;

/** 后台页面的 CSP：只加载自己的脚本和样式（app.js 里有内联 style 属性），不允许被别的站点嵌进 iframe */
const ADMIN_CSP =
  "default-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
  "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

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
      h.set("Content-Security-Policy", ADMIN_CSP);
      h.set("X-Frame-Options", "DENY");
    }
  });

  // 客户端 API 允许跨域（将来的 Web 客户端）；鉴权走 Bearer，不依赖 Cookie。
  // 放在请求体上限前面，413 也带上跨域头，浏览器才能读到错误
  app.use("/api/*", cors({ origin: "*", allowHeaders: ["Authorization", "Content-Type", "Range"], exposeHeaders: ["Content-Range", "Content-Length", "Accept-Ranges"] }));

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

  app.get("/", (c) => c.redirect("/admin/"));
  app.get("/admin", (c) => c.redirect("/admin/"));
  // 管理后台静态文件：开发时读仓库里的文件（重新打包后刷新就是新的），单文件二进制里读嵌入的文件。
  // 打包后的脚本有几百 KB：带 ETag，没变就回 304；浏览器支持就 gzip。
  // 每个文件缓存一份内容、ETag 和压缩结果，修改时间变了（开发时重新打包）才重新读
  const cache = new Map<string, { mtime: number; body: Uint8Array<ArrayBuffer>; etag: string; zipped?: Uint8Array<ArrayBuffer> }>();
  app.get("/admin/*", async (c, next) => {
    const name = c.req.path.replace(/^\/admin\//, "") || "index.html";
    // Object.hasOwn：/admin/constructor 这种名字不能命中原型上的属性
    const path = Object.hasOwn(ADMIN_FILES, name) ? ADMIN_FILES[name] : undefined;
    if (!path) return next();
    const file = Bun.file(path);
    let entry = cache.get(name);
    if (!entry || entry.mtime !== file.lastModified) {
      const body = await file.bytes();
      entry = { mtime: file.lastModified, body, etag: `"${Bun.hash(body).toString(36)}"` };
      cache.set(name, entry);
    }
    const { body, etag } = entry;
    const headers: Record<string, string> = {
      "Content-Type": ADMIN_TYPES[name.split(".").pop()!] ?? "application/octet-stream",
      "Cache-Control": HASHED_ASSET.test(name) ? "public, max-age=31536000, immutable" : "no-cache",
      ETag: etag,
      Vary: "Accept-Encoding",
    };
    if (c.req.header("if-none-match") === etag) return new Response(null, { status: 304, headers });
    if (COMPRESSED.test(name) || !/\bgzip\b/.test(c.req.header("accept-encoding") ?? "")) return new Response(body, { headers });
    entry.zipped ??= Bun.gzipSync(body);
    return new Response(entry.zipped, { headers: { ...headers, "Content-Encoding": "gzip" } });
  });

  app.notFound((c) => apiError(c, 404, "not_found", "接口不存在"));
  app.onError((err, c) => {
    console.error(err);
    return apiError(c, 500, "internal", "服务器内部错误");
  });
  return app;
}
