import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { addressScope, createContext, type AppContext } from "../src/context";
import { createApp } from "../src/app";
import { sha256 } from "../src/lib/crypto";

// 一个服务端多个地址（server/README.md「一个服务端多个地址」，spec/openapi.yaml「多个地址」）

const PASSWORD = "test-password-123";
let dir: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let cookie = "";
/** 已加入设备的令牌：/server/info 只把局域网地址告诉自己人 */
let token = "";

function admin(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-tingvia-admin", "1");
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  return app.request(`http://192.168.1.10:8080/admin/api${path}`, { ...init, headers });
}
const info = async (headers: Record<string, string> = {}, auth = true): Promise<any> =>
  (await app.request("http://192.168.1.10:8080/api/v1/server/info", { headers: { ...(auth && { authorization: `Bearer ${token}` }), ...headers } })).json();

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "tingvia-addr-"));
  ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: dir, TINGVIA_ADMIN_PASSWORD: PASSWORD }), () => {});
  app = createApp(ctx);
  const res = await app.request("http://192.168.1.10:8080/admin/api/login", { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const inv: any = await (await admin("/invites", { method: "POST", body: JSON.stringify({}) })).json();
  const joined: any = await (await app.request("http://192.168.1.10:8080/api/v1/auth/join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: inv.code }) })).json();
  token = joined.token;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("地址分类：私有 IP、localhost、.local 是局域网，其余（含 Tailscale）是外网", () => {
  for (const u of ["http://192.168.1.10:8080", "http://10.0.0.2", "http://172.20.1.1", "http://127.0.0.1:8080", "http://localhost", "http://diskstation.local:8080", "http://[fd00::1]:8080"]) {
    expect([u, addressScope(u)]).toEqual([u, "lan"]);
  }
  for (const u of ["https://audio.example.com", "http://100.101.102.103:8080", "http://172.32.0.1", "http://8.8.8.8"]) {
    expect([u, addressScope(u)]).toEqual([u, "internet"]);
  }
});

describe("地址列表", () => {
  test("什么都没设置：用请求的地址", async () => {
    expect((await info()).addresses).toEqual([{ url: "http://192.168.1.10:8080", scope: "lan" }]);
  });

  test("没设置过对外地址：设置接口分开返回保存值（空）和默认值（请求的地址），只改别的设置不会把它固化", async () => {
    let s: any = await (await admin("/settings")).json();
    expect(s.publicUrlSaved).toBe("");
    expect(s.publicUrlDefault).toBe("http://192.168.1.10:8080");
    expect(s.publicUrl).toBe("http://192.168.1.10:8080");
    s = await (await admin("/settings", { method: "PATCH", body: JSON.stringify({ name: "改个名" }) })).json();
    expect(s.publicUrlSaved).toBe("");
    // 换个地址打开后台：默认值跟着变，说明没存下来
    const other: any = await (await app.request("http://nas.local:8080/admin/api/settings", { headers: { cookie, "x-tingvia-admin": "1" } })).json();
    expect(other.publicUrl).toBe("http://nas.local:8080");
  });

  test("后台设置对外地址和局域网地址：外网排前面；二维码里每个地址一个 url 参数", async () => {
    const s: any = await (await admin("/settings", { method: "PATCH", body: JSON.stringify({ publicUrl: "https://audio.example.com/", lanUrls: ["http://192.168.1.10:8080/", "http://nas.local:8080", "http://nas.local:8080"] }) })).json();
    expect(s.lanUrls).toEqual(["http://192.168.1.10:8080", "http://nas.local:8080"]);
    expect(s.publicUrlSaved).toBe("https://audio.example.com");
    expect(s.addresses).toEqual([
      { url: "https://audio.example.com", scope: "internet" },
      { url: "http://192.168.1.10:8080", scope: "lan" },
      { url: "http://nas.local:8080", scope: "lan" },
    ]);
    expect((await info()).addresses).toEqual(s.addresses);
    // 没有令牌、不在局域网里：只有外网地址，不把内网 IP 暴露出去
    expect((await info({}, false)).addresses).toEqual([{ url: "https://audio.example.com", scope: "internet" }]);
    expect((await info({ authorization: "Bearer nope" }, false)).addresses).toEqual([{ url: "https://audio.example.com", scope: "internet" }]);
    expect(Array.isArray(s.lanSuggestions)).toBe(true);

    const inv: any = await (await admin("/invites", { method: "POST", body: "{}" })).json();
    const link = new URL(inv.joinUrl);
    expect(link.searchParams.getAll("url")).toEqual(["https://audio.example.com", "http://192.168.1.10:8080", "http://nas.local:8080"]);
    // 老客户端只取第一个 url
    expect(link.searchParams.get("url")).toBe("https://audio.example.com");
    expect(link.searchParams.get("sid")).toBe(ctx.serverId);
    // 邀请网页放在第一个地址（外网）下，带同样的参数
    const page = new URL(inv.inviteUrl);
    expect(page.origin + page.pathname).toBe("https://audio.example.com/invite");
    // 参数在 # 后面（不进访问日志）
    expect(page.search).toBe("");
    expect(page.hash).toBe(`#${link.search.slice(1)}`);
  });

  test("格式不对的局域网地址被拒绝", async () => {
    const res = await admin("/settings", { method: "PATCH", body: JSON.stringify({ lanUrls: ["192.168.1.10"] }) });
    expect(res.status).toBe(400);
  });

  test("TINGVIA_LAN_URL 锁定局域网地址", async () => {
    const d = mkdtempSync(join(tmpdir(), "tingvia-addr2-"));
    try {
      const c2 = await createContext(
        loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_LAN_URL: "http://10.0.0.5:8080;http://nas.local:8080", TINGVIA_TRUST_PROXY: "1" }),
        () => {},
      );
      const a2 = createApp(c2);
      // 局域网里的请求（经代理时看 X-Forwarded-For 的最后一跳）不用令牌也能拿到局域网地址
      const r: any = await (await a2.request("http://x/api/v1/server/info", { headers: { "x-forwarded-for": "8.8.8.8, 10.0.0.9" } })).json();
      const outside: any = await (await a2.request("http://x/api/v1/server/info", { headers: { "x-forwarded-for": "10.0.0.9, 8.8.8.8" } })).json();
      expect(outside.addresses).toBeUndefined();
      expect(r.addresses.map((a: any) => a.url)).toEqual(["http://10.0.0.5:8080", "http://nas.local:8080"]);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe("探测时验证服务端身份", () => {
  test("用令牌的 sha256 做 HMAC 回答随机数；不知道的设备、格式不对时不回答", async () => {
    const inv: any = await (await admin("/invites", { method: "POST", body: "{}" })).json();
    const join: any = await (await app.request("http://x/api/v1/auth/join", { method: "POST", body: JSON.stringify({ code: inv.code }), headers: { "content-type": "application/json" } })).json();
    const nonce = "abcdefgh12345678";
    const expected = new Bun.CryptoHasher("sha256", sha256(join.token)).update(nonce).digest("hex");
    expect((await info({ "x-tingvia-probe": `${join.deviceId}.${nonce}` })).probe).toBe(expected);
    // 只知道设备 id、没有令牌：照样回答 probe（由客户端核对），但不算自己人，拿不到局域网地址
    const outsider = await info({ "x-tingvia-probe": `${join.deviceId}.${nonce}` }, false);
    expect(outsider.probe).toBe(expected);
    expect(outsider.addresses).toEqual([{ url: "https://audio.example.com", scope: "internet" }]);
    expect((await info({ "x-tingvia-probe": `nobody.${nonce}` })).probe).toBeUndefined();
    expect((await info({ "x-tingvia-probe": "garbage" })).probe).toBeUndefined();
    expect((await info()).probe).toBeUndefined();
    // 设备被移除后不再回答
    await admin(`/devices/${join.deviceId}`, { method: "DELETE" });
    expect((await info({ "x-tingvia-probe": `${join.deviceId}.${nonce}` })).probe).toBeUndefined();
  });
});
