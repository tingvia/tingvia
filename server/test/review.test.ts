import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { createApp } from "../src/app";
import { getSetting } from "../src/db";

// 发布前审查（2026-11-23）补的：请求体类型检查、私密模式邀请码只能用一次、占位密码、重设密码

const BASE = "http://tingvia.test";
const PASSWORD = "review-password-1";
let dir: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let cookie = "";

function admin(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-tingvia-admin", "1");
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  return app.request(`${BASE}/admin/api${path}`, { ...init, headers });
}

const join_ = (code: string, name: string) =>
  app.request(`${BASE}/api/v1/auth/join`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, deviceName: name }),
  });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "tingvia-review-"));
  ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: dir, TINGVIA_ADMIN_PASSWORD: PASSWORD }), () => {});
  app = createApp(ctx);
  const res = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("后台接口的请求体", () => {
  test("不是 JSON、字段类型不对时返回 400 而不是 500", async () => {
    for (const [path, method, body] of [
      ["/settings", "PATCH", "{not json"],
      ["/settings", "PATCH", JSON.stringify({ name: 1 })],
      ["/settings", "PATCH", JSON.stringify({ publicUrl: false })],
      ["/settings", "PATCH", "[]"],
      ["/password", "POST", JSON.stringify({ current: 123, next: "x" })],
      ["/works", "POST", JSON.stringify({ title: "书", author: 5 })],
      ["/invites", "POST", JSON.stringify({ maxUses: "3" })],
    ] as const) {
      const res = await admin(path, { method, body });
      expect([path, body, res.status]).toEqual([path, body, 400]);
      expect(((await res.json()) as any).error.code).toBe("invalid_request");
    }
  });

  test("没有请求体时按空对象处理（建邀请用默认值）", async () => {
    const res = await admin("/invites", { method: "POST" });
    expect(res.status).toBe(201);
  });
});

describe("私密模式", () => {
  test("切到私密之前建的多次邀请码，切换后也只能再用一次", async () => {
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "invite" }) });
    const inv = (await (await admin("/invites", { method: "POST", body: JSON.stringify({ maxUses: 5 }) })).json()) as any;
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "private" }) });
    expect((await join_(inv.code, "iPhone")).status).toBe(200);
    expect((await join_(inv.code, "iPad")).status).not.toBe(200);
    // 切回邀请模式：按邀请码自己的次数
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ accessMode: "invite" }) });
    expect((await join_(inv.code, "iPad")).status).toBe(200);
  });
});

describe("管理员密码", () => {
  test("示例里的占位密码不会成为真正的密码", async () => {
    const d = mkdtempSync(join(tmpdir(), "tingvia-placeholder-"));
    try {
      const logs: string[] = [];
      const c = await createContext(loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: "换成你的密码" }), (m) => logs.push(m));
      const hash = getSetting(c.db, "adminPasswordHash")!;
      expect(await Bun.password.verify("换成你的密码", hash)).toBe(false);
      expect(logs.some((l) => l.includes("占位密码"))).toBe(true);
      expect(logs.some((l) => l.includes("已生成管理员初始密码"))).toBe(true);
      c.libraries.stop();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("TINGVIA_RESET_ADMIN_PASSWORD 重设密码并让所有登录失效", async () => {
    const d = mkdtempSync(join(tmpdir(), "tingvia-reset-"));
    try {
      const first = await createContext(loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: "old-password-1" }), () => {});
      const a1 = createApp(first);
      const login = await a1.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: "old-password-1" }) });
      const session = login.headers.get("set-cookie")!.split(";")[0]!;
      first.libraries.stop();

      // 不带重设：环境变量里的新密码不生效（只在首次启动时用）
      const second = await createContext(loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: "new-password-1" }), () => {});
      expect(await Bun.password.verify("old-password-1", getSetting(second.db, "adminPasswordHash")!)).toBe(true);
      second.libraries.stop();

      const third = await createContext(
        loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: "new-password-1", TINGVIA_RESET_ADMIN_PASSWORD: "1" }),
        () => {},
      );
      expect(await Bun.password.verify("new-password-1", getSetting(third.db, "adminPasswordHash")!)).toBe(true);
      const a3 = createApp(third);
      const res = await a3.request(`${BASE}/admin/api/session`, { headers: { cookie: session, "x-tingvia-admin": "1" } });
      expect(res.status).toBe(401);
      third.libraries.stop();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
