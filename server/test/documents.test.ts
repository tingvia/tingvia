import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { applyDocuments, assignDocuments, documentPlacements } from "../src/library/documents";
import { Msg } from "../src/i18n";
import { makeEpub, SAMPLE_CHAPTERS } from "./tts-fixtures";

// 文档的归属：扫描和上传时按规则写，后台改了之后规则不再覆盖

const BASE = "http://tingvia.test";
const PASSWORD = "test-password-123";
let root: string;
let media: string;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let cookie = "";

const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const admin = (path: string, method = "GET", body?: unknown) =>
  app.request(`${BASE}/admin/api${path}`, {
    method,
    headers: { cookie, "x-tingvia-admin": "1", "accept-language": "zh", ...(body !== undefined && !(body instanceof Uint8Array) && { "content-type": "application/json" }) },
    body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
  });
const put = (rel: string, data: Uint8Array | string = "x") => {
  mkdirSync(join(media, rel, ".."), { recursive: true });
  writeFileSync(join(media, rel), data);
};
const scan = () => ctx.libraries.scan(ctx.libraries.list()[0]!.id);
const find = async (title: string) => {
  const w = (await json(admin("/works"))).items.find((x: any) => x.title === title);
  return json(admin(`/works/${w.id}`));
};
/** 每一集：标题、是不是容器、里面的文件（* = 电子书，^ = 属于整部） */
const shape = (d: any) => d.episodes.map((e: any) => [e.role, ...e.assets.map((a: any) => `${a.fileName}:${a.role}${a.isBook ? "*" : a.scope === "work" ? "^" : ""}`)]);
const id = (d: any, name: string) => d.episodes.flatMap((e: any) => e.assets).find((a: any) => a.fileName === name).id;
const change = (workId: string, changes: unknown) => admin(`/works/${workId}/documents`, "PUT", { changes });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "tingvia-docs-"));
  media = join(root, "media");
  mkdirSync(media);
  ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: join(root, "data"), TINGVIA_ADMIN_PASSWORD: PASSWORD, TINGVIA_LIBRARIES: media }), () => {});
  app = createApp(ctx);
  const res = await app.request(`${BASE}/admin/api/login`, { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
});
afterEach(async () => {
  await ctx.tts.stop();
  rmSync(root, { recursive: true, force: true });
});

describe("媒体库作品", () => {
  const course = () => {
    put("课程/01.mp3");
    put("课程/01.pdf");
    put("课程/02.mp3");
    put("课程/课程.epub", makeEpub(SAMPLE_CHAPTERS));
    put("课程/术语表.pdf");
  };

  test("扫描按规则写；再扫描没有变化", async () => {
    course();
    await scan();
    const d = await find("课程");
    expect(new Set(shape(d).map(String))).toEqual(new Set(["item,01.mp3:primary,01.pdf:attachment", "item,02.mp3:primary", "documents,课程.epub:primary*", "documents,术语表.pdf:primary^"]));
    expect(d).toMatchObject({ itemCount: 2, documentsPinned: false, ebook: { fileName: "课程.epub" }, sound: { kind: "own", files: 2 } });
    expect(d.attachments.work.map((a: any) => a.fileName)).toEqual(["术语表.pdf"]);
    expect(d.attachments.episode.map((a: any) => [a.fileName, a.episodeTitle])).toEqual([["01.pdf", d.episodes.find((e: any) => e.assets.length === 2).title]]);
    await scan();
    expect((await find("课程")).updatedAt).toBe(d.updatedAt);
  });

  test("手动改：挪到某一集、换电子书；之后扫描（包括新增文件）不覆盖；恢复自动", async () => {
    course();
    await scan();
    const d = await find("课程");
    const second = d.episodes.find((e: any) => e.assets[0].fileName === "02.mp3").id;
    const res = await change(d.id, [
      { assetId: id(d, "术语表.pdf"), place: "episode", episodeId: second },
      { assetId: id(d, "01.pdf"), place: "book" },
    ]);
    expect(res.status).toBe(200);
    const after = await json(res);
    const want = ["item,01.mp3:primary,01.pdf:attachment*", "item,02.mp3:primary,术语表.pdf:attachment", "documents,课程.epub:primary^"];
    expect(shape(after).map(String).sort()).toEqual([...want].sort());
    expect(after).toMatchObject({ documentsPinned: true, contents: null, ebook: { fileName: "01.pdf" } });

    await scan();
    const again = await find("课程");
    expect(shape(again)).toEqual(shape(after));
    expect(again.updatedAt).toBe(after.updatedAt);

    // 新来的文档按规则归，但不抢电子书
    put("课程/另一本.epub", makeEpub(SAMPLE_CHAPTERS));
    await scan();
    expect(shape(await find("课程")).map(String).sort()).toEqual([...want, "documents,另一本.epub:primary^"].sort());

    rmSync(join(media, "课程/另一本.epub"));
    const auto = await json(admin(`/works/${d.id}/documents`, "DELETE"));
    expect(auto.documentsPinned).toBe(false);
    expect(shape(auto).map(String).sort()).toEqual(shape(d).map(String).sort());
    expect(id(auto, "术语表.pdf")).toBe(id(d, "术语表.pdf"));
  });

  test("不合理的改动整批拒绝，什么都不变", async () => {
    course();
    await scan();
    const d = await find("课程");
    const container = d.episodes.find((e: any) => e.role === "documents").id;
    const pdf = id(d, "术语表.pdf");
    for (const [bad, status] of [
      [{ assetId: "nope", place: "work" }, 409],
      [{ assetId: id(d, "01.mp3"), place: "work" }, 409],
      [{ assetId: id(d, "01.pdf"), place: "episode", episodeId: container }, 409],
      [{ assetId: pdf, place: "episode", episodeId: "nope" }, 409],
      [{ assetId: pdf, place: "elsewhere" }, 400],
      [null, 400],
    ] as const) {
      expect((await change(d.id, [{ assetId: pdf, place: "book" }, bad])).status).toBe(status);
    }
    expect((await admin("/works/nope/documents", "PUT", { changes: [] })).status).toBe(404);
    expect(await find("课程")).toEqual(d);
  });

  test("assignDocuments 返回改之前的样子，applyDocuments 能原样撤销（MCP 用）", async () => {
    course();
    await scan();
    const d = await find("课程");
    const before = documentPlacements(ctx.db, d.id);
    const second = d.episodes.find((e: any) => e.assets[0].fileName === "02.mp3").id;
    const r = assignDocuments(ctx.db, d.id, [{ assetId: id(d, "术语表.pdf"), place: "episode", episodeId: second }]);
    if (r instanceof Msg) throw new Error(r.render("zh"));
    expect(r).toEqual({ before, overridden: false });
    expect(applyDocuments(ctx.db, d.id, r.before, { overridden: r.overridden })).toBe(true);
    const undone = await find("课程");
    expect(shape(undone)).toEqual(shape(d));
    expect(undone.overrides).toEqual([]);
    expect(applyDocuments(ctx.db, d.id, r.before)).toBe(false);
  });
});

describe("上传的作品", () => {
  const upload = (ep: string, name: string, data: Uint8Array = new Uint8Array(100)) => json(admin(`/episodes/${ep}/assets?fileName=${encodeURIComponent(name)}`, "PUT", data));

  test("上传、改书名、删除时跟着规则走；手动改过就不再动", async () => {
    const w = await json(admin("/works", "POST", { title: "课" }));
    const e1 = (await json(admin(`/works/${w.id}/episodes`, "POST", { title: "一" }))).episodes[0].id;
    const e2 = (await json(admin(`/works/${w.id}/episodes`, "POST", { title: "二" }))).episodes[1].id;
    expect(shape(await upload(e2, "甲.epub", makeEpub(SAMPLE_CHAPTERS)))).toEqual([["item"], ["documents", "甲.epub:primary*"]]);
    await upload(e1, "01.mp3");
    let d = await upload(e2, "乙.epub", makeEpub(SAMPLE_CHAPTERS));
    const books = () => d.episodes.flatMap((e: any) => e.assets).filter((a: any) => a.isBook).map((a: any) => a.fileName);
    expect(books().length).toBe(1);
    // 书名改成和其中一本相同：电子书换成它
    for (const title of ["甲", "乙"]) {
      await admin(`/works/${w.id}`, "PATCH", { title });
      d = await json(admin(`/works/${w.id}`));
      expect(books()).toEqual([`${title}.epub`]);
    }
    // 把电子书挪到第一集名下：第二集还有一本，照旧
    d = await json(change(w.id, [{ assetId: id(d, "甲.epub"), place: "book" }, { assetId: id(d, "乙.epub"), place: "episode", episodeId: e1 }]));
    expect(shape(d)).toEqual([["item", "01.mp3:primary", "乙.epub:attachment"], ["documents", "甲.epub:primary*"]]);
    await admin(`/works/${w.id}`, "PATCH", { title: "乙" });
    d = await upload(e2, "丙.epub", makeEpub(SAMPLE_CHAPTERS));
    expect(books()).toEqual(["甲.epub"]);

    // 删掉乙上传时所在的那一集：乙已经归到第一集，文件要留着
    const moved = id(d, "乙.epub");
    expect((await admin(`/episodes/${e2}`, "DELETE")).status).toBe(204);
    d = await json(admin(`/works/${w.id}`));
    expect(shape(d)).toEqual([["item", "01.mp3:primary", "乙.epub:attachment"]]);
    expect(existsSync(ctx.tts.document(moved)!.asset.filePath)).toBe(true);

    // 恢复自动
    d = await json(admin(`/works/${w.id}/documents`, "DELETE"));
    expect(books()).toEqual(["乙.epub"]);
  });
});
