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

  test("客户端接口的 413 也带跨域头，浏览器能读到错误", async () => {
    const res = await post("/api/v1/auth/join", JSON.stringify({ code: "x".repeat(1024 * 1024) }), { origin: "https://web.example", "x-forwarded-for": "203.0.113.51" });
    expect(res.status).toBe(413);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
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

  test("没设 TRUST_PROXY、代理在内网：访客各算各的；伪造来源也受总数限制", async () => {
    const d = mkdtempSync(join(tmpdir(), "tingvia-hard-auto-"));
    try {
      const c4 = await createContext(loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: PASSWORD }), () => {});
      const a4 = createApp(c4);
      const server = { requestIP: () => ({ address: "172.17.0.1", family: "IPv4", port: 50000 }) };
      const send = async (path: string, body: unknown, ip: string) =>
        (await a4.request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip, "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) }, { server })).status;
      const join_ = (ip: string) => send("/api/v1/auth/join", { code: "WRONG-CODE" }, ip);
      const login = (ip: string) => send("/admin/api/login", {}, ip);
      const scan = (ip: string) => send("/api/v1/auth/web-login", {}, ip);
      // 每种接口：一个访客试满 10 次被拦，别人不受影响；换着（内网）地址试，总共 100 次后也被拦
      for (const [attempt, normal] of [[join_, 403], [login, 401]] as const) {
        for (let i = 0; i < 10; i++) expect(await attempt("203.0.113.7")).toBe(normal);
        expect(await attempt("203.0.113.7")).toBe(429);
        for (let i = 0; i < 90; i++) expect(await attempt(`192.168.5.${i}`)).toBe(normal);
        expect(await attempt("192.168.6.1")).toBe(429);
      }
      // 扫码登录：每个访客最多 5 个等待中的
      for (let i = 0; i < 5; i++) expect(await scan("203.0.113.7")).toBe(200);
      expect(await scan("203.0.113.7")).toBe(429);
      expect(await scan("203.0.113.8")).toBe(200);
      for (let i = 0; i < 93; i++) expect(await scan(`192.168.5.${i}`)).toBe(200);
      expect(await scan("192.168.6.1")).toBe(429);
      c4.libraries.stop();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);

  test("登录成功不占次数；密码错误的照样数，中间登录成功也不清零", async () => {
    const d = mkdtempSync(join(tmpdir(), "tingvia-hard3-"));
    try {
      const c3 = await createContext(loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: "right-password-1", TINGVIA_TRUST_PROXY: "1" }), () => {});
      const a3 = createApp(c3);
      const login = async (password: string) =>
        (await a3.request(`${BASE}/admin/api/login`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify({ password }) })).status;
      for (let i = 0; i < 12; i++) expect(await login("right-password-1")).toBe(200);
      for (let i = 0; i < 5; i++) expect(await login("nope")).toBe(401);
      expect(await login("right-password-1")).toBe(200);
      for (let i = 0; i < 5; i++) expect(await login("nope")).toBe(401);
      expect(await login("nope")).toBe(429);
      expect(await login("right-password-1")).toBe(429);
      c3.libraries.stop();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);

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

  test("过期后重新计数的键排到最后，不会被当成最早的挤掉", () => {
    const l = new RateLimiter(1, 10, 3);
    l.take("a", 0);
    l.take("b", 5);
    // a 过期后重新开始计数（表没满，不触发淘汰），现在 b 才是最早的
    expect(l.take("a", 11)).toBe(true);
    l.take("c", 11);
    // 表满：挤掉的应该是 b，a 还在计数
    l.take("d", 12);
    expect(l.take("a", 13)).toBe(false);
    expect(l.take("b", 13)).toBe(true);
  });

  test("外网的全局登录上限不影响局域网里的管理员；超长的旧密码仍能登录", async () => {
    const longPassword = "长".repeat(300);
    const d = mkdtempSync(join(tmpdir(), "tingvia-hard2-"));
    try {
      const c2 = await createContext(loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: longPassword, TINGVIA_TRUST_PROXY: "1" }), () => {});
      const a2 = createApp(c2);
      const login = (ip: string, password: string) =>
        a2.request(`${BASE}/admin/api/login`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ password }) });
      // 10 个外网 IP 各试 10 次，把全局额度用完
      for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) expect((await login(`203.0.113.${100 + i}`, "nope")).status).toBe(401);
      const fresh = await login("203.0.113.200", longPassword);
      expect(fresh.status).toBe(429);
      expect(((await fresh.json()) as any).error.message).toContain("Too many sign-in attempts");
      // 局域网里不受全局上限影响
      expect((await login("192.168.1.20", longPassword)).status).toBe(200);
      expect((await login("fd00::20", "nope")).status).toBe(401);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);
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
    // 跳转、404 这类 Hono 生成的响应也带上
    for (const path of ["/", "/admin", "/api/v1/nope"]) {
      expect([path, (await app.request(`${BASE}${path}`)).headers.get("x-content-type-options")]).toEqual([path, "nosniff"]);
    }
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

describe("启动", () => {
  test("端口被占用时以非 0 退出，NAS / Docker 才会报错或重启", async () => {
    const blocker = Bun.serve({ port: 0, fetch: () => new Response() });
    const d = mkdtempSync(join(tmpdir(), "tingvia-boot-"));
    try {
      const proc = Bun.spawn(["bun", "src/index.ts"], {
        cwd: join(import.meta.dir, ".."),
        env: { ...process.env, PORT: String(blocker.port), TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: PASSWORD },
        stdout: "ignore",
        stderr: "ignore",
      });
      expect(await proc.exited).not.toBe(0);
    } finally {
      blocker.stop(true);
      rmSync(d, { recursive: true, force: true });
    }
  }, 20_000);
});

describe("请求体字段类型不对：400，不是 500", () => {
  test("加入、登录、集重排", async () => {
    const cases: [string, string][] = [
      ["/api/v1/auth/join", JSON.stringify({ code: 1 })],
      ["/api/v1/auth/join", JSON.stringify({ code: "AAAA-BBBB-CCCC", deviceName: 1 })],
      ["/api/v1/auth/join", "null"],
      ["/admin/api/login", "null"],
      ["/admin/api/login", JSON.stringify({ password: 1 })],
    ];
    for (const [i, [path, body]] of cases.entries()) {
      const res = await post(path, body, { "x-forwarded-for": `203.0.113.${100 + i}` });
      expect([path, body, res.status]).toEqual([path, body, 400]);
    }
    const login = await post("/admin/api/login", JSON.stringify({ password: PASSWORD }), { "x-forwarded-for": "203.0.113.120" });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const admin = { cookie, "x-tingvia-admin": "1" };
    const work = (await (await post("/admin/api/works", JSON.stringify({ title: "t" }), admin)).json()) as any;
    expect((await post(`/admin/api/works/${work.id}/episodes/reorder`, JSON.stringify({ ids: [{ a: 1 }] }), admin)).status).toBe(400);
  });
});
