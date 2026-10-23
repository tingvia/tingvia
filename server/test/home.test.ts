import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { createApp } from "../src/app";

// 首页推荐和公告：后台增删改、排序，客户端 /home 只拿该显示的

const PASSWORD = "test-password-123";
const BASE = "http://tingvia.test";
let dir: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let cookie = "";
let token = "";
const workIds: string[] = [];

function admin(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-tingvia-admin", "1");
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  return app.request(`${BASE}/admin/api${path}`, { ...init, headers });
}
const post = (path: string, body: unknown) => admin(path, { method: "POST", body: JSON.stringify(body) });
const patch = (path: string, body: unknown) => admin(path, { method: "PATCH", body: JSON.stringify(body) });
const home = async (): Promise<any> =>
  (await app.request(`${BASE}/api/v1/home`, { headers: { authorization: `Bearer ${token}` } })).json();
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const DAY = 86_400_000;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "tingvia-home-"));
  ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: dir, TINGVIA_ADMIN_PASSWORD: PASSWORD }), () => {});
  app = createApp(ctx);
  const login = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  for (const title of ["三体", "红楼梦", "西游记"]) {
    const w: any = await (await post("/works", { title })).json();
    workIds.push(w.id);
  }
  const inv: any = await (await post("/invites", {})).json();
  const joined: any = await (await app.request(`${BASE}/api/v1/auth/join`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: inv.code }) })).json();
  token = joined.token;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("推荐", () => {
  const ids: string[] = [];

  test("添加：校验作品、推荐语长度、时间", async () => {
    expect((await post("/featured", { workId: "nope" })).status).toBe(400);
    expect((await post("/featured", { workId: workIds[0], blurb: "字".repeat(61) })).status).toBe(400);
    expect((await post("/featured", { workId: workIds[0], startsAt: iso(DAY), endsAt: iso(0) })).status).toBe(400);
    expect((await post("/featured", { workId: workIds[0], startsAt: "明天" })).status).toBe(400);

    for (const [i, body] of [
      { workId: workIds[0], blurb: "  从第一集听起  " },
      { workId: workIds[1], blurb: "", endsAt: iso(-DAY) }, // 已结束
      { workId: workIds[2], startsAt: iso(DAY) }, // 未开始
    ].entries()) {
      const res = await post("/featured", body);
      expect(res.status).toBe(201);
      const f: any = await res.json();
      expect(f.sortOrder).toBe(i);
      ids.push(f.id);
    }
    const { items }: any = await (await admin("/featured")).json();
    expect(items.map((f: any) => f.status)).toEqual(["live", "ended", "scheduled"]);
    expect(items[0].blurb).toBe("从第一集听起");
    expect(items[1].blurb).toBeNull();
    expect(items[0].work.title).toBe("三体");
  });

  test("/home 只给没结束的，包括还没开始的", async () => {
    const h = await home();
    expect(h.featured.map((f: any) => f.id)).toEqual([ids[0], ids[2]]);
    expect(h.featured[1].startsAt).toBeString();
  });

  test("排序：按给出的 id，没列出的排在后面", async () => {
    const res = await post("/featured/reorder", { ids: [ids[2], ids[0]] });
    const { items }: any = await res.json();
    expect(items.map((f: any) => f.id)).toEqual([ids[2], ids[0], ids[1]]);
    expect((await home()).featured.map((f: any) => f.id)).toEqual([ids[2], ids[0]]);
    expect((await post("/featured/reorder", { ids: "x" })).status).toBe(400);
  });

  test("修改：清空结束时间后重新出现", async () => {
    const res = await patch(`/featured/${ids[1]}`, { endsAt: null, blurb: "睡前一回" });
    const f: any = await res.json();
    expect(f.status).toBe("live");
    expect(f.blurb).toBe("睡前一回");
    expect((await home()).featured.length).toBe(3);
    expect((await patch("/featured/nope", {})).status).toBe(404);
  });

  test("作品删掉后 /home 不再返回，后台标「不可用」", async () => {
    await admin(`/works/${workIds[2]}`, { method: "DELETE" });
    expect((await home()).featured.map((f: any) => f.id)).toEqual([ids[0], ids[1]]);
    const { items }: any = await (await admin("/featured")).json();
    expect(items.find((f: any) => f.id === ids[2]).status).toBe("unavailable");
  });

  test("删除", async () => {
    expect((await admin(`/featured/${ids[2]}`, { method: "DELETE" })).status).toBe(204);
    expect(((await (await admin("/featured")).json()) as any).items.length).toBe(2);
  });
});

describe("公告", () => {
  let first = "";
  let second = "";

  test("发布：校验标题、正文、作品", async () => {
    expect((await post("/notices", { title: "  " })).status).toBe(400);
    expect((await post("/notices", { title: "字".repeat(41) })).status).toBe(400);
    expect((await post("/notices", { title: "x", body: "字".repeat(501) })).status).toBe(400);
    expect((await post("/notices", { title: "x", workId: "nope" })).status).toBe(400);

    const a: any = await (await post("/notices", { title: "维护通知", body: "周六晚上停机一小时", startsAt: iso(-2 * DAY) })).json();
    const b: any = await (await post("/notices", { title: "上新了", body: "第二季\n每周五更新", workId: workIds[0] })).json();
    first = a.id;
    second = b.id;
    expect(a.status).toBe("live");
    expect(b.work.title).toBe("三体");
  });

  test("/home 按发布时间从新到旧", async () => {
    const h = await home();
    expect(h.notices.map((n: any) => n.id)).toEqual([second, first]);
    expect(h.notices[0].body).toBe("第二季\n每周五更新");
    expect(h.notices[0].workId).toBe(workIds[0]);
  });

  test("撤下后不再下发，重新发布还是同一条", async () => {
    const w: any = await (await patch(`/notices/${first}`, { withdrawn: true })).json();
    expect(w.status).toBe("withdrawn");
    expect((await home()).notices.map((n: any) => n.id)).toEqual([second]);
    const r: any = await (await patch(`/notices/${first}`, { withdrawn: false, title: "维护通知（改期）" })).json();
    expect(r.status).toBe("live");
    expect(r.id).toBe(first);
    expect((await home()).notices.length).toBe(2);
  });

  test("结束了的不下发", async () => {
    await patch(`/notices/${first}`, { endsAt: iso(-DAY) });
    expect((await home()).notices.map((n: any) => n.id)).toEqual([second]);
  });

  test("链接的作品删掉后 workId 为 null，公告照常显示", async () => {
    await admin(`/works/${workIds[0]}`, { method: "DELETE" });
    const h = await home();
    expect(h.notices[0].workId).toBeNull();
    expect(h.featured.map((f: any) => f.workId)).toEqual([workIds[1]]);
  });

  test("删除", async () => {
    expect((await admin(`/notices/${second}`, { method: "DELETE" })).status).toBe(204);
    expect((await home()).notices.length).toBe(0);
  });
});

test("没有令牌的 invite 模式拿不到 /home", async () => {
  expect((await app.request(`${BASE}/api/v1/home`)).status).toBe(401);
});
