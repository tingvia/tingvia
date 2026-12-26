import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { setSetting } from "../src/db";
import { agentTokens, devices } from "../src/db/schema";
import { sha256 } from "../src/lib/crypto";
import { redact } from "../src/agents/redact";
import { TICKET_TTL_MS, CoverTickets } from "../src/agents/covers";
import { TOOLS } from "../src/mcp/tools";
import { BASE, call, harness, JPEG, PNG, rpc, type Harness } from "./mcp-fixtures";

// Agent 接口的协议和安全：新旧两代客户端、谁能连、连上能做什么、什么不能泄露

let h: Harness;
beforeEach(async () => {
  h = await harness();
  h.file("三国演义【完结】/01.mp3");
  h.file("三国演义【完结】/02.mp3");
  await h.scan();
});
afterEach(async () => {
  await h.ctx.tts.stop();
  rmSync(h.root, { recursive: true, force: true });
});

const status = async (r: Response | Promise<Response>) => (await r).status;

describe("协议", () => {
  test("2026-07-28：不握手直接用；server/discover、tools/list 带规范要求的字段", async () => {
    const { token } = await h.connect();
    const d = (await (await rpc(h, token, "server/discover")).json()) as any;
    expect(d.result).toMatchObject({ resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, cacheScope: "private" });
    const res = await rpc(h, token, "tools/list");
    expect(res.headers.get("mcp-session-id")).toBeNull();
    const l = (await res.json()) as any;
    expect(l.result.tools.map((t: any) => t.name)).toEqual(TOOLS.map((t) => t.name));
    for (const t of l.result.tools) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.annotations.destructiveHint).toBe(false);
    }
  });

  test("更早的客户端：initialize 握手，没有会话 id，之后照样列工具、调工具", async () => {
    const { token } = await h.connect();
    const legacy = async (method: string, params: object, version?: string) => {
      const res = await h.app.request(`${BASE}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, ...(version && { "mcp-protocol-version": version }) },
        body: JSON.stringify({ jsonrpc: "2.0", ...(method.startsWith("notifications/") ? {} : { id: 1 }), method, params }),
      });
      expect(res.headers.get("mcp-session-id")).toBeNull();
      const text = await res.text();
      const data = /^data: (.+)$/m.exec(text)?.[1] ?? text;
      return { status: res.status, body: data ? JSON.parse(data) : null };
    };
    for (const v of ["2025-03-26", "2025-06-18", "2025-11-25"]) {
      const init = await legacy("initialize", { protocolVersion: v, capabilities: {}, clientInfo: { name: "old", version: "1" } });
      expect(init.body.result).toMatchObject({ protocolVersion: v, serverInfo: { name: "tingvia" } });
      expect((await legacy("notifications/initialized", {}, v)).status).toBe(202);
      expect((await legacy("tools/list", {}, v)).body.result.tools).toHaveLength(TOOLS.length);
      const r = (await legacy("tools/call", { name: "library_overview", arguments: {} }, v)).body.result;
      expect(JSON.parse(r.content[0].text).works).toBe(1);
    }
    // 没有会话：GET（独立的 SSE 流）、DELETE 都是 405
    for (const method of ["GET", "DELETE"]) {
      expect(await status(h.app.request(`${BASE}/mcp`, { method, headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" } }))).toBe(405);
    }
  });

  test("头和正文不一致、不认识的版本：400 加规范的错误码", async () => {
    const { token } = await h.connect();
    const bad = await rpc(h, token, "tools/call", { name: "library_overview", arguments: {} }, { "mcp-name": "undo_batch" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).error.code).toBe(-32020);
    const res = await h.app.request(`${BASE}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, "mcp-protocol-version": "2099-01-01", "mcp-method": "tools/list" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01", "io.modelcontextprotocol/clientCapabilities": {} } } }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe(-32022);
  });

  test("参数不对：工具报错，说清楚哪里不对", async () => {
    const { token } = await h.connect();
    await expect(call(h, token, "search_works", { limit: 999 })).rejects.toThrow(/limit/);
    await expect(call(h, token, "search_works", { nope: 1 })).rejects.toThrow(/nope/);
    await expect(call(h, token, "no_such_tool")).rejects.toThrow(/Available tools: library_overview/);
  });
});

describe("谁能连", () => {
  test("无令牌、错令牌、断开的令牌：401，不读请求体", async () => {
    const { token, id } = await h.connect();
    for (const t of [null, "tvk_wrong", "x".repeat(50)]) {
      const res = await rpc(h, t, "tools/list");
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toStartWith("Bearer");
    }
    expect(await status(rpc(h, token, "tools/list"))).toBe(200);
    expect(await status(h.admin(`/agents/${id}`, { method: "DELETE" }))).toBe(204);
    expect(await status(rpc(h, token, "tools/list"))).toBe(401);
    expect(await status(h.admin(`/agents/${id}`, { method: "DELETE" }))).toBe(404);
    expect((await h.adminJson("/agents")).items).toEqual([]);
  });

  test("后台 Cookie、设备令牌、网页 Cookie、?access_token= 都不能用于 /mcp", async () => {
    const { token } = await h.connect();
    h.ctx.db.insert(devices).values({ id: "d1", name: "手机", tokenHash: sha256("device-token"), createdAt: 1 }).run();
    expect(await status(rpc(h, null, "tools/list", {}, { cookie: h.cookie, "x-tingvia-admin": "1" }))).toBe(401);
    expect(await status(rpc(h, "device-token", "tools/list"))).toBe(401);
    expect(await status(rpc(h, null, "tools/list", {}, { cookie: "tingvia_web=device-token" }))).toBe(401);
    const res = await h.app.request(`${BASE}/mcp?access_token=${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
  });

  test("Agent 令牌不能用于后台和客户端接口", async () => {
    setSetting(h.ctx.db, "accessMode", "invite");
    const { token } = await h.connect();
    const auth = { authorization: `Bearer ${token}` };
    for (const path of ["/admin/api/works", "/admin/api/devices", "/admin/api/agents", "/api/v1/works", "/api/v1/home"]) {
      expect([path, await status(h.app.request(`${BASE}${path}`, { headers: auth }))]).toEqual([path, 401]);
    }
    expect(await status(h.app.request(`${BASE}/admin/api/agents`, { headers: { cookie: `tingvia_admin=${token}` } }))).toBe(401);
    expect(await status(h.app.request(`${BASE}/api/v1/works?access_token=${token}`))).toBe(401);
  });

  test("Origin：没有的放行；DNS 重绑定（Origin 和 Host 都是攻击者的域名）、别的网站、null 拒绝；没有跨域头", async () => {
    const { token } = await h.connect();
    const from = (origin: string, host = "192.168.1.10:8080") => status(rpc(h, token, "tools/list", {}, { origin, host }));
    expect(await from("http://192.168.1.10:8080")).toBe(200);
    expect(await from("http://nas.local:8080", "nas.local:8080")).toBe(200);
    expect(await from("http://evil.example:8080", "evil.example:8080")).toBe(403);
    expect(await from("https://evil.example")).toBe(403);
    expect(await from("http://192.168.1.99")).toBe(403);
    expect(await from("null")).toBe(403);
    expect(await from("http://unset.invalid", "unset.invalid")).toBe(403);
    setSetting(h.ctx.db, "publicUrl", "https://books.example");
    expect(await from("https://books.example", "books.example")).toBe(200);
    const pre = await h.app.request(`${BASE}/mcp`, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    expect(pre.status).toBe(403);
    expect(pre.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("/mcp 下别的路径不会落到网页收听的页面", async () => {
    expect(await status(h.app.request(`${BASE}/mcp/whatever`))).toBe(404);
  });

  test("库里只有令牌的哈希；新建接口要登录、要防 CSRF 的头；权限和助手类型会检查", async () => {
    const { token } = await h.connect(["organize"]);
    expect(token).toMatch(/^tvk_[\w-]{43}$/);
    const row = h.ctx.db.select().from(agentTokens).get()!;
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.tokenHash).toBe(sha256(token));
    expect(JSON.stringify(await h.adminJson("/agents"))).not.toContain(token);
    expect(await status(h.app.request(`${BASE}/admin/api/agents`, { method: "POST", body: "{}" }))).toBe(401);
    expect(await status(h.app.request(`${BASE}/admin/api/agents`, { method: "POST", body: "{}", headers: { cookie: h.cookie } }))).toBe(403);
    expect(await status(h.admin("/agents", { method: "POST", body: JSON.stringify({ client: "codex", permissions: ["delete"] }) }))).toBe(400);
    expect(await status(h.admin("/agents", { method: "POST", body: JSON.stringify({ client: "nope" }) }))).toBe(400);
  });
});

describe("权限", () => {
  test("只列有权限的工具；硬调没权限的，告诉它缺哪个", async () => {
    const view = await h.connect([]);
    const names = async (t: string) => ((await (await rpc(h, t, "tools/list")).json()) as any).result.tools.map((x: any) => x.name);
    expect(await names(view.token)).toEqual(["library_overview", "search_works", "get_work"]);
    for (const t of TOOLS.filter((x) => x.permission)) await expect(call(h, view.token, t.name)).rejects.toThrow(`"${t.permission}" permission`);
    const convert = await h.connect(["convert"]);
    expect(await names(convert.token)).toEqual(["library_overview", "search_works", "get_work", "list_voices", "start_conversion", "claim_conversion", "release_conversion", "conversion_status", "start_follow_along", "follow_along_status"]);
    await expect(call(h, convert.token, "start_batch", { title: "x" })).rejects.toThrow('"organize" permission');
  });

  test("一个 Agent 用不了、看不到、撤销不了另一个的批次", async () => {
    const [a, b] = [await h.connect(), await h.connect()];
    const { batch_id } = await call(h, a.token, "start_batch", { title: "甲的" });
    const w = await h.byTitle("三国演义【完结】");
    await expect(call(h, b.token, "update_works", { batch_id, updates: [{ work_id: w.id, title: "x" }] })).rejects.toThrow("start_batch");
    await call(h, a.token, "update_works", { batch_id, updates: [{ work_id: w.id, title: "三国演义" }] });
    await expect(call(h, b.token, "undo_batch", { batch_id })).rejects.toThrow("not found");
    expect((await call(h, b.token, "list_batches")).batches).toEqual([]);
    expect((await call(h, a.token, "list_batches")).batches).toHaveLength(1);
  });
});

describe("封面上传地址", () => {
  const upload = (url: string, body: Uint8Array, method = "PUT") => h.app.request(url, { method, body: body as never });
  const ticket = async (token: string) => {
    const { batch_id } = await call(h, token, "start_batch", { title: "封面" });
    return (await call(h, token, "set_cover", { batch_id, work_id: (await h.byTitle("三国演义【完结】")).id })).upload_url as string;
  };

  test("和 Agent 连进来的地址同一个主机；只能成功用一次", async () => {
    const { token } = await h.connect();
    const url = await ticket(token);
    expect(url).toStartWith(`${BASE}/mcp/covers/`);
    expect(await status(upload(url, JPEG))).toBe(200);
    expect(await status(upload(url, JPEG))).toBe(404);
    const w = await h.byTitle("三国演义【完结】");
    const cover = await h.app.request(`${BASE}${w.coverUrl}`);
    expect(cover.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await cover.arrayBuffer())).toEqual(JPEG);
  });

  test("同时传两次只有一次算数", async () => {
    const { token } = await h.connect();
    const url = await ticket(token);
    const codes = await Promise.all([status(upload(url, JPEG)), status(upload(url, PNG))]);
    expect(codes.sort()).toEqual([200, 404]);
  });

  test("只收 JPEG / PNG / WebP（看内容不看头）、限 10 MB；传错了可以用同一个地址重传", async () => {
    const { token } = await h.connect();
    const url = await ticket(token);
    const svg = new TextEncoder().encode("<svg onload=alert(1)>");
    expect(await status(h.app.request(url, { method: "PUT", body: svg, headers: { "content-type": "image/png" } }))).toBe(415);
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(JPEG);
    expect(await status(upload(url, big))).toBe(413);
    // 不说长度、分块传的也拦得住
    const chunks = new ReadableStream({
      start(c) {
        for (let i = 0; i < 11; i++) c.enqueue(big.subarray(0, 1024 * 1024));
        c.close();
      },
    });
    expect(await status(h.app.request(new Request(url, { method: "PUT", body: chunks, duplex: "half" } as RequestInit)))).toBe(413);
    expect(await status(upload(url, PNG))).toBe(200);
  });

  test("过期、断开、批次已撤销都不能传；别的网页不能传", async () => {
    const t = new CoverTickets();
    const { secret } = t.create({ agentId: "a", batchId: "b", workId: "w" }, 0);
    expect(t.take(secret, TICKET_TTL_MS + 1)).toBeNull();
    const { token, id } = await h.connect();
    const url = await ticket(token);
    expect(await status(h.app.request(url, { method: "PUT", body: JPEG, headers: { origin: "https://evil.example" } }))).toBe(403);
    await h.admin(`/agents/${id}`, { method: "DELETE" });
    expect(await status(upload(url, JPEG))).toBe(409);
    expect((await h.byTitle("三国演义【完结】")).coverUrl).toBeNull();
  });
});

describe("不泄露", () => {
  test("工具结果里没有绝对路径、密钥、设备；日志里没有令牌", async () => {
    h.ctx.tts.saveSources([
      { id: "paid", name: "按量收费", kind: "openai", baseUrl: "http://10.0.0.9/v1", apiKey: "sk-secret-key", model: null, voice: null, createdAt: 0 },
      { id: "mac", name: "书房的 Mac", kind: "worker", baseUrl: "http://127.0.0.1:1", apiKey: "worker-secret", model: null, voice: null, createdAt: 0 },
    ]);
    h.ctx.db.insert(devices).values({ id: "device-id", name: "爸爸的手机", tokenHash: "hash", createdAt: 1 }).run();
    const lines: string[] = [];
    const spies = (["log", "error", "warn", "debug", "info"] as const).map((m) => spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(Bun.inspect(a))));
    let out = "";
    try {
      const { token } = await h.connect();
      const w = await h.byTitle("三国演义【完结】");
      const { batch_id } = await call(h, token, "start_batch", { title: "x" });
      const args: Record<string, object> = { get_work: { work_id: w.id }, update_works: { batch_id, updates: [{ work_id: w.id, title: "三国" }] }, set_cover: { batch_id, work_id: w.id }, start_conversion: { work_id: w.id }, start_follow_along: { work_id: w.id }, follow_along_status: { work_id: w.id }, undo_batch: { batch_id } };
      for (const t of TOOLS) out += await (await rpc(h, token, "tools/call", { name: t.name, arguments: args[t.name] ?? {} })).text();
      await rpc(h, token, "tools/call", { name: "library_overview", arguments: {} }, { "mcp-name": "wrong" });
      await rpc(h, `${token}x`, "tools/list");
      await h.app.request(`${BASE}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{坏的" });
      expect(lines.join("\n")).not.toContain(token);
      expect(out).not.toContain(token);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(out).toContain("书房的 Mac");
    for (const secret of [h.root, h.media, "sk-secret-key", "worker-secret", "10.0.0.", "127.0.0.1", "按量收费", "爸爸的手机", "device-id"]) expect([secret, out.includes(secret)]).toEqual([secret, false]);
  });

  test("报错文字里的路径和内网地址换掉", () => {
    expect(redact(h.ctx, `ENOENT: open '${h.media}/某书/a b.epub'`)).not.toContain("某书");
    expect(redact(h.ctx, "ENOENT: no such file, open '/vol1/1000/books/x.epub'")).toBe("ENOENT: no such file, open '<path>'");
    expect(redact(h.ctx, "C:\\Users\\me\\x.epub broken")).toBe("<path> broken");
    expect(redact(h.ctx, "can't reach http://10.0.0.8:9000/v1 now")).toBe("can't reach <address> now");
    expect(redact(h.ctx, "chapter 3/12 failed and/or stopped")).toBe("chapter 3/12 failed and/or stopped");
  });

  test("内部错误只说服务器出错了", async () => {
    const { token } = await h.connect();
    const spy = spyOn(console, "error").mockImplementation(() => {});
    h.ctx.tts.sources = () => {
      throw new Error("/secret/path");
    };
    await expect(call(h, token, "list_voices")).rejects.toThrow("Something went wrong on the server");
    spy.mockRestore();
  });
});
