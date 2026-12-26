import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { createApp } from "../src/app";
import { setSetting } from "../src/db";

export const BASE = "http://192.168.1.10:8080";
const PASSWORD = "test-password-123";
export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);

export type Harness = Awaited<ReturnType<typeof harness>>;

/** 一个带媒体库的服务：文件写进 media 再 scan() */
export async function harness(env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "tingvia-mcp-"));
  const media = join(root, "media");
  mkdirSync(media);
  const ctx: AppContext = await createContext(loadConfig({ TINGVIA_DATA_DIR: join(root, "data"), TINGVIA_ADMIN_PASSWORD: PASSWORD, TINGVIA_LIBRARIES: media, ...env }), () => {});
  setSetting(ctx.db, "accessMode", "public");
  const app = createApp(ctx);
  const login = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

  const admin = (path: string, init: RequestInit = {}) => app.request(`${BASE}/admin/api${path}`, { ...init, headers: { cookie, "x-tingvia-admin": "1", ...(init.headers as Record<string, string>) } });
  const adminJson = async (path: string, init?: RequestInit): Promise<any> => (await admin(path, init)).json();
  const post = (path: string, body: unknown = {}) => adminJson(path, { method: "POST", body: JSON.stringify(body) });
  const client = async (path: string): Promise<any> => (await app.request(`${BASE}/api/v1${path}`)).json();
  const file = (rel: string, data: Uint8Array | string = `内容 ${rel}`) => {
    mkdirSync(join(media, rel, ".."), { recursive: true });
    writeFileSync(join(media, rel), data);
  };
  const scan = async () => (await post(`/libraries/${ctx.libraries.list()[0]!.id}/scan?wait=1`)).result;
  const connect = async (permissions: string[] = ["organize", "convert"], name = "测试机"): Promise<{ token: string; id: string }> => {
    const r = await post("/agents", { client: "claude-code", name, permissions });
    return { token: r.token, id: r.agent.id };
  };
  const byTitle = async (title: string): Promise<any> => (await adminJson("/works")).items.find((w: any) => w.title === title);
  return { root, media, ctx, app, cookie, admin, adminJson, post, client, file, scan, connect, byTitle };
}

export const VERSION = "2026-07-28";

/** 2026-07-28 的请求：版本和方法在头里再写一遍 */
export function rpc(h: Pick<Harness, "app">, token: string | null, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return h.app.request(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": VERSION,
      "mcp-method": method,
      ...(typeof params.name === "string" && { "mcp-name": params.name }),
      ...(token && { authorization: `Bearer ${token}` }),
      host: "192.168.1.10:8080",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": VERSION, "io.modelcontextprotocol/clientCapabilities": {} } } }),
  });
}

/** 调工具，返回解析好的结果；工具报错时抛出它给模型看的文字 */
export async function call(h: Pick<Harness, "app">, token: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = (await (await rpc(h, token, "tools/call", { name, arguments: args })).json()) as any;
  if (res.error) throw new Error(res.error.message);
  const text = res.result.content[0].text;
  if (res.result.isError) throw new Error(text);
  return JSON.parse(text);
}
