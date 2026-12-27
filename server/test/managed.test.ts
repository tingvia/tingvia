// Windows 小程序托管服务端（TINGVIA_MANAGED=1）：标准输入收命令，标准输出报状态
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVENT_PREFIX, failureOf, type ManagedCommand, type ManagedEvent } from "../src/lib/managed";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach((f) => f()));

function tmp() {
  const dir = mkdtempSync(join(tmpdir(), "tingvia-managed-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function freePort() {
  const s = createServer().listen(0);
  await new Promise((r) => s.once("listening", r));
  const { port } = s.address() as { port: number };
  await new Promise((r) => s.close(r));
  return port;
}

function launch(dataDir: string, port: number) {
  const proc = Bun.spawn(["bun", "src/index.ts"], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, TINGVIA_MANAGED: "1", TINGVIA_DATA_DIR: dataDir, PORT: String(port), TINGVIA_ADMIN_PASSWORD: undefined },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  cleanups.push(() => proc.kill("SIGKILL"));
  const events: ManagedEvent[] = [];
  let log = "";
  const read = (async () => {
    let rest = "";
    for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const l of lines) l.startsWith(EVENT_PREFIX) ? events.push(JSON.parse(l.slice(EVENT_PREFIX.length))) : (log += `${l}\n`);
    }
  })();
  const err = new Response(proc.stderr).text();
  return {
    proc,
    events,
    send: (c: ManagedCommand) => {
      proc.stdin.write(`${JSON.stringify(c)}\n`);
      proc.stdin.flush();
    },
    event: async <E extends ManagedEvent["event"]>(name: E) => {
      for (let i = 0; i < 200; i++) {
        const e = events.find((x) => x.event === name);
        if (e) return e as Extract<ManagedEvent, { event: E }>;
        await Bun.sleep(50);
      }
      throw new Error(`没等到 ${name}：${log}`);
    },
    output: async () => (await read, log + (await err)),
  };
}

const login = (port: number, password: string) =>
  fetch(`http://127.0.0.1:${port}/admin/api/login`, { method: "POST", headers: { "content-type": "application/json", "x-tingvia-admin": "1" }, body: JSON.stringify({ password }) }).then((r) => r.status);

describe("TINGVIA_MANAGED", () => {
  test("第一行给密码 → 就绪 → 重设密码 → stop 正常退出；密码不进日志；再启动数据还在", async () => {
    const [data, media, port] = [tmp(), tmp(), await freePort()];
    mkdirSync(join(media, "书"));
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "pending-libraries"), `${media}\n`);
    const s = launch(data, port);
    s.send({ cmd: "start", adminPassword: "第一个密码 one" });
    const ready = await s.event("ready");
    expect(ready.port).toBe(port);
    expect(Array.isArray(ready.addresses)).toBe(true);
    expect(await login(port, "第一个密码 one")).toBe(200);
    // 登录页据此说明密码在哪、怎么重设
    expect(await fetch(`http://127.0.0.1:${port}/admin/api/login-hint`).then((r) => r.json())).toEqual({ nas: null, managed: true });

    s.send({ cmd: "password", password: "second-password" });
    expect((await s.event("password")).ok).toBe(true);
    expect(await login(port, "second-password")).toBe(200);
    expect(await login(port, "第一个密码 one")).not.toBe(200);

    s.send({ cmd: "stop" });
    expect(await s.proc.exited).toBe(0);
    const out = await s.output();
    expect(out).toContain(`Added library ${media}`);
    expect(out).not.toContain("NAS");
    expect(out).not.toContain("第一个密码");
    expect(out).not.toContain("second-password");
    expect(out).not.toContain("admin password:");

    const again = launch(data, port);
    again.send({ cmd: "start" });
    await again.event("ready");
    expect(await login(port, "second-password")).toBe(200);
    // 小程序没了（标准输入断开）：自己退出
    again.proc.stdin.end();
    expect(await again.proc.exited).toBe(0);
  }, 30_000);

  test("有设备在放音频：报 busy", async () => {
    const [data, media, port] = [tmp(), tmp(), await freePort()];
    mkdirSync(join(media, "书"));
    writeFileSync(join(media, "书", "01.mp3"), new Uint8Array(200_000));
    writeFileSync(join(data, "pending-libraries"), `${media}\n`);
    const s = launch(data, port);
    s.send({ cmd: "start", adminPassword: "some-password" });
    await s.event("ready");
    const call = async (path: string, init: { body?: unknown; headers?: Record<string, string> } = {}) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: init.body ? "POST" : "GET", headers: { "content-type": "application/json", "x-tingvia-admin": "1", ...init.headers }, body: init.body ? JSON.stringify(init.body) : undefined });
      return { r, json: (await r.json()) as any };
    };
    const cookie = (await call("/admin/api/login", { body: { password: "some-password" } })).r.headers.get("set-cookie")!.split(";")[0]!;
    const { code } = (await call("/admin/api/invites", { body: { maxUses: 1 }, headers: { cookie } })).json;
    const { token } = (await call("/api/v1/auth/join", { body: { code, deviceName: "iPhone" } })).json;
    const headers = { authorization: `Bearer ${token}` };
    let work: any;
    for (let i = 0; i < 100 && !work; i++) {
      work = (await call("/api/v1/works", { headers })).json.items[0];
      if (!work) await Bun.sleep(50);
    }
    const asset = (await call(`/api/v1/works/${work.id}`, { headers })).json.episodes[0].assets[0];
    expect(s.events.some((e) => e.event === "busy")).toBe(false);
    await (await fetch(`http://127.0.0.1:${port}${asset.streamUrl}`, { headers })).arrayBuffer();
    expect((await s.event("busy")).busy).toBe(true);
  }, 30_000);

  test("端口被占用：报 failed / port，以非 0 退出，不等回车", async () => {
    const blocker = Bun.serve({ port: 0, fetch: () => new Response("x") });
    cleanups.push(() => void blocker.stop(true));
    const s = launch(tmp(), blocker.port!);
    s.send({ cmd: "start", adminPassword: "some-password" });
    expect((await s.event("failed")).reason).toBe("port");
    expect(await s.proc.exited).toBe(1);
  }, 20_000);

  test("还没发第一行就断开：不建数据库", async () => {
    const data = tmp();
    const s = launch(data, await freePort());
    s.proc.stdin.end();
    expect(await s.proc.exited).toBe(0);
    expect(await Bun.file(join(data, "tingvia.db")).exists()).toBe(false);
  }, 20_000);

  test("failureOf", () => {
    expect(failureOf(Object.assign(new Error("Failed to start server. Is port 80 in use?"), { code: "EADDRINUSE" })).reason).toBe("port");
    expect(failureOf(Object.assign(new Error("EACCES: permission denied, mkdir '/x'"), { code: "EACCES" })).reason).toBe("other");
  });
});
