import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { createApp } from "../src/app";
import { describeBrowser } from "../src/lib/browser";
import { WEB_FILES } from "../src/embedded.js";

// 网页收听的服务端部分：Cookie 鉴权、浏览器设备名、CSRF 校验、/ 路由

const BASE = "http://tingvia.test";
const PASSWORD = "test-password-123";
const WIN_CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
let dir: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let adminCookie: string;

const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

function admin(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", adminCookie);
  headers.set("x-tingvia-admin", "1");
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  return app.request(`${BASE}/admin/api${path}`, { ...init, headers });
}

/** 模拟本站页面发出的请求（Sec-Fetch-Site: same-origin），可以覆盖请求头 */
function web(path: string, init: RequestInit & { cookie?: string } = {}) {
  const headers = new Headers({ "sec-fetch-site": "same-origin", "user-agent": WIN_CHROME });
  for (const [k, v] of new Headers(init.headers)) headers.set(k, v);
  if (init.cookie) headers.set("cookie", init.cookie);
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  return app.request(`${BASE}/api/v1${path}`, { ...init, headers });
}

const newInvite = async () => (await json(admin("/invites", { method: "POST", body: JSON.stringify({}) }))).code as string;

/** Set-Cookie 里的 tingvia_web=…（只取键值） */
const webCookieOf = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith("tingvia_web="));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "tingvia-web-"));
  ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: dir, TINGVIA_ADMIN_PASSWORD: PASSWORD }), () => {});
  app = createApp(ctx);
  const res = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  adminCookie = res.headers.get("set-cookie")!.split(";")[0]!;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("浏览器设备名", () => {
  test("认出常见系统和浏览器", () => {
    expect(describeBrowser(WIN_CHROME)).toBe("Windows Chrome");
    expect(describeBrowser("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")).toBe("Windows Edge");
    expect(describeBrowser("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15")).toBe("macOS Safari");
    expect(describeBrowser("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("Linux Firefox");
    expect(describeBrowser("Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36")).toBe("Android Samsung Internet");
    expect(describeBrowser("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")).toBe("Android Chrome");
    expect(describeBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1")).toBe("iPhone Chrome");
    expect(describeBrowser("curl/8.7.1")).toBe("");
  });
});

describe("网页加入与 Cookie 鉴权", () => {
  // /auth/join 每个 IP 每分钟限 10 次，测试里加入得多：每个用例换一个新的 app（限流器跟着 app），数据库不变
  beforeEach(() => {
    app = createApp(ctx);
  });

  test("cookie: true 下发 HttpOnly Cookie，响应体里没有令牌，设备名按浏览器起", async () => {
    const res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code: await newInvite(), cookie: true }), headers: { "accept-language": "zh-CN" } });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.token).toBeUndefined();
    expect(body).toMatchObject({ serverId: ctx.serverId });
    const set = webCookieOf(res)!;
    expect(set).toContain("HttpOnly");
    expect(set).toContain("SameSite=Lax");
    expect(set).toContain("Path=/api/v1");
    expect(set).not.toContain("Secure"); // http 打开时不能加 Secure，否则浏览器不发
    const cookie = set.split(";")[0]!;

    const me = await json(web("/auth/me", { cookie }));
    expect(me.device).toMatchObject({ id: body.deviceId, name: "浏览器 · Windows Chrome" });
    // 后台设备列表里看得到，名字一样
    const devices = await json(admin("/devices"));
    expect(devices.items.find((d: any) => d.id === body.deviceId).name).toBe("浏览器 · Windows Chrome");
  });

  test("英文界面、认不出的浏览器、自己给了设备名", async () => {
    let res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code: await newInvite(), cookie: true }), headers: { "user-agent": "curl/8" } });
    let me = await json(web("/auth/me", { cookie: webCookieOf(res)!.split(";")[0] }));
    expect(me.device.name).toBe("Browser");
    res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code: await newInvite(), cookie: true }) });
    me = await json(web("/auth/me", { cookie: webCookieOf(res)!.split(";")[0] }));
    expect(me.device.name).toBe("Browser · Windows Chrome");
    res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code: await newInvite(), cookie: true, deviceName: "书房电脑" }) });
    me = await json(web("/auth/me", { cookie: webCookieOf(res)!.split(";")[0] }));
    expect(me.device.name).toBe("书房电脑");
  });

  test("HTTPS（含信任的代理）下 Cookie 带 Secure", async () => {
    const res = await app.request("https://tingvia.test/api/v1/auth/join", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ code: await newInvite(), cookie: true }),
    });
    expect(webCookieOf(res)).toContain("Secure");
  });

  test("App 的加入方式不变：返回令牌、不发 Cookie", async () => {
    const res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code: await newInvite(), deviceName: "iPhone" }) });
    expect(((await res.json()) as any).token).toBeString();
    expect(webCookieOf(res)).toBeUndefined();
  });

  test("跨站页面不能用 cookie 方式加入", async () => {
    const code = await newInvite();
    for (const headers of [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]) {
      const res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code, cookie: true }), headers });
      expect(res.status).toBe(403);
      expect(((await res.json()) as any).error.code).toBe("csrf");
    }
    // 邀请码没被用掉
    const invite = (await json(admin("/invites"))).items.find((i: any) => i.code === code);
    expect(invite.uses).toBe(0);
  });

  test("媒体接口用 Cookie 鉴权，不用把令牌放进链接", async () => {
    const res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code: await newInvite(), cookie: true }) });
    const cookie = webCookieOf(res)!.split(";")[0]!;
    expect((await web("/works", { cookie })).status).toBe(200);
    expect((await web("/home", { cookie })).status).toBe(200);
    // 资源不存在是 404 而不是 401：鉴权已经过了
    expect((await web("/assets/nope/stream", { cookie })).status).toBe(404);
    expect((await web("/works/nope/cover", { cookie })).status).toBe(404);
    expect((await web("/works")).status).toBe(401);
  });

  test("Bearer 优先：带了 Bearer 就不看 Cookie", async () => {
    const res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code: await newInvite(), cookie: true }) });
    const cookie = webCookieOf(res)!.split(";")[0]!;
    expect((await web("/works", { cookie, headers: { authorization: "Bearer nope" } })).status).toBe(401);
  });

  test("Cookie 鉴权的写请求要来自本站页面", async () => {
    const res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code: await newInvite(), cookie: true }) });
    const cookie = webCookieOf(res)!.split(";")[0]!;
    const leave = (headers: Record<string, string>) => app.request(`${BASE}/api/v1/auth/leave`, { method: "POST", headers: { cookie, ...headers } });

    const cases: Record<string, string>[] = [
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
      { origin: "https://evil.example" },
      { origin: "null" },
      {}, // 两个头都没有
    ];
    for (const headers of cases) {
      const r = await leave(headers);
      expect(r.status).toBe(403);
      expect(((await r.json()) as any).error.code).toBe("csrf");
    }
    // 设备还在
    expect((await json(web("/auth/me", { cookie }))).device).not.toBeNull();

    // 老浏览器没有 Sec-Fetch-Site：Origin 和 Host 一致就行（不比协议，TLS 可能在代理上终止）
    expect((await leave({ origin: "https://tingvia.test" })).status).toBe(204);
  });

  test("信任代理时 Origin 和 X-Forwarded-Host 比较", async () => {
    const proxied = createApp(await createContext(loadConfig({ TINGVIA_DATA_DIR: join(dir, "proxy"), TINGVIA_ADMIN_PASSWORD: PASSWORD, TINGVIA_TRUST_PROXY: "1" }), () => {}));
    const login = await proxied.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
    const ac = login.headers.get("set-cookie")!.split(";")[0]!;
    const inv = await json(proxied.request(`${BASE}/admin/api/invites`, { method: "POST", headers: { cookie: ac, "x-tingvia-admin": "1", "content-type": "application/json" }, body: "{}" }));
    const joinVia = (headers: Record<string, string>) =>
      proxied.request("http://127.0.0.1:8080/api/v1/auth/join", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ code: inv.code, cookie: true }) });
    expect((await joinVia({ origin: "https://books.example", "x-forwarded-host": "evil.example" })).status).toBe(403);
    const ok = await joinVia({ origin: "https://books.example", "x-forwarded-host": "books.example", "x-forwarded-proto": "https" });
    expect(ok.status).toBe(200);
    expect(webCookieOf(ok)).toContain("Secure");
  });

  test("退出：吊销设备并删掉 Cookie；之后旧 Cookie 401 并被清除", async () => {
    const res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code: await newInvite(), cookie: true }) });
    const cookie = webCookieOf(res)!.split(";")[0]!;
    const leave = await web("/auth/leave", { method: "POST", cookie });
    expect(leave.status).toBe(204);
    expect(webCookieOf(leave)).toMatch(/Max-Age=0/);
    const after = await web("/works", { cookie });
    expect(after.status).toBe(401);
    expect(((await after.json()) as any).error.code).toBe("invalid_token");
    expect(webCookieOf(after)).toMatch(/Max-Age=0/);
  });

  test("后台撤销设备后 Cookie 立即失效", async () => {
    const res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code: await newInvite(), cookie: true }) });
    const { deviceId }: any = await res.json();
    const cookie = webCookieOf(res)!.split(";")[0]!;
    expect((await admin(`/devices/${deviceId}`, { method: "DELETE" })).status).toBeLessThan(300);
    expect((await web("/works", { cookie })).status).toBe(401);
  });

  test("/server/info：带有效 Cookie 算自己人，能看到局域网地址", async () => {
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ publicUrl: "https://books.example", lanUrls: ["http://192.168.1.10:8080"] }) });
    const outside = { "x-forwarded-for": "203.0.113.9" };
    const scopes = async (cookie?: string) =>
      ((await json(app.request("http://books.example/api/v1/server/info", { headers: { ...outside, ...(cookie && { cookie }) } }))).addresses ?? []).map((a: any) => a.scope);
    expect(await scopes()).not.toContain("lan");
    const res = await web("/auth/join", { method: "POST", body: JSON.stringify({ code: await newInvite(), cookie: true }) });
    expect(await scopes(webCookieOf(res)!.split(";")[0])).toContain("lan");
    expect(await scopes("tingvia_web=nope")).not.toContain("lan");
  });
});

describe("扫码登录（App 确认，浏览器拿自己的令牌）", () => {
  beforeEach(async () => {
    app = createApp(ctx);
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "invite" }) });
  });

  /** 用 App 的方式加入一台手机，返回它的令牌 */
  const phone = async (name = "iPhone") =>
    (await json(app.request(`${BASE}/api/v1/auth/join`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: await newInvite(), deviceName: name }) }))).token as string;
  const fromApp = (path: string, token: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    if (typeof init.body === "string") headers.set("content-type", "application/json");
    return app.request(`${BASE}/api/v1${path}`, { ...init, headers });
  };
  const start = async () => json(web("/auth/web-login", { method: "POST", headers: { "accept-language": "zh-CN" } }));
  const poll = (id: string, secret: string) => web("/auth/web-login/poll", { method: "POST", body: JSON.stringify({ id, secret }), headers: { "accept-language": "zh-CN" } });

  test("发起 → App 查看 → 确认 → 浏览器拿到 Cookie，设备单独出现", async () => {
    const req = await start();
    expect(req.link).toBe(`tingvia://web-login?sid=${encodeURIComponent(ctx.serverId)}&id=${req.id}`);
    expect(req.secret).toBeString();
    expect(await json(poll(req.id, req.secret))).toEqual({ status: "pending" });

    const token = await phone();
    const seen = await json(fromApp(`/auth/web-login/${req.id}`, token));
    expect(seen).toMatchObject({ browser: "Windows Chrome", lan: false });
    expect((await fromApp(`/auth/web-login/${req.id}`, token, { method: "POST", body: JSON.stringify({ approve: true }) })).status).toBe(204);

    const res = await poll(req.id, req.secret);
    const body: any = await res.json();
    expect(body).toMatchObject({ status: "approved", serverId: ctx.serverId });
    expect(body.token).toBeUndefined();
    const cookie = webCookieOf(res)!;
    expect(cookie).toContain("HttpOnly");
    expect((await web("/works", { cookie: cookie.split(";")[0] })).status).toBe(200);

    const devices = (await json(admin("/devices"))).items as any[];
    expect(devices.find((d) => d.id === body.deviceId)?.name).toBe("浏览器 · Windows Chrome");
    // 取走一次就没了
    expect(await json(poll(req.id, req.secret))).toEqual({ status: "expired" });
  });

  test("看到二维码的人没有 secret 拿不到令牌；没令牌的不能确认", async () => {
    const req = await start();
    expect(await json(poll(req.id, "wrong"))).toEqual({ status: "expired" });
    expect((await app.request(`${BASE}/api/v1/auth/web-login/${req.id}`)).status).toBe(401);
    expect((await app.request(`${BASE}/api/v1/auth/web-login/${req.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approve: true }) })).status).toBe(401);
    expect(await json(poll(req.id, req.secret))).toEqual({ status: "pending" });
  });

  test("拒绝后浏览器收到 denied，App 再确认 404", async () => {
    const req = await start();
    const token = await phone();
    expect((await fromApp(`/auth/web-login/${req.id}`, token, { method: "POST", body: JSON.stringify({ approve: false }) })).status).toBe(204);
    expect((await fromApp(`/auth/web-login/${req.id}`, token, { method: "POST", body: JSON.stringify({ approve: true }) })).status).toBe(404);
    expect(await json(poll(req.id, req.secret))).toEqual({ status: "denied" });
    expect((await fromApp("/auth/web-login/nope", token)).status).toBe(404);
  });

  test("跨站页面不能发起、不能轮询", async () => {
    expect((await web("/auth/web-login", { method: "POST", headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    const req = await start();
    expect((await web("/auth/web-login/poll", { method: "POST", body: JSON.stringify({ id: req.id, secret: req.secret }), headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
  });

  test("private 模式默认不允许（和 /auth/pair 同一个开关），后台打开后可以；public 不需要", async () => {
    const token = await phone();
    const req = await start();
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "private" }) });
    let res = await web("/auth/web-login", { method: "POST" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.code).toBe("pairing_disabled");
    // 切到 private 之前发起的，也不能被确认
    res = await fromApp(`/auth/web-login/${req.id}`, token, { method: "POST", body: JSON.stringify({ approve: true }) });
    expect(res.status).toBe(403);
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ devicePairing: true }) });
    expect((await web("/auth/web-login", { method: "POST" })).status).toBe(200);
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "public" }) });
    expect((await web("/auth/web-login", { method: "POST" })).status).toBe(400);
  });

  test("参数不对返回 400；一个 IP 同时最多 5 个待确认的二维码", async () => {
    expect((await web("/auth/web-login/poll", { method: "POST", body: JSON.stringify({ id: 1 }) })).status).toBe(400);
    const token = await phone();
    const req = await start();
    expect((await fromApp(`/auth/web-login/${req.id}`, token, { method: "POST", body: JSON.stringify({ approve: "yes" }) })).status).toBe(400);
    for (let i = 0; i < 4; i++) expect((await web("/auth/web-login", { method: "POST" })).status).toBe(200);
    const res = await web("/auth/web-login", { method: "POST" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });
});

describe("/ 路由", () => {
  test("/ 是网页收听，不再跳后台；后台仍在 /admin", async () => {
    const home = await app.request(`${BASE}/`);
    expect(home.status).toBe(200);
    expect(home.headers.get("content-type")).toStartWith("text/html");
    expect(await home.text()).toContain('src="/index.js"');
    expect((await app.request(`${BASE}/admin`)).headers.get("location")).toBe("/admin/");
    expect(await (await app.request(`${BASE}/admin/`)).text()).toContain('src="/admin/index.js"');
  });

  test("前端路由地址都返回页面；文件按类型返回；不存在的文件 404", async () => {
    for (const path of ["/works", "/works/abc", "/works/abc/read/def", "/join", "/search"]) {
      const res = await app.request(`${BASE}${path}`);
      expect(res.headers.get("content-type")).toStartWith("text/html");
    }
    expect((await app.request(`${BASE}/index.js`)).headers.get("content-type")).toStartWith("text/javascript");
    expect((await app.request(`${BASE}/nope.js`)).status).toBe(404);
    // /api 下不存在的接口仍是 JSON 错误，不会被当成页面
    for (const path of ["/api", "/api/v1/nope"]) {
      const res = await app.request(`${BASE}${path}`);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toStartWith("application/json");
    }
  });

  test("页面带 CSP：只允许同源脚本和媒体；接口不带", async () => {
    const csp = (await app.request(`${BASE}/`)).headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("media-src 'self'");
    expect(csp).not.toContain("frame-ancestors 'none'");
    expect((await app.request(`${BASE}/api/v1/server/info`)).headers.get("content-security-policy")).toBeNull();
  });

  test("PWA：manifest、Service Worker、图标地址固定，页面里有链接", async () => {
    const manifest = await app.request(`${BASE}/manifest.webmanifest`);
    expect(manifest.headers.get("content-type")).toStartWith("application/manifest+json");
    expect(((await manifest.json()) as any).start_url).toBe("/");
    const sw = await app.request(`${BASE}/sw.js`);
    expect(sw.headers.get("content-type")).toStartWith("text/javascript");
    expect(sw.headers.get("cache-control")).toBe("no-cache"); // 升级后浏览器要能拿到新的 sw.js
    expect((await app.request(`${BASE}/icon-512.png`)).headers.get("content-type")).toBe("image/png");
    const html = await (await app.request(`${BASE}/`)).text();
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest">');
  });

  test("网页收听产物都嵌入了", async () => {
    const { readdirSync } = await import("node:fs");
    expect(Object.keys(WEB_FILES).sort()).toEqual(readdirSync(join(import.meta.dir, "../web/dist")).sort());
  });
});
