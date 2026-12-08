import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createContext, PROTOCOL_VERSION, type AppContext } from "../src/context";
import { createApp } from "../src/app";

// 协议一致性：客户端接口的真实响应按 spec/openapi.yaml 的 schema 校验。
// 响应里出现文档没写的字段也算失败，免得实现加了字段、文档没跟上，第三方客户端 / 服务端照着文档做不对。

const spec: any = Bun.YAML.parse(await Bun.file(join(import.meta.dir, "../../spec/openapi.yaml")).text());
const BASE = "http://tingvia.test";
const PASSWORD = "test-password-123";

let dir: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let cookie = "";
let token = "";
let deviceId = "";
let workId = "";
let deletedWorkId = "";

// ───────────── 只覆盖 spec 用到的 JSON Schema 子集 ─────────────

function resolveRef(s: any): any {
  if (!s?.$ref) return s;
  return resolveRef(s.$ref.replace(/^#\//, "").split("/").reduce((o: any, k: string) => o[k], spec));
}

/** allOf 合并成一个对象 schema */
function flatten(s: any): any {
  s = resolveRef(s);
  if (!s.allOf) return s;
  const parts = s.allOf.map(flatten);
  return {
    type: "object",
    required: parts.flatMap((p: any) => p.required ?? []),
    properties: Object.assign({}, ...parts.map((p: any) => p.properties ?? {})),
  };
}

const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);

function validate(schema: any, value: unknown, path = "$"): string[] {
  const s = flatten(schema);
  if (s.oneOf) {
    const results = s.oneOf.map((o: any) => validate(o, value, path));
    const ok = results.filter((r: string[]) => r.length === 0).length;
    return ok === 1 ? [] : [`${path}: 匹配了 ${ok} 个 oneOf 分支（${results.map((r: string[]) => r[0]).join(" | ")}）`];
  }
  if ("const" in s) return value === s.const ? [] : [`${path}: 应为 ${JSON.stringify(s.const)}`];
  const types: string[] = s.type ? [s.type].flat() : [];
  const t = typeOf(value);
  if (types.length && !types.includes(t) && !(t === "integer" && types.includes("number"))) return [`${path}: 类型 ${t}，应为 ${types.join("/")}`];
  if (value === null) return [];
  if (s.enum && !s.enum.includes(value)) return [`${path}: ${JSON.stringify(value)} 不在 enum 里`];
  if (s.format === "date-time" && (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(value))) {
    return [`${path}: 不是 UTC ISO 8601 时间`];
  }
  if (t === "array" && s.items) return (value as unknown[]).flatMap((v, i) => validate(s.items, v, `${path}[${i}]`));
  if (t === "object" && s.properties) {
    const obj = value as Record<string, unknown>;
    const errs = (s.required ?? []).filter((k: string) => !(k in obj)).map((k: string) => `${path}.${k}: 缺少必填字段`);
    for (const [k, v] of Object.entries(obj)) {
      if (!(k in s.properties)) errs.push(`${path}.${k}: 文档里没有这个字段`);
      else errs.push(...validate(s.properties[k], v, `${path}.${k}`));
    }
    return errs;
  }
  return [];
}

const op = (path: string, method = "get") => spec.paths[path]?.[method];

/** 按 spec 里这个接口这个状态码的 JSON schema 校验 */
async function conforms(res: Response, path: string, method = "get") {
  const o = op(path, method);
  expect(o).toBeDefined();
  const r = resolveRef(o.responses[String(res.status)]);
  expect(r, `${method.toUpperCase()} ${path} 没有写 ${res.status} 响应`).toBeDefined();
  const schema = r.content?.["application/json"]?.schema;
  if (!schema) return null;
  const body = await res.json();
  expect(validate(schema, body)).toEqual([]);
  return body as any;
}

// ───────────── 准备数据 ─────────────

function admin(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-tingvia-admin", "1");
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  return app.request(`${BASE}/admin/api${path}`, { ...init, headers });
}

function client(path: string, init: RequestInit & { auth?: boolean } = {}) {
  const headers = new Headers(init.headers);
  if (init.auth !== false && token) headers.set("authorization", `Bearer ${token}`);
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  return app.request(`${BASE}/api/v1${path}`, { ...init, headers });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "tingvia-proto-"));
  ctx = await createContext(
    loadConfig({ TINGVIA_DATA_DIR: dir, TINGVIA_ADMIN_PASSWORD: PASSWORD, TINGVIA_PUBLIC_URL: "https://audio.example.com", TINGVIA_LAN_URL: "http://192.168.1.10:8080" }),
    () => {},
  );
  app = createApp(ctx);
  const login = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  cookie = login.headers.get("set-cookie")!.split(";")[0]!;

  const work: any = await (await admin("/works", { method: "POST", body: JSON.stringify({ title: "三体", author: "刘慈欣", kind: "audiobook", seriesName: "地球往事", seriesIndex: 1, tags: ["科幻"] }) })).json();
  workId = work.id;
  const ep: any = await (await admin(`/works/${workId}/episodes`, { method: "POST", body: JSON.stringify({ title: "第一章" }) })).json();
  const episodeId = ep.episodes[0].id;
  await admin(`/episodes/${episodeId}/assets?fileName=ep1.m4a`, { method: "PUT", body: new Uint8Array(2048) });
  await admin(`/episodes/${episodeId}/assets?fileName=${encodeURIComponent("讲义.pdf")}`, { method: "PUT", body: new TextEncoder().encode("%PDF-1.4") });
  await admin(`/works/${workId}/cover`, { method: "PUT", headers: { "content-type": "image/png" }, body: new Uint8Array(16) });

  const gone: any = await (await admin("/works", { method: "POST", body: JSON.stringify({ title: "要删的" }) })).json();
  deletedWorkId = gone.id;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// ───────────── 校验 ─────────────

describe("协议一致性（spec/openapi.yaml）", () => {
  test("校验器本身能发现问题", () => {
    const summary = { $ref: "#/components/schemas/WorkSummary" };
    const ok = { id: "w", title: "t", kind: "audiobook", tags: [], episodeCount: 1, updatedAt: "2026-10-20T00:00:00.000Z", deleted: false };
    expect(validate(summary, ok)).toEqual([]);
    expect(validate(summary, { ...ok, extra: 1 })).toEqual(["$.extra: 文档里没有这个字段"]);
    expect(validate(summary, { ...ok, kind: "podcast" })).toEqual(['$.kind: "podcast" 不在 enum 里']);
    expect(validate(summary, { ...ok, updatedAt: "昨天" })).toEqual(["$.updatedAt: 不是 UTC ISO 8601 时间"]);
    const { title: _, ...noTitle } = ok;
    expect(validate(summary, noTitle)).toEqual(["$.title: 缺少必填字段"]);
    expect(validate({ $ref: "#/components/schemas/WorkDetail" }, ok)).toEqual(["$.episodes: 缺少必填字段"]);
  });

  test("文档版本和实现一致", () => {
    expect(spec.info.version).toBe(PROTOCOL_VERSION);
  });

  test("/server/info", async () => {
    const info = await conforms(await client("/server/info", { auth: false }), "/server/info");
    expect(info.protocolVersion).toBe(PROTOCOL_VERSION);
  });

  test("/auth/join：成功、错误码、缺参数", async () => {
    const inv: any = await (await admin("/invites", { method: "POST", body: JSON.stringify({ maxUses: 2 }) })).json();
    const joined = await conforms(await client("/auth/join", { method: "POST", auth: false, body: JSON.stringify({ code: inv.code, deviceName: "iPhone" }) }), "/auth/join", "post");
    token = joined.token;
    deviceId = joined.deviceId;
    await conforms(await client("/auth/join", { method: "POST", auth: false, body: JSON.stringify({ code: "NOPE-NOPE-NOPE" }) }), "/auth/join", "post");
  });

  test("/server/info 带令牌和 probe", async () => {
    const info = await conforms(await client("/server/info", { headers: { "x-tingvia-probe": `${deviceId}.abcdefgh1234` } }), "/server/info");
    expect(info.probe).toBeString();
    expect(info.addresses.length).toBe(2);
  });

  test("/auth/me、/auth/pair", async () => {
    await conforms(await client("/auth/me"), "/auth/me");
    await conforms(await client("/auth/me", { headers: { authorization: "Bearer nope" }, auth: false }), "/auth/me");
    await conforms(await client("/auth/pair", { method: "POST" }), "/auth/pair", "post");
  });

  test("/auth/web-login：发起、查看、确认、轮询", async () => {
    const same = { "sec-fetch-site": "same-origin" };
    const req = await conforms(await client("/auth/web-login", { method: "POST", headers: same, auth: false }), "/auth/web-login", "post");
    const poll = () => client("/auth/web-login/poll", { method: "POST", headers: same, auth: false, body: JSON.stringify({ id: req.id, secret: req.secret }) });
    expect((await conforms(await poll(), "/auth/web-login/poll", "post")).status).toBe("pending");
    await conforms(await client(`/auth/web-login/${req.id}`), "/auth/web-login/{id}");
    const ok = await client(`/auth/web-login/${req.id}`, { method: "POST", body: JSON.stringify({ approve: true }) });
    await conforms(ok, "/auth/web-login/{id}", "post");
    expect((await conforms(await poll(), "/auth/web-login/poll", "post")).status).toBe("approved");
    await conforms(await client(`/auth/web-login/${req.id}`), "/auth/web-login/{id}");
    await conforms(await client("/auth/web-login", { method: "POST", headers: { "sec-fetch-site": "cross-site" }, auth: false }), "/auth/web-login", "post");
  });

  test("/works 全量、增量（含墓碑）、详情、搜索", async () => {
    const all = await conforms(await client("/works"), "/works");
    expect(all.items.length).toBe(2);
    await admin(`/works/${deletedWorkId}`, { method: "DELETE" });
    const delta = await conforms(await client(`/works?since=${encodeURIComponent(all.serverTime)}`), "/works");
    expect(delta.items.some((w: any) => w.id === deletedWorkId && w.deleted === true)).toBe(true);

    const detail = await conforms(await client(`/works/${workId}`), "/works/{id}");
    expect(detail.episodes[0].assets.length).toBe(2);
    await conforms(await client("/works/nope"), "/works/{id}");

    const found = await conforms(await client(`/search?q=${encodeURIComponent("刘慈")}&limit=1`), "/search");
    expect(found.items.length).toBe(1);
  });

  test("/home：推荐和公告", async () => {
    await admin("/featured", { method: "POST", body: JSON.stringify({ workId, blurb: "从第一集听起" }) });
    await admin("/notices", { method: "POST", body: JSON.stringify({ title: "上新了", body: "第二季", workId, endsAt: "2099-01-01T00:00:00Z" }) });
    const info: any = await (await client("/server/info", { auth: false })).json();
    expect(info.capabilities).toContain("home");
    const home = await conforms(await client("/home"), "/home");
    expect(home.featured.length).toBe(1);
    expect(home.notices.length).toBe(1);
  });

  test("封面、资源流、下载按文档的状态码返回", async () => {
    const detail: any = await (await client(`/works/${workId}`)).json();
    const asset = detail.episodes[0].assets.find((a: any) => a.mediaType === "audio");
    await conforms(await client(`/works/${workId}/cover`), "/works/{id}/cover");
    const partial = await client(`/assets/${asset.id}/stream`, { headers: { range: "bytes=0-9" } });
    expect(partial.status).toBe(206);
    await conforms(partial, "/assets/{id}/stream");
    await conforms(await client(`/assets/${asset.id}/stream`, { headers: { range: "bytes=99999-" } }), "/assets/{id}/stream");
    await conforms(await client(`/assets/${asset.id}/download`), "/assets/{id}/download");
  });

  test("服务端返回的错误码都在文档的列表里", async () => {
    const codes = new Set<string>(resolveRef({ $ref: "#/components/schemas/Error" }).properties.error.properties.code.examples);
    for (const res of [await client("/works", { auth: false }), await client("/works", { headers: { authorization: "Bearer x" }, auth: false }), await client("/works/nope")]) {
      const body: any = await res.json();
      expect(codes.has(body.error.code)).toBe(true);
    }
  });

  test("文档里的每个接口都实现了", async () => {
    for (const [path, ops] of Object.entries<any>(spec.paths)) {
      for (const method of Object.keys(ops)) {
        const url = path.replace("{id}", workId);
        const res = await client(url, { method: method.toUpperCase(), ...(method === "post" && { body: "{}" }) });
        const body: any = res.headers.get("content-type")?.includes("json") ? await res.clone().json() : null;
        // 路由不存在时 notFound 返回 "Not Found"；资源 id 不对时是业务上的 404，说明路由在
        expect([method, path, body?.error?.message === "Not Found"]).toEqual([method, path, false]);
      }
    }
  });
});
