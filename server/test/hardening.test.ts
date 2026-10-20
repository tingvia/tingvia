import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { createApp } from "../src/app";
import { rateKey } from "../src/lib/client-ip";
import { RateLimiter } from "../src/lib/rate-limit";

// 发布前安全审查补的防护：请求体上限、限流、响应头、后台静态文件

const BASE = "http://tingvia.test";
const PASSWORD = "test-password-123";
let dir: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "tingvia-hard-"));
  ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: dir, TINGVIA_ADMIN_PASSWORD: PASSWORD, TINGVIA_TRUST_PROXY: "1" }), () => {});
  app = createApp(ctx);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  app.request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });

describe("请求体上限", () => {
  test("未鉴权的加入、登录接口不接受超大请求体", async () => {
    const huge = JSON.stringify({ code: "x".repeat(1024 * 1024) });
    for (const path of ["/api/v1/auth/join", "/admin/api/login"]) {
      const res = await post(path, huge, { "x-forwarded-for": "203.0.113.50" });
      expect([path, res.status]).toEqual([path, 413]);
      expect(((await res.json()) as any).error.code).toBe("payload_too_large");
    }
  });
});

describe("限流", () => {
  test("登录被限流时带 Retry-After；按 X-Forwarded-For 最后一跳区分来源", async () => {
    const attempt = (ip: string) => post("/admin/api/login", JSON.stringify({ password: "nope" }), { "x-forwarded-for": `198.51.100.1, ${ip}` });
    for (let i = 0; i < 10; i++) expect((await attempt("203.0.113.7")).status).toBe(401);
    const blocked = await attempt("203.0.113.7");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    // 另一个来源不受影响
    expect((await attempt("203.0.113.8")).status).toBe(401);
  });

  test("IPv6 按 /64 计", () => {
    expect(rateKey("2001:db8:1:2:aaaa::1")).toBe(rateKey("2001:db8:1:2:bbbb:cccc:dddd:eeee"));
    expect(rateKey("2001:db8:1:2::1")).not.toBe(rateKey("2001:db8:1:3::1"));
    expect(rateKey("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(rateKey("192.0.2.1")).toBe("192.0.2.1");
  });

  test("限流表有上限，满了丢最早的", () => {
    const l = new RateLimiter(1, 60_000, 3);
    for (const k of ["a", "b", "c", "d"]) l.take(k, 0);
    // a 被挤掉，重新计数
    expect(l.take("a", 1)).toBe(true);
    expect(l.take("d", 1)).toBe(false);
    expect(l.retryAfter("d", 1)).toBe(60);
  });
});

describe("响应头与后台静态文件", () => {
  test("后台页面有 CSP 和防嵌入，所有响应 nosniff、不带 Referer", async () => {
    const page = await app.request(`${BASE}/admin/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    const api = await app.request(`${BASE}/api/v1/server/info`);
    expect(api.headers.get("x-content-type-options")).toBe("nosniff");
    expect(api.headers.get("referrer-policy")).toBe("no-referrer");
  });

  test("原型上的属性名不会被当成后台文件", async () => {
    for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect([name, (await app.request(`${BASE}/admin/${name}`)).status]).toEqual([name, 404]);
    }
  });

  test("经 https 反向代理登录时 Cookie 带 Secure", async () => {
    const res = await post("/admin/api/login", JSON.stringify({ password: PASSWORD }), { "x-forwarded-for": "203.0.113.20", "x-forwarded-proto": "https" });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("Secure");
    const plain = await post("/admin/api/login", JSON.stringify({ password: PASSWORD }), { "x-forwarded-for": "203.0.113.21" });
    expect(plain.headers.get("set-cookie")).not.toContain("Secure");
  });
});
