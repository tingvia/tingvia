import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { applyPasswordResetFile, createContext, PASSWORD_RESET_FILE, WIZARD_PASSWORD_FILE, WIZARD_PASSWORD_KNOWN_FILE, type AppContext } from "../src/context";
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
      expect(logs.some((l) => l.includes("placeholder"))).toBe(true);
      expect(logs.some((l) => l.includes("Generated an initial admin password"))).toBe(true);
      c.libraries.stop();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("数据目录里的 reset-admin-password：运行中重设密码、登录失效、文件删掉；太短的不用", async () => {
    const d = mkdtempSync(join(tmpdir(), "tingvia-reset-file-"));
    try {
      const logs: string[] = [];
      const c = await createContext(loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: "old-password-1", TINGVIA_NAS: "fnos" }), (m) => logs.push(m));
      const app = createApp(c);
      const hint = await app.request(`${BASE}/admin/api/login-hint`);
      expect(await hint.json()).toEqual({ nas: "fnos", managed: false });
      const login = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: "old-password-1" }) });
      const session = login.headers.get("set-cookie")!.split(";")[0]!;
      const file = join(d, PASSWORD_RESET_FILE);

      writeFileSync(file, "short\n");
      expect(await applyPasswordResetFile(c.db, d, (m) => logs.push(m))).toBe(false);
      expect(existsSync(file)).toBe(false);
      expect(await Bun.password.verify("old-password-1", getSetting(c.db, "adminPasswordHash")!)).toBe(true);

      // 结尾一个换行（echo 写的）去掉，中间的空格和引号原样保留
      writeFileSync(file, "new pass 'word\n");
      expect(await applyPasswordResetFile(c.db, d, (m) => logs.push(m))).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(await Bun.password.verify("new pass 'word", getSetting(c.db, "adminPasswordHash")!)).toBe(true);
      const res = await app.request(`${BASE}/admin/api/session`, { headers: { cookie: session, "x-tingvia-admin": "1" } });
      expect(res.status).toBe(401);
      expect(logs.some((l) => l.includes("Admin password reset from reset-admin-password"))).toBe(true);
      c.libraries.stop();

      // 读不了的（NAS 脚本以 root 写、权限 600）：记日志，同一个文件不反复记
      if (process.getuid?.() !== 0) {
        writeFileSync(file, "unreadable-1", { mode: 0o000 });
        logs.length = 0;
        expect(await applyPasswordResetFile(c.db, d, (m) => logs.push(m))).toBe(false);
        expect(await applyPasswordResetFile(c.db, d, (m) => logs.push(m))).toBe(false);
        expect(logs.filter((l) => l.includes("Couldn't read")).length).toBe(1);
        rmSync(file);
      }

      // 服务没在运行时写的：下次启动时重设
      writeFileSync(file, "boot-password-1");
      const c2 = await createContext(loadConfig({ TINGVIA_DATA_DIR: d }), () => {});
      expect(await Bun.password.verify("boot-password-1", getSetting(c2.db, "adminPasswordHash")!)).toBe(true);
      expect(existsSync(file)).toBe(false);
      c2.libraries.stop();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("重设密码后登录限流清零", async () => {
    const d = mkdtempSync(join(tmpdir(), "tingvia-reset-limit-"));
    try {
      const c = await createContext(loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: "old-password-1" }), () => {});
      const app = createApp(c);
      const login = (password: string) =>
        app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password }), headers: { "x-forwarded-for": "192.168.1.20" } });
      // 忘了密码，把次数试光了
      for (let i = 0; i < 10; i++) expect((await login("wrong-guess")).status).toBe(401);
      expect((await login("wrong-guess")).status).toBe(429);
      writeFileSync(join(d, PASSWORD_RESET_FILE), "fresh-password-1");
      expect(await applyPasswordResetFile(c.db, d, () => {})).toBe(true);
      const ok = await login("fresh-password-1");
      expect(ok.status).toBe(200);

      c.libraries.stop();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("飞牛向导的 wizard-admin-password：新值重设；之后回调带着同一个值不再重设（后台改过的密码不被改回去）；换个值再重设", async () => {
    const d = mkdtempSync(join(tmpdir(), "tingvia-wizard-reset-"));
    try {
      const c = await createContext(loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: "old-password-1" }), () => {});
      const app = createApp(c);
      const verify = async (p: string) => Bun.password.verify(p, getSetting(c.db, "adminPasswordHash")!);
      const wizard = join(d, WIZARD_PASSWORD_FILE);

      writeFileSync(wizard, "wizard-pass-1");
      expect(await applyPasswordResetFile(c.db, d, () => {})).toBe(true);
      expect(existsSync(wizard)).toBe(false);
      expect(await verify("wizard-pass-1")).toBe(true);
      // 数据目录里不留和密码有关的文件
      expect(readdirSync(d).filter((f) => f.includes("password"))).toEqual([]);

      // 后台改成别的密码
      const login = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: "wizard-pass-1" }) });
      const session = login.headers.get("set-cookie")!.split(";")[0]!;
      const changed = await app.request(`${BASE}/admin/api/password`, {
        method: "POST",
        body: JSON.stringify({ current: "wizard-pass-1", next: "changed-password-1" }),
        headers: { cookie: session, "x-tingvia-admin": "1" },
      });
      expect(changed.status).toBe(200);

      // 改授权目录时回调还带着向导的旧值：不重设
      writeFileSync(wizard, "wizard-pass-1");
      expect(await applyPasswordResetFile(c.db, d, () => {})).toBe(false);
      expect(existsSync(wizard)).toBe(false);
      expect(await verify("changed-password-1")).toBe(true);

      // 填了新的值：重设
      writeFileSync(wizard, "wizard-pass-2");
      expect(await applyPasswordResetFile(c.db, d, () => {})).toBe(true);
      expect(await verify("wizard-pass-2")).toBe(true);
      c.libraries.stop();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("飞牛老版本已交过的值（.known）：只记下、不重设；之后回调带着它也不重设", async () => {
    const d = mkdtempSync(join(tmpdir(), "tingvia-wizard-known-"));
    try {
      const c = await createContext(loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: "current-password-1" }), () => {});
      const verify = async (p: string) => Bun.password.verify(p, getSetting(c.db, "adminPasswordHash")!);
      writeFileSync(join(d, WIZARD_PASSWORD_KNOWN_FILE), "old-wizard-1");
      expect(await applyPasswordResetFile(c.db, d, () => {})).toBe(false);
      expect(existsSync(join(d, WIZARD_PASSWORD_KNOWN_FILE))).toBe(false);
      expect(await verify("current-password-1")).toBe(true);
      writeFileSync(join(d, WIZARD_PASSWORD_FILE), "old-wizard-1");
      expect(await applyPasswordResetFile(c.db, d, () => {})).toBe(false);
      expect(await verify("current-password-1")).toBe(true);
      c.libraries.stop();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("读不了的重设文件改了权限后（只动 ctime）能重新读", async () => {
    if (process.getuid?.() === 0) return;
    const d = mkdtempSync(join(tmpdir(), "tingvia-reset-chmod-"));
    try {
      const c = await createContext(loadConfig({ TINGVIA_DATA_DIR: d, TINGVIA_ADMIN_PASSWORD: "old-password-1" }), () => {});
      const file = join(d, PASSWORD_RESET_FILE);
      writeFileSync(file, "chmod-password-1", { mode: 0o000 });
      expect(await applyPasswordResetFile(c.db, d, () => {})).toBe(false);
      await Bun.sleep(20);
      chmodSync(file, 0o600);
      expect(await applyPasswordResetFile(c.db, d, () => {})).toBe(true);
      expect(await Bun.password.verify("chmod-password-1", getSetting(c.db, "adminPasswordHash")!)).toBe(true);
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
