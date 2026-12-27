import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { createApp } from "../src/app";
import { langFromHeader, Msg, msg, renderStored, t } from "../src/i18n";
import { isOffline } from "../src/tts";

// 接口报错的 message 按 Accept-Language 返回中文或英文

const BASE = "http://tingvia.test";
const PASSWORD = "test-password-123";
let dir: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let cookie: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "tingvia-i18n-"));
  ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: dir, TINGVIA_ADMIN_PASSWORD: PASSWORD }), () => {});
  app = createApp(ctx);
  const res = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const errorOf = async (res: Response | Promise<Response>) => ((await (await res).json()) as any).error as { code: string; message: string };

describe("Accept-Language", () => {
  test("zh 开头用中文，其他或没带用英文", () => {
    expect(langFromHeader(undefined)).toBe("en");
    expect(langFromHeader("")).toBe("en");
    expect(langFromHeader("zh-CN")).toBe("zh");
    expect(langFromHeader("zh-Hans-CN")).toBe("zh");
    expect(langFromHeader("ZH")).toBe("zh");
    expect(langFromHeader("en-US")).toBe("en");
    expect(langFromHeader("ja-JP")).toBe("en");
    expect(langFromHeader("*")).toBe("en");
    // 只是以 zh 开头的别的语言标签不算
    expect(langFromHeader("zhx")).toBe("en");
  });

  test("按 q 值取第一个；q 相同保持原顺序；q=0 不要", () => {
    expect(langFromHeader("zh-CN,zh;q=0.9,en;q=0.8")).toBe("zh");
    expect(langFromHeader("en-US,en;q=0.9,zh-CN;q=0.8")).toBe("en");
    expect(langFromHeader("en;q=0.5, zh-TW;q=0.9")).toBe("zh");
    expect(langFromHeader("zh;q=0.3, fr")).toBe("en");
    expect(langFromHeader("en;q=0.8, zh;q=0.8")).toBe("en");
    expect(langFromHeader("zh;q=0, en;q=0.1")).toBe("en");
    expect(langFromHeader("zh;q=0")).toBe("en");
  });

  test("接口报错：code 不变，message 跟着请求语言", async () => {
    const get = (headers: Record<string, string> = {}) => app.request(`${BASE}/api/v1/nope`, { headers });
    expect(await errorOf(get())).toEqual({ code: "not_found", message: "Not found" });
    expect(await errorOf(get({ "accept-language": "en-US" }))).toEqual({ code: "not_found", message: "Not found" });
    expect(await errorOf(get({ "accept-language": "zh-CN,zh;q=0.9" }))).toEqual({ code: "not_found", message: "接口不存在" });
    expect(await errorOf(get({ "accept-language": "fr;q=0.4, zh-CN;q=0.7" }))).toEqual({ code: "not_found", message: "接口不存在" });

    const join = (lang?: string) =>
      app.request(`${BASE}/api/v1/auth/join`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(lang && { "accept-language": lang }) },
        body: JSON.stringify({ code: "AAAA-BBBB-CCCC" }),
      });
    expect(await errorOf(join())).toEqual({ code: "invalid_code", message: "The invite code is invalid, expired, or used up" });
    expect(await errorOf(join("zh-Hans"))).toEqual({ code: "invalid_code", message: "邀请码无效、已过期或已用完" });
  });

  test("带插值的报错", async () => {
    const patch = (lang?: string) =>
      app.request(`${BASE}/admin/api/settings`, {
        method: "PATCH",
        headers: { cookie, "x-tingvia-admin": "1", "content-type": "application/json", ...(lang && { "accept-language": lang }) },
        body: JSON.stringify({ lanUrls: ["192.168.1.10"] }),
      });
    expect(await errorOf(patch())).toEqual({ code: "invalid_request", message: "Invalid local network address: 192.168.1.10 (e.g. http://192.168.1.10:8080)" });
    expect(await errorOf(patch("zh-CN"))).toEqual({ code: "invalid_request", message: "局域网地址格式不对：192.168.1.10（如 http://192.168.1.10:8080）" });

    const password = (lang?: string) =>
      app.request(`${BASE}/admin/api/password`, {
        method: "POST",
        headers: { cookie, "x-tingvia-admin": "1", "content-type": "application/json", ...(lang && { "accept-language": lang }) },
        body: JSON.stringify({ current: PASSWORD, next: "x".repeat(300) }),
      });
    expect((await errorOf(password())).message).toBe("New password can be at most 256 characters");
    expect((await errorOf(password("zh"))).message).toBe("新密码最多 256 位");
  });

  test("新建数据的默认值按创建请求的语言", async () => {
    const invite = (await (
      await app.request(`${BASE}/admin/api/invites`, { method: "POST", headers: { cookie, "x-tingvia-admin": "1", "content-type": "application/json" }, body: JSON.stringify({}) })
    ).json()) as any;
    const res = await app.request(`${BASE}/api/v1/auth/join`, {
      method: "POST",
      headers: { "content-type": "application/json", "accept-language": "zh-CN" },
      body: JSON.stringify({ code: invite.code }),
    });
    const { token } = (await res.json()) as any;
    const me = (await (await app.request(`${BASE}/api/v1/auth/me`, { headers: { authorization: `Bearer ${token}` } })).json()) as any;
    expect(me.device.name).toBe("未命名设备");
  });
});

describe("词条", () => {
  test("t() 和 Msg：插值、数组按语言连接", () => {
    expect(t("en", "和媒体库 {path} 互相包含", { path: "/srv/a" })).toBe("Overlaps with library /srv/a");
    expect(t("zh", "和媒体库 {path} 互相包含", { path: "/srv/a" })).toBe("和媒体库 /srv/a 互相包含");
    const m = msg("无法读取 {paths}（检查权限），这次不做改动", { paths: ["a", "b"] });
    expect(m.render("zh")).toBe("无法读取 a、b（检查权限），这次不做改动");
    expect(m.render("en")).toBe("Can't read a, b (check permissions). Nothing was changed this time.");
  });

  test("存进数据库的词条读回来按语言生成；老版本的纯文字原样返回", () => {
    const stored = msg("有 {missing} 个文件不见了（共 {total} 个），确认后才会删除", { missing: 60, total: 100 }).encode();
    expect(renderStored("zh", stored)).toBe("有 60 个文件不见了（共 100 个），确认后才会删除");
    expect(renderStored("en", stored)).toBe("60 of 100 files are missing. They'll be removed only after you confirm.");
    expect(renderStored("en", "目录是空的")).toBe("目录是空的");
    expect(renderStored("en", null)).toBeNull();
    // 词条后来改了键：用存下来的参数填中文原文
    expect(renderStored("en", JSON.stringify({ key: "旧的 {n} 条", params: { n: 3 } }))).toBe("旧的 3 条");
    expect(Msg.decode(stored)).toBeInstanceOf(Msg);
    // 「合成来源」改叫「语音服务」之前存下的：照样双语，照样认得出是连不上
    const old = JSON.stringify({ key: "连不上合成来源：{error}", params: { error: "x" } });
    expect([renderStored("zh", old), renderStored("en", old)]).toEqual(["连不上语音服务：x", "Can't reach the speech service: x"]);
    expect(isOffline({ status: "error", error: old })).toBe(true);
  });
});
