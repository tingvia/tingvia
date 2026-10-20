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
};

/** 后台页面的 CSP：只加载自己的脚本和样式（app.js 里有内联 style 属性），不允许被别的站点嵌进 iframe */
const ADMIN_CSP =
  "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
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
    c.header("X-Content-Type-Options", "nosniff");
    // 资源、封面地址可能带 ?access_token=，别通过 Referer 带出去
    c.header("Referrer-Policy", "no-referrer");
    if (c.req.path.startsWith("/admin")) {
      c.header("Content-Security-Policy", ADMIN_CSP);
      c.header("X-Frame-Options", "DENY");
    }
  });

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

  // 客户端 API 允许跨域（将来的 Web 客户端）；鉴权走 Bearer，不依赖 Cookie
  app.use("/api/*", cors({ origin: "*", allowHeaders: ["Authorization", "Content-Type", "Range"], exposeHeaders: ["Content-Range", "Content-Length", "Accept-Ranges"] }));
  app.route("/api/v1", clientRoutes(ctx));
  app.route("/admin/api", adminRoutes(ctx));

  app.get("/", (c) => c.redirect("/admin/"));
  app.get("/admin", (c) => c.redirect("/admin/"));
  // 管理后台静态文件：开发时读仓库里的文件，单文件二进制里读嵌入的文件
  app.get("/admin/*", (c, next) => {
    const name = c.req.path.replace(/^\/admin\//, "") || "index.html";
    // Object.hasOwn：/admin/constructor 这种名字不能命中原型上的属性
    const path = Object.hasOwn(ADMIN_FILES, name) ? ADMIN_FILES[name] : undefined;
    if (!path) return next();
    return new Response(Bun.file(path), { headers: { "Content-Type": ADMIN_TYPES[name.split(".").pop()!] ?? "application/octet-stream", "Cache-Control": "no-cache" } });
  });

  app.notFound((c) => apiError(c, 404, "not_found", "Not Found"));
  app.onError((err, c) => {
    console.error(err);
    return apiError(c, 500, "internal", "服务器内部错误");
  });
  return app;
}
