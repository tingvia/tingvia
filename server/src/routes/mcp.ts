import { Hono, type Context } from "hono";
import type { AppContext } from "../context";
import { getLanUrls, getPublicUrl } from "../context";
import { applyCover, COVER_MAX_BYTES, CoverTickets, imageType, readLimited } from "../agents/covers";
import { ToolError } from "../agents/errors";
import { agentByHeader } from "../agents/tokens";
import { isHttps } from "../lib/browser";
import { usesForwarded } from "../lib/client-ip";
import { mcpHandler } from "../mcp/server";

// Agent 接口：POST /mcp和封面的一次性上传地址 PUT /mcp/covers/<密钥>。
// 只认 `Authorization: Bearer tvk_…`：后台 Cookie、网页收听的 Cookie、设备令牌、?access_token= 都不行。

export function mcpRoutes(ctx: AppContext) {
  const app = new Hono();
  const handle = mcpHandler();
  const tickets = new CoverTickets();

  app.use("*", async (c, next) => {
    if (!allowedOrigin(ctx, c)) return rpcError(c, 403, "Requests from this Origin are not allowed.");
    await next();
    c.res.headers.set("Cache-Control", "no-store");
  });

  app.all("/", async (c) => {
    // 先查令牌再读请求体：没有令牌的人连解析 JSON 都触发不了
    const agent = agentByHeader(ctx.db, c.req.header("authorization"));
    if (!agent) {
      c.header("WWW-Authenticate", 'Bearer realm="tingvia"');
      return rpcError(c, 401, "Missing or invalid token. Add a new connection in the Tingvia admin page, under Agent.");
    }
    return handle(c.req.raw, { ctx, agent, origin: requestOrigin(ctx, c), tickets });
  });

  // 地址本身就是凭证（256 位随机数、10 分钟、一次）：上传的 curl 不用再带令牌
  app.on(["PUT", "POST"], "/covers/:secret", async (c) => {
    const secret = c.req.param("secret");
    const ticket = tickets.take(secret);
    if (!ticket) return c.json({ error: "This upload address has expired or was already used. Call set_cover again." }, 404);
    let done = false;
    try {
      const declared = Number(c.req.header("content-length") ?? 0);
      const image = declared > COVER_MAX_BYTES ? null : await readLimited(c.req.raw.body, COVER_MAX_BYTES);
      if (!image) return c.json({ error: `The image is too large (limit ${COVER_MAX_BYTES / 1024 / 1024} MB). Send a smaller one to the same address.` }, 413);
      const type = imageType(image);
      if (!type) return c.json({ error: "Not a JPEG, PNG or WebP image. Send the raw file as the request body to the same address." }, 415);
      const result = applyCover(ctx, ticket, image, type);
      done = true;
      return c.json({ ok: true, work_id: result.workId, title: result.title });
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
      done = true;
      return c.json({ error: e.message }, 409);
    } finally {
      if (!done) tickets.putBack(secret, ticket);
    }
  });

  // 这个地址下别的路径不能落到网页收听的页面上
  app.all("*", (c) => rpcError(c, 404, "Not found. The MCP endpoint is /mcp."));
  return app;
}

const rpcError = (c: Context, status: 401 | 403 | 404, message: string) => c.json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }, status);

const hostOf = (url: string) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
};

/**
 * 规范要求校验 Origin，防 DNS 重绑定：恶意网页把自己的域名解析到这台服务器，浏览器就当它是同源。
 * 命令行、桌面客户端不带 Origin，直接放行。带了的（网页）要是：设置过的对外 / 局域网地址；
 * 或者和 Host 一样、而且 Host 是 IP、localhost、.local——这几种没法拿来重绑定。
 * 只比 Origin 和 Host 是不够的：重绑定时两个都是攻击者的域名。
 */
export function allowedOrigin(ctx: AppContext, c: Context): boolean {
  const origin = c.req.header("origin");
  if (origin === undefined) return true;
  const from = hostOf(origin);
  if (!from) return false;
  const configured = [getPublicUrl(ctx, "http://unset.invalid"), ...getLanUrls(ctx)].map(hostOf);
  if (from !== "unset.invalid" && configured.includes(from)) return true;
  const name = from.replace(/:\d+$/, "");
  const fixed = /^\d+\.\d+\.\d+\.\d+$/.test(name) || name.startsWith("[") || name === "localhost" || name.endsWith(".local");
  return fixed && from === c.req.header("host")?.toLowerCase();
}

/** Agent 连进来用的地址：上传地址和它同一个主机，Agent 一定够得着 */
function requestOrigin(ctx: AppContext, c: Context): string {
  const { trustProxy } = ctx.config;
  const host = (usesForwarded(c, trustProxy) && c.req.header("x-forwarded-host")?.split(",")[0]?.trim()) || c.req.header("host") || new URL(c.req.url).host;
  // Host 是对方给的：不像主机名的（带空格、引号、斜杠）不拼进命令里
  const safe = /^[\w.\-[\]:]+$/.test(host) ? host : new URL(c.req.url).host;
  return `${isHttps(c, trustProxy) ? "https" : "http"}://${safe}`;
}
