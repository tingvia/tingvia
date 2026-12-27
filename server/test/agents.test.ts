import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { assets, changeEntries, documentLinks, episodes, libraries, ttsJobs, works } from "../src/db/schema";
import { msg } from "../src/i18n";
import { documentPlacements } from "../src/library/documents";
import { CHANGE_RETENTION_MS, purgeChanges } from "../src/agents/changes";
import { titleSimilarity } from "../src/agents/links";
import { BASE, call, harness, JPEG, PNG, type Harness } from "./mcp-fixtures";
import { FakeSynth, makeEpub, SAMPLE_CHAPTERS } from "./tts-fixtures";

// Agent 能做的事：批量整理、撤销、换封面、文档归属、配对、转有声书

const hasFfmpeg = Bun.which("ffmpeg") != null;
let h: Harness;
let token: string;
beforeEach(async () => {
  h = await harness();
  token = (await h.connect()).token;
});
afterEach(async () => {
  await h.ctx.tts.stop();
  rmSync(h.root, { recursive: true, force: true });
});

const batch = async (title = "整理") => (await call(h, token, "start_batch", { title, note: "说明" })).batch_id as string;
const update = (batch_id: string, updates: object[]) => call(h, token, "update_works", { batch_id, updates });
const row = (id: string) => h.ctx.db.select().from(works).where(eq(works.id, id)).get()!;
const patch = (id: string, body: object) => h.adminJson(`/works/${id}`, { method: "PATCH", body: JSON.stringify(body) });

describe("看书库", () => {
  test("分页走完不重不漏，边翻边改名也一样；筛选、搜索、相对路径", async () => {
    for (let i = 0; i < 25; i++) h.file(`书 ${String(i).padStart(2, "0")}/01.mp3`);
    h.file("电子书/a.epub", makeEpub(SAMPLE_CHAPTERS));
    await h.scan();
    const b = await batch();
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await call(h, token, "search_works", { limit: 7, ...(cursor && { cursor }) });
      expect(page.total).toBe(26);
      seen.push(...page.works.map((w: any) => w.id));
      await update(b, page.works.map((w: any) => ({ work_id: w.id, title: `改 ${w.title}` })));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    expect(new Set(seen).size).toBe(26);
    expect(seen).toHaveLength(26);

    expect((await call(h, token, "search_works", { query: "书 03" })).works).toMatchObject([{ title: "改 书 03", folder: "书 03", files: { audio: 1 } }]);
    // LIKE 的通配符按字面找
    expect((await call(h, token, "search_works", { query: "%" })).total).toBe(0);
    expect((await call(h, token, "search_works", { content: "ebook_only" })).total).toBe(1);
    expect((await call(h, token, "search_works", { missing: ["cover", "narrator"], content: "audiobook_only" })).total).toBe(25);
    expect(await call(h, token, "library_overview")).toMatchObject({ works: 26, by_content: { audiobook_only: 25, ebook_only: 1, both: 0 }, your_permissions: ["view", "organize", "convert"] });
  });

  test("结果大小有上限：字数很多时提前断开，游标接得上", async () => {
    for (let i = 0; i < 120; i++) h.file(`${"很长的书名".repeat(14)}${i}/01.mp3`);
    for (let i = 0; i < 300; i++) h.file(`长书/${String(i).padStart(3, "0")} ${"长长的章节名".repeat(8)}.mp3`);
    await h.scan();
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await call(h, token, "search_works", { limit: 200, ...(cursor && { cursor }) });
      expect(JSON.stringify(page).length).toBeLessThan(45_000);
      seen.push(...page.works.map((w: any) => w.id));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    expect(new Set(seen).size).toBe(121);
    const id = (await h.byTitle("长书")).id;
    const eps: string[] = [];
    do {
      const page = await call(h, token, "get_work", { work_id: id, limit: 300, ...(cursor && { cursor }) });
      expect(page.episode_count).toBe(300);
      expect(JSON.stringify(page).length).toBeLessThan(45_000);
      eps.push(...page.episodes.map((e: any) => e.id));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    expect(new Set(eps).size).toBe(300);
    // 420 个文件，扫描要挨个读时长
  }, 60_000);
});

describe("改动记录", () => {
  test("一次改 200 部、整批撤销；撤销后重新归扫描管", async () => {
    for (let i = 0; i < 200; i++) h.file(`书 ${i}/01.mp3`);
    await h.scan();
    const all = (await call(h, token, "search_works", { limit: 200 })).works;
    const before = all.map((w: any) => row(w.id));
    const b = await batch("整理书名");
    const r = await update(b, all.map((w: any, i: number) => ({ work_id: w.id, title: `新 ${w.title}`, author: "作者", series_name: "一套书", series_index: i + 1, tags: ["历史", "历史"] })));
    expect(r).toEqual({ updated: 200, unchanged: 0, errors: [] });
    expect(row(all[5].id)).toMatchObject({ author: "作者", seriesName: "一套书", seriesIndex: 6, tags: ["历史"] });
    // 重新扫描不会盖掉
    await h.scan();
    expect(row(all[0].id).title).toStartWith("新 ");
    // 一样的值再写一次不算改动
    expect(await update(b, [{ work_id: all[0].id, author: "作者" }])).toMatchObject({ updated: 0, unchanged: 1 });

    const list = await h.adminJson("/agents/batches");
    expect(list.items).toMatchObject([{ id: b, title: "整理书名", note: "说明", agent: { client: "claude-code", name: "测试机", revoked: false }, works: 200, changes: 800, fields: { title: 200, author: 200, series: 200, tags: 200 }, status: "applied" }]);
    const detail = await h.adminJson(`/agents/batches/${b}?limit=3`);
    expect(detail.items).toHaveLength(3);
    expect(detail).toMatchObject({ undoableWorks: 200, keptWorks: 0, nextCursor: "3" });
    const undone = await h.post(`/agents/batches/${b}/undo`);
    expect(undone).toMatchObject({ undone: { works: 200, changes: 800 }, kept: { works: 0, changes: 0 }, batch: { status: "undone" } });
    for (const w of before) expect(row(w.id)).toMatchObject({ title: w.title, author: w.author, seriesName: w.seriesName, tags: w.tags, overrides: w.overrides });
    // 再撤一次没有效果；撤销过的批次不能再往里写
    expect((await h.post(`/agents/batches/${b}/undo`)).undone).toEqual({ works: 0, changes: 0 });
    await expect(update(b, [{ work_id: all[0].id, title: "x" }])).rejects.toThrow("has been undone");
  }, 30_000);

  test("冲突：后台改过的（包括改走又改回来）、别的批次改过的跳过并报告，其余照撤", async () => {
    for (const n of ["甲", "乙", "丙", "丁"]) h.file(`${n}/01.mp3`);
    await h.scan();
    const id = Object.fromEntries(await Promise.all(["甲", "乙", "丙", "丁"].map(async (n) => [n, (await h.byTitle(n)).id])));
    const b1 = await batch("第一批");
    await update(b1, Object.entries(id).map(([n, work_id]) => ({ work_id, title: `${n}1`, author: "A" })));
    await patch(id["甲"]!, { title: "我改的" });
    await patch(id["乙"]!, { title: "临时" });
    await patch(id["乙"]!, { title: "乙1" });
    const b2 = await batch("第二批");
    await update(b2, [{ work_id: id["丙"], title: "丙2" }]);

    const detail = await h.adminJson(`/agents/batches/${b1}`);
    const change = (n: string, field: string) => detail.items.find((i: any) => i.workId === id[n]).changes.find((c: any) => c.field === field);
    expect(change("甲", "title")).toMatchObject({ before: "甲", after: "甲1", state: "kept", reason: "edited_by_admin", current: "我改的" });
    expect(change("乙", "title")).toMatchObject({ state: "kept", reason: "edited_by_admin" });
    expect(change("丙", "title")).toMatchObject({ state: "kept", reason: "changed_by_batch", current: "丙2" });
    expect(change("丁", "title")).toMatchObject({ state: "undoable", reason: null });
    expect(detail).toMatchObject({ undoableWorks: 4, keptWorks: 3 });

    const r = await call(h, token, "undo_batch", { batch_id: b1 });
    expect(r).toMatchObject({ undone_works: 4, undone_changes: 5, kept_count: 3 });
    expect(r.kept.map((k: any) => k.reason).sort()).toEqual(["changed by a later batch", "edited by the user since", "edited by the user since"]);
    expect(["甲", "乙", "丙", "丁"].map((n) => [row(id[n]!).title, row(id[n]!).author])).toEqual([["我改的", null], ["乙1", null], ["丙2", null], ["丁", null]]);
    // 先撤掉后来的那批，之前被它挡住的就能撤了
    await call(h, token, "undo_batch", { batch_id: b2 });
    expect(await call(h, token, "undo_batch", { batch_id: b1 })).toMatchObject({ undone_works: 1, kept_count: 2 });
    expect(row(id["丙"]!).title).toBe("丙");
  });

  test("同一批里改两次，撤回最早的样子；找不到的作品单独报错；没有系列名不能只给卷号", async () => {
    h.file("书/01.mp3");
    await h.scan();
    const { id } = await h.byTitle("书");
    const b = await batch();
    expect(await update(b, [{ work_id: id, title: "一" }, { work_id: "nope", title: "x" }, { work_id: id, title: "二" }, { work_id: id, series_index: 3 }])).toMatchObject({ updated: 2, errors: [{ work_id: "nope" }, { work_id: id, error: "series_index needs a series_name." }] });
    await call(h, token, "undo_batch", { batch_id: b });
    expect(row(id).title).toBe("书");
  });

  test("90 天后清掉明细、旧封面和空批次", async () => {
    h.file("书/01.mp3");
    await h.scan();
    const { id } = await h.byTitle("书");
    await h.admin(`/works/${id}/cover`, { method: "PUT", body: JPEG, headers: { "content-type": "image/jpeg" } });
    const b = await batch();
    const { upload_url } = await call(h, token, "set_cover", { batch_id: b, work_id: id });
    await h.app.request(upload_url, { method: "PUT", body: PNG });
    const covers = join(h.root, "data", "agent-covers");
    expect(readdirSync(covers)).toHaveLength(1);
    expect(purgeChanges(h.ctx.db, h.ctx.config)).toBe(0);
    expect(purgeChanges(h.ctx.db, h.ctx.config, Date.now() + CHANGE_RETENTION_MS + 1000)).toBe(1);
    expect(readdirSync(covers)).toEqual([]);
    expect((await h.adminJson("/agents/batches")).items).toEqual([]);
    // 新封面还在用
    expect((await h.app.request(`${BASE}${(await h.byTitle("书")).coverUrl}`)).status).toBe(200);
  });
});

describe("撤销之后", () => {
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) await Bun.sleep(20);
    expect(ok()).toBe(true);
  };

  for (const by of ["后台", "Agent"]) {
    test(`期间文件夹改了名：${by}撤销后自己扫描一次，书名、封面跟上现在的文件`, async () => {
      h.file("旧名/01.mp3");
      h.file("旧名/cover.jpg", JPEG);
      await h.scan();
      const { id } = await h.byTitle("旧名");
      const b = await batch();
      await update(b, [{ work_id: id, title: "改过的" }]);
      const { upload_url } = await call(h, token, "set_cover", { batch_id: b, work_id: id });
      expect((await h.app.request(upload_url, { method: "PUT", body: PNG })).status).toBe(200);
      renameSync(join(h.media, "旧名"), join(h.media, "新名"));
      await h.scan();
      expect(row(id).title).toBe("改过的");

      if (by === "后台") await h.post(`/agents/batches/${b}/undo`);
      else await call(h, token, "undo_batch", { batch_id: b });
      await until(() => row(id).title === "新名" && row(id).coverPath === join(h.media, "新名", "cover.jpg"));
    });
  }

  test("没有字段交还给扫描（上传的作品、停用的媒体库）：不扫描", async () => {
    h.file("书/01.mp3");
    await h.scan();
    const library = await h.byTitle("书");
    const uploaded = await h.post("/works", { title: "上传的" });
    const scans: string[] = [];
    h.ctx.libraries.scan = (async (id: string) => void scans.push(id)) as never;
    const one = await batch();
    await update(one, [{ work_id: uploaded.id, title: "x" }, { work_id: library.id, narrator: "演播" }]);
    await h.post(`/agents/batches/${one}/undo`);
    expect(scans).toEqual([]);

    const two = await batch();
    await update(two, [{ work_id: library.id, title: "x", author: "y" }]);
    await h.post(`/agents/batches/${two}/undo`);
    expect(scans).toEqual([row(library.id).libraryId!]);

    const three = await batch();
    await update(three, [{ work_id: library.id, title: "x" }]);
    h.ctx.db.update(libraries).set({ enabled: false }).run();
    await h.post(`/agents/batches/${three}/undo`);
    expect(scans).toHaveLength(1);
  });

  test("上传的作品：Agent 改书名、撤销改名，电子书都跟着换成同名的那本，和后台改名一样", async () => {
    const w = await h.post("/works", { title: "乙" });
    for (const name of ["甲", "乙"]) {
      const d = await h.post(`/works/${w.id}/episodes`, { title: name });
      await h.admin(`/episodes/${d.episodes.at(-1).id}/assets?fileName=${encodeURIComponent(`${name}.epub`)}`, { method: "PUT", body: makeEpub(SAMPLE_CHAPTERS) });
    }
    const d = await h.post(`/works/${w.id}/episodes`, { title: "一" });
    await h.admin(`/episodes/${d.episodes.at(-1).id}/assets?fileName=01.mp3`, { method: "PUT", body: new Uint8Array(100) });
    const book = async () => (await h.adminJson(`/works/${w.id}`)).ebook.fileName;
    expect(await book()).toBe("乙.epub");
    const b = await batch();
    await update(b, [{ work_id: w.id, title: "甲" }]);
    expect(await book()).toBe("甲.epub");
    await call(h, token, "undo_batch", { batch_id: b });
    expect(await book()).toBe("乙.epub");
  });
});

describe("封面", () => {
  const image = async (url: string) => {
    const res = await h.admin(url.replace("/admin/api", ""));
    return res.status === 200 ? new Uint8Array(await res.arrayBuffer()) : res.status;
  };
  const current = async (title: string) => {
    const { coverUrl } = await h.byTitle(title);
    return coverUrl ? new Uint8Array(await (await h.app.request(`${BASE}${coverUrl}`)).arrayBuffer()) : null;
  };

  test("后台上传的旧图、媒体库里的旧图、没有旧图：都能看到前后两张，也都撤得回去；不返回路径", async () => {
    for (const n of ["上传的", "库里的", "没有的"]) h.file(`${n}/01.mp3`);
    h.file("库里的/cover.jpg", JPEG);
    await h.scan();
    const uploaded = new Uint8Array([...JPEG, 7, 7, 7]);
    await h.admin(`/works/${(await h.byTitle("上传的")).id}/cover`, { method: "PUT", body: uploaded, headers: { "content-type": "image/jpeg" } });
    const b = await batch("换封面");
    for (const n of ["上传的", "库里的", "没有的"]) {
      const { upload_url } = await call(h, token, "set_cover", { batch_id: b, work_id: (await h.byTitle(n)).id });
      expect((await h.app.request(upload_url, { method: "PUT", body: PNG })).status).toBe(200);
      expect(await current(n)).toEqual(PNG);
    }
    await h.scan();
    expect(await current("库里的")).toEqual(PNG);
    const detail = await h.adminJson(`/agents/batches/${b}`);
    expect(JSON.stringify(detail)).not.toContain(h.root);
    const change = (n: string) => detail.items.find((i: any) => i.title === n).changes[0];
    expect(await image(change("上传的").before.url)).toEqual(uploaded);
    expect(await image(change("库里的").before.url)).toEqual(JPEG);
    expect(change("没有的").before).toBeNull();
    expect(await image(change("库里的").after.url)).toEqual(PNG);
    expect((await h.app.request(`${BASE}${change("库里的").after.url}`)).status).toBe(401);

    expect(await call(h, token, "undo_batch", { batch_id: b })).toMatchObject({ undone_works: 3, kept_count: 0 });
    expect(await current("上传的")).toEqual(uploaded);
    expect(await current("库里的")).toEqual(JPEG);
    expect(await current("没有的")).toBeNull();
    // 用户的文件没动过；Agent 传的图清掉了
    expect(existsSync(join(h.media, "库里的/cover.jpg"))).toBe(true);
    expect(readdirSync(join(h.root, "data", "media"), { recursive: true }).filter((f) => String(f).includes("cover-"))).toEqual([]);
  });

  test("Agent 换过之后后台又上传了一张：撤销时保留后台那张", async () => {
    h.file("书/01.mp3");
    await h.scan();
    const { id } = await h.byTitle("书");
    const b = await batch();
    const { upload_url } = await call(h, token, "set_cover", { batch_id: b, work_id: id });
    await h.app.request(upload_url, { method: "PUT", body: PNG });
    await h.admin(`/works/${id}/cover`, { method: "PUT", body: JPEG, headers: { "content-type": "image/jpeg" } });
    expect(await call(h, token, "undo_batch", { batch_id: b })).toMatchObject({ undone_changes: 0, kept: [{ field: "cover", reason: "edited by the user since" }] });
    expect(await current("书")).toEqual(JPEG);
  });
});

describe("配对", () => {
  let audio: string;
  let ebook: string;
  beforeEach(async () => {
    h.file("三国演义 播讲/01.mp3");
    h.file("三国演义 播讲/02.mp3");
    h.file("三国演义/三国演义.epub", makeEpub(SAMPLE_CHAPTERS));
    await h.scan();
    audio = (await h.byTitle("三国演义 播讲")).id;
    ebook = (await h.byTitle("三国演义")).id;
  });
  const titles = async (path: string) => (await h.client(path)).items.map((w: any) => w.title).sort();
  const pairNow = async () => {
    const b = await batch("配对");
    await call(h, token, "pair_ebook", { batch_id: b, work_id: audio, ebook_work_id: ebook });
    return b;
  };

  test("详情多出电子书，列表、搜索、首页里电子书那部不见；增量同步下发墓碑，撤销后恢复", async () => {
    await h.post("/featured", { workId: ebook });
    const { serverTime } = await h.client("/works");
    await Bun.sleep(5);
    const b = await pairNow();
    expect(await titles("/works")).toEqual(["三国演义 播讲"]);
    expect(await titles("/search?q=三国")).toEqual(["三国演义 播讲"]);
    expect((await h.app.request(`${BASE}/api/v1/works/${ebook}`)).status).toBe(404);
    const d = await h.client(`/works/${audio}`);
    expect(d.episodeCount).toBe(3);
    expect((await h.client("/works")).items[0].episodeCount).toBe(3);
    const last = d.episodes.at(-1);
    expect(last).toMatchObject({ role: "documents", assets: [{ mediaType: "epub", scope: "work", isBook: true }] });
    expect(last.index).toBeGreaterThan(d.episodes[1].index);
    expect((await h.app.request(`${BASE}${last.assets[0].downloadUrl}`)).status).toBe(200);
    const delta = (await h.client(`/works?since=${encodeURIComponent(serverTime)}`)).items;
    expect(delta.find((w: any) => w.id === ebook).deleted).toBe(true);
    expect(delta.find((w: any) => w.id === audio).deleted).toBe(false);

    expect(await call(h, token, "get_work", { work_id: audio })).toMatchObject({ paired_ebook: { work_id: ebook, files: [{ type: "epub" }] } });
    expect((await call(h, token, "search_works", { content: "both" })).works).toMatchObject([{ id: audio }]);
    expect(await h.adminJson(`/works/${audio}`)).toMatchObject({ pairedEbook: { workId: ebook, title: "三国演义", active: true }, pairedInto: null, ebook: null });
    expect(await h.adminJson(`/works/${ebook}`)).toMatchObject({ pairedEbook: null, pairedInto: { workId: audio, title: "三国演义 播讲" }, sound: { convertible: false, reason: { code: "has_media" } } });

    const t2 = (await h.client("/works")).serverTime;
    await Bun.sleep(5);
    await call(h, token, "undo_batch", { batch_id: b });
    expect(await titles("/works")).toEqual(["三国演义", "三国演义 播讲"]);
    const back = (await h.client(`/works?since=${encodeURIComponent(t2)}`)).items;
    expect(back.find((w: any) => w.id === ebook).deleted).toBe(false);
    expect((await h.client(`/works/${audio}`)).episodes).toHaveLength(2);
  });

  test("配对的那一边已经删掉：后台知道它不在了，不给链接", async () => {
    await pairNow();
    expect((await h.adminJson(`/works/${audio}`)).pairedEbook).toMatchObject({ workId: ebook, exists: true });
    expect((await h.adminJson(`/works/${ebook}`)).pairedInto).toMatchObject({ workId: audio, exists: true });
    await h.admin(`/works/${ebook}`, { method: "DELETE" });
    expect((await h.adminJson(`/works/${audio}`)).pairedEbook).toMatchObject({ workId: ebook, title: "三国演义", active: false, exists: false });
  });

  test("首页推荐的电子书改指有声书；两部都推荐了只留一个", async () => {
    await h.post("/featured", { workId: ebook });
    await pairNow();
    expect((await h.client("/home")).featured.map((f: any) => f.workId)).toEqual([audio]);
    await h.post("/featured", { workId: audio });
    expect((await h.client("/home")).featured.map((f: any) => f.workId)).toEqual([audio]);
  });

  test("有声书详情里的目录是那本电子书的，章节都没有音频状态；配着的电子书后台也不能转", async () => {
    await pairNow();
    const d = await h.client(`/works/${audio}`);
    expect(d.contents.length).toBeGreaterThan(1);
    for (const c of d.contents) expect(c).toMatchObject({ state: "none", episodeId: null });
    expect(d).toMatchObject({ conversion: null, itemCount: 2, episodeCount: 3 });
    expect((await h.adminJson(`/works/${audio}`)).contents).toBeNull();
    expect((await h.byTitle("三国演义")).convertible).toBe(false);
    await expect(call(h, token, "start_conversion", { work_id: ebook })).rejects.toThrow("already paired");
  });

  test("转过或正在转的电子书不能配；配对失效期间转了，有声书回来也不合上", async () => {
    const doc = documentPlacements(h.ctx.db, ebook)[0]!.assetId;
    addJob(doc, "running");
    await expect(pairNow()).rejects.toThrow("is being converted");
    h.ctx.db.delete(ttsJobs).run();
    await pairNow();
    renameSync(join(h.media, "三国演义 播讲"), join(h.root, "挪走"));
    h.file("别的/01.mp3");
    await h.scan();
    addJob(doc, "running");
    renameSync(join(h.root, "挪走"), join(h.media, "三国演义 播讲"));
    await h.scan();
    expect(await titles("/works")).toContain("三国演义");
    expect((await h.client(`/works/${audio}`)).contents).toBeNull();
  });

  test("有声书的文件没了：电子书重新出现；回来了又自动合上", async () => {
    await pairNow();
    renameSync(join(h.media, "三国演义 播讲"), join(h.root, "挪走"));
    h.file("别的/01.mp3"); // 整个库空了扫描器会当成没挂载
    await h.scan();
    expect(await titles("/works")).toContain("三国演义");
    renameSync(join(h.root, "挪走"), join(h.media, "三国演义 播讲"));
    await h.scan();
    expect(await titles("/works")).not.toContain("三国演义");
  });

  test("方向反了、配过了、自己配自己：说清楚；取消配对也能撤销；后台可以直接拆", async () => {
    const b = await batch();
    const pair = (work_id: string, ebook_work_id: string) => call(h, token, "pair_ebook", { batch_id: b, work_id, ebook_work_id });
    await expect(pair(ebook, audio)).rejects.toThrow("has audio or video of its own");
    await expect(pair(audio, audio)).rejects.toThrow("same work");
    await pairNow();
    await expect(pair(audio, ebook)).rejects.toThrow("already has a paired ebook");
    expect(await call(h, token, "unpair_ebook", { batch_id: b, work_id: audio })).toMatchObject({ restored_work_id: ebook });
    expect(await titles("/works")).toHaveLength(2);
    await call(h, token, "undo_batch", { batch_id: b });
    expect(await titles("/works")).toHaveLength(1);
    expect((await h.admin(`/works/${audio}/paired-ebook`, { method: "DELETE" })).status).toBe(204);
    expect(await titles("/works")).toHaveLength(2);
    expect((await h.admin(`/works/${audio}/paired-ebook`, { method: "DELETE" })).status).toBe(404);
  });

  const put = (id: string, body: unknown, headers: Record<string, string> = {}) => h.admin(`/works/${id}/paired-ebook`, { method: "PUT", body: JSON.stringify(body), headers });
  const candidates = async (id = audio) => (await h.adminJson(`/works/${id}/ebook-candidates`)).items;

  test("后台配对：效果和 Agent 配的一样，能取消；没登录不行", async () => {
    expect((await put(audio, { ebookWorkId: ebook })).status).toBe(204);
    expect(await titles("/works")).toEqual(["三国演义 播讲"]);
    expect((await h.adminJson(`/works/${audio}`)).pairedEbook).toMatchObject({ workId: ebook, title: "三国演义", active: true });
    expect((await h.adminJson(`/works/${ebook}`)).pairedInto).toMatchObject({ workId: audio, active: true });
    // Agent 没动过配对：不留记录
    expect(h.ctx.db.select().from(changeEntries).all()).toHaveLength(0);
    expect((await h.admin(`/works/${audio}/paired-ebook`, { method: "DELETE" })).status).toBe(204);
    expect(await titles("/works")).toHaveLength(2);

    const url = `${BASE}/admin/api/works/${audio}`;
    const anonymous = { "x-tingvia-admin": "1" };
    expect((await h.app.request(`${url}/paired-ebook`, { method: "PUT", headers: anonymous, body: JSON.stringify({ ebookWorkId: ebook }) })).status).toBe(401);
    expect((await h.app.request(`${url}/ebook-candidates`, { headers: anonymous })).status).toBe(401);
    // Agent 的令牌也不能当后台登录用
    expect((await h.app.request(`${url}/ebook-candidates`, { headers: { ...anonymous, authorization: `Bearer ${token}` } })).status).toBe(401);
    expect(await titles("/works")).toHaveLength(2);
  });

  test("后台配对：不能配的说清原因，中英文都有，什么都不改", async () => {
    h.file("水浒传/01.mp3");
    h.file("水浒传/水浒传.epub", makeEpub(SAMPLE_CHAPTERS));
    h.file("两份/甲.pdf");
    h.file("两份/乙.pdf");
    await h.scan();
    const own = (await h.byTitle("水浒传")).id;
    const two = (await h.byTitle("两份")).id;
    const refused = async (id: string, body: unknown, status: number, zh: string) => {
      const res = await put(id, body, { "accept-language": "zh-CN" });
      expect(res.status).toBe(status);
      expect(((await res.json()) as any).error.message).toContain(zh);
      const en = ((await (await put(id, body, { "accept-language": "en" })).json()) as any).error.message.replace(/“[^”]*”/g, "");
      expect(en).not.toMatch(/\p{Script=Han}/u);
    };
    await refused(audio, {}, 400, "请选择一本电子书");
    await refused("没有", { ebookWorkId: ebook }, 404, "作品不存在");
    await refused(audio, { ebookWorkId: "没有" }, 404, "已经不在了");
    await refused(audio, { ebookWorkId: audio }, 409, "自己配对");
    await refused(audio, { ebookWorkId: own }, 409, "只有纯电子书才能配");
    await refused(ebook, { ebookWorkId: two }, 409, "没有自己的音频或视频");
    await refused(own, { ebookWorkId: ebook }, 409, "自己已经有电子书了");
    await refused(audio, { ebookWorkId: two }, 409, "请选哪一份是电子书");
    await refused(audio, { ebookWorkId: ebook, documentId: documentPlacements(h.ctx.db, two)[0]!.assetId }, 404, "不在选的电子书里");
    addJob(documentPlacements(h.ctx.db, ebook)[0]!.assetId, "running");
    await refused(audio, { ebookWorkId: ebook }, 409, "正在转");
    h.ctx.db.delete(ttsJobs).run();
    expect(h.ctx.db.select().from(documentLinks).all()).toHaveLength(0);
    // 好几份文档时指定一份就行；配过的两边都不能再配
    const pdf = documentPlacements(h.ctx.db, two)[1]!.assetId;
    expect((await put(audio, { ebookWorkId: two, documentId: pdf })).status).toBe(204);
    expect((await h.adminJson(`/works/${audio}`)).pairedEbook.documentId).toBe(pdf);
    await refused(audio, { ebookWorkId: ebook }, 409, "要换先取消配对");
    h.file("别的有声书/01.mp3");
    await h.scan();
    await refused((await h.byTitle("别的有声书")).id, { ebookWorkId: two }, 409, "已经配给别的作品了");
  });

  test("候选：只列能配的，书名相近的在前", async () => {
    h.file("水浒传/01.mp3");
    h.file("水浒传/水浒传.epub", makeEpub(SAMPLE_CHAPTERS));
    h.file("三国志/三国志.epub", makeEpub(SAMPLE_CHAPTERS));
    h.file("红楼梦/红楼梦.epub", makeEpub(SAMPLE_CHAPTERS));
    h.file("两份/甲.pdf");
    h.file("两份/乙.pdf");
    await h.scan();
    const list = await candidates();
    expect(list.map((w: any) => w.title).slice(0, 2)).toEqual(["三国演义", "三国志"]);
    expect(list.map((w: any) => w.title).sort()).toEqual(["三国演义", "三国志", "两份", "红楼梦"].sort());
    expect(list[0].documentId).toBe(documentPlacements(h.ctx.db, ebook)[0]!.assetId);
    expect(list.find((w: any) => w.title === "两份")).toMatchObject({ documentId: null, documents: [{ mediaType: "pdf" }, { mediaType: "pdf" }] });
    // 正在转的不列
    addJob(list[1].documentId, "running");
    expect((await candidates()).map((w: any) => w.title)).not.toContain("三国志");
    // 配给别人的不列；自己有电子书、已经配了的，说明原因
    h.file("别的有声书/01.mp3");
    await h.scan();
    await put(audio, { ebookWorkId: ebook });
    expect((await candidates((await h.byTitle("别的有声书")).id)).map((w: any) => w.title)).not.toContain("三国演义");
    expect((await h.admin(`/works/${audio}/ebook-candidates`)).status).toBe(409);
    expect((await h.admin(`/works/${(await h.byTitle("水浒传")).id}/ebook-candidates`)).status).toBe(409);
    expect((await h.admin("/works/没有/ebook-candidates")).status).toBe(404);
  });

  test("Agent 配好之后后台动过（拆了、换了一本、拆了又配回同一本）：撤销时保留后台改的", async () => {
    h.file("三国志/三国志.epub", makeEpub(SAMPLE_CHAPTERS));
    await h.scan();
    const other = (await h.byTitle("三国志")).id;
    const kept = async (b: string) => {
      const r = await h.post(`/agents/batches/${b}/undo`);
      expect(r.undone.changes).toBe(0);
      const change = r.batch.items[0].changes[0];
      expect(change).toMatchObject({ field: "ebook", state: "kept", reason: "edited_by_admin" });
      return change.current;
    };
    const unpair = () => h.admin(`/works/${audio}/paired-ebook`, { method: "DELETE" });
    let b = await pairNow();
    await unpair();
    expect(await kept(b)).toBeNull();
    await put(audio, { ebookWorkId: other });
    expect(await kept(b)).toMatchObject({ workId: other, title: "三国志" });
    await unpair();
    b = await pairNow();
    await unpair();
    await put(audio, { ebookWorkId: ebook });
    expect(await kept(b)).toMatchObject({ workId: ebook });
    expect(await titles("/works")).not.toContain("三国演义");
  });

  test("书名相近：去掉括号和「有声书」这类词再比", () => {
    expect(titleSimilarity("围城【完结】有声书", "围城")).toBe(1);
    expect(titleSimilarity("The Hobbit (Unabridged)", "the hobbit")).toBe(1);
    expect(titleSimilarity("钱锺书 - 围城", "围城")).toBeGreaterThan(titleSimilarity("钱锺书 - 围城", "城南旧事"));
    expect(titleSimilarity("红楼梦", "西游记")).toBe(0);
    expect(titleSimilarity("【】", "围城")).toBe(0);
  });
});

describe("文档归属", () => {
  test("整部作品 / 某一集、标电子书、撤销；挪空的集消失又恢复；错误时什么都不存", async () => {
    h.file("课程/01.mp3");
    h.file("课程/02.mp3");
    h.file("课程/讲义.pdf");
    h.file("课程/全书.epub", makeEpub(SAMPLE_CHAPTERS));
    await h.scan();
    const { id } = await h.byTitle("课程");
    const files = async () => {
      const w = await call(h, token, "get_work", { work_id: id });
      return { w, docs: w.episodes.flatMap((e: any) => e.files.filter((f: any) => f.type !== "audio").map((f: any) => ({ ...f, episode: e.id }))) };
    };
    const { w, docs } = await files();
    const [pdf, epub] = ["pdf", "epub"].map((t) => docs.find((d: any) => d.type === t));
    const first = w.episodes.find((e: any) => e.files.some((f: any) => f.type === "audio")).id;
    const b = await batch();
    const assign = (documents: object[]) => call(h, token, "assign_documents", { batch_id: b, work_id: id, documents });
    await expect(assign([{ document_id: pdf.id, scope: "episode", episode_id: "nope" }])).rejects.toThrow("Nothing was saved");
    await expect(assign([{ document_id: pdf.id, scope: "work", is_book: true }, { document_id: epub.id, scope: "work", is_book: true }])).rejects.toThrow("Only one document");
    await expect(assign([{ document_id: pdf.id, scope: "work" }, { document_id: "nope", scope: "work" }])).rejects.toThrow("Nothing was saved");
    expect((await files()).docs).toEqual(docs);
    expect(await assign([{ document_id: pdf.id, scope: "episode", episode_id: first }, { document_id: epub.id, scope: "work", is_book: true }])).toEqual({ changed_documents: 1 });
    const after = await files();
    expect(after.docs.find((d: any) => d.id === pdf.id)).toMatchObject({ scope: "episode", episode: first });
    expect(after.docs.find((d: any) => d.id === epub.id)).toMatchObject({ scope: "work", is_book: true });
    await call(h, token, "undo_batch", { batch_id: b });
    expect((await files()).docs).toEqual(docs);
    expect((await files()).w.episode_count).toBe(w.episode_count);
  });

  test("撤销归属：没改成等于没动过；之后扫描不覆盖；被后台、别的批次改过的跳过；多出来的文件不影响", async () => {
    h.file("课程/01.mp3");
    h.file("课程/02.mp3");
    for (const n of ["甲", "乙", "丙"]) h.file(`课程/${n}.pdf`);
    await h.scan();
    const { id } = await h.byTitle("课程");
    const state = () => new Map(documentPlacements(h.ctx.db, id).map((p) => [h.ctx.db.select().from(assets).where(eq(assets.id, p.assetId)).get()!.fileName, p]));
    const first = h.ctx.db.select().from(episodes).where(eq(episodes.workId, id)).all().find((e) => e.role === "item")!.id;
    const start = state();
    const assign = (batch_id: string, name: string, place: object) => call(h, token, "assign_documents", { batch_id, work_id: id, documents: [{ document_id: start.get(name)!.assetId, ...place }] });
    const toEpisode = { scope: "episode", episode_id: first };

    const b0 = await batch();
    expect(await assign(b0, "甲.pdf", { scope: start.get("甲.pdf")!.scope })).toEqual({ changed_documents: 0 });
    expect(row(id).overrides).toEqual([]);

    const b1 = await batch();
    await assign(b1, "甲.pdf", toEpisode);
    await assign(b1, "乙.pdf", toEpisode);
    await assign(b1, "丙.pdf", { scope: "work", is_book: true });
    const b2 = await batch();
    await assign(b2, "乙.pdf", { scope: "work" });
    expect(row(id).overrides).toEqual(["documents"]);
    h.file("课程/丁.pdf");
    await h.scan();
    expect(state().get("甲.pdf")).toMatchObject({ scope: "episode", episodeId: first });
    // 后台把丙改掉
    await h.admin(`/works/${id}/documents`, { method: "PUT", body: JSON.stringify({ changes: [{ assetId: start.get("丙.pdf")!.assetId, place: "work" }] }) });
    const detail = await h.adminJson(`/agents/batches/${b1}`);
    expect(detail.items[0].changes.map((c: any) => [c.after[0].fileName, c.state, c.reason]).sort()).toEqual([
      ["丙.pdf", "kept", "edited_by_admin"],
      ["乙.pdf", "kept", "changed_by_batch"],
      ["甲.pdf", "undoable", null],
    ]);
    expect(await call(h, token, "undo_batch", { batch_id: b1 })).toMatchObject({ undone_changes: 1, kept_count: 2 });
    expect(state().get("甲.pdf")).toEqual(start.get("甲.pdf")!);
    expect(state().get("丙.pdf")).toMatchObject({ isBook: false });
    // 还有没撤的归属改动，标记留着
    expect(row(id).overrides).toEqual(["documents"]);
  });

  test("撤销不会把已经转成有声书的电子书换掉", async () => {
    h.file("书/甲.epub", makeEpub(SAMPLE_CHAPTERS));
    h.file("书/乙.epub", makeEpub([...SAMPLE_CHAPTERS].reverse()));
    await h.scan();
    const { id } = await h.byTitle("书");
    const docs = documentPlacements(h.ctx.db, id);
    const b = await batch();
    const old = docs.find((p) => p.isBook) ?? docs[0]!;
    if (!old.isBook) await h.admin(`/works/${id}/documents`, { method: "PUT", body: JSON.stringify({ changes: [{ assetId: old.assetId, place: "book" }] }) });
    const next = docs.find((p) => p.assetId !== old.assetId)!;
    await call(h, token, "assign_documents", { batch_id: b, work_id: id, documents: [{ document_id: next.assetId, scope: "work", is_book: true }] });
    addJob(next.assetId, "running");
    expect(await call(h, token, "undo_batch", { batch_id: b })).toMatchObject({ undone_changes: 0, kept: [{ field: "documents", reason: "the current ebook has been converted to an audiobook" }] });
    expect(documentPlacements(h.ctx.db, id).find((p) => p.isBook)!.assetId).toBe(next.assetId);
    h.ctx.db.update(ttsJobs).set({ status: "cancelled" }).run();
    expect(await call(h, token, "undo_batch", { batch_id: b })).toMatchObject({ undone_changes: 1 });
    expect(documentPlacements(h.ctx.db, id).find((p) => p.isBook)!.assetId).toBe(old.assetId);
  });
});

/** 一个假的转书任务，不真的跑 */
function addJob(documentAssetId: string, status: "running" | "done") {
  h.ctx.db.insert(ttsJobs).values({ id: crypto.randomUUID(), documentAssetId, sourceId: "builtin", sourceName: "x", voice: "x", status, createdAt: 1, updatedAt: 1 }).run();
}

(hasFfmpeg ? describe : describe.skip)("转有声书", () => {
  beforeEach(() => {
    h.ctx.tts.synthFactory = () => new FakeSynth();
    // 只排队，不真的合成
    (h.ctx.tts as any).kick = () => {};
    h.ctx.tts.saveSources([
      { id: "paid", name: "付费", kind: "openai", baseUrl: "http://fake.local/v1", apiKey: "k", model: "m", voice: "fake-zh", createdAt: 0 },
      { id: "mac", name: "书房", kind: "worker", baseUrl: "http://fake.local", apiKey: "k", model: null, voice: "fake-zh", createdAt: 0 },
    ]);
  });

  test("按量收费的来源列不出来、也用不了；同时最多 5 本；不能重复排、不能动有音频的", async () => {
    for (let i = 0; i < 7; i++) h.file(`书 ${i}/a.epub`, makeEpub(SAMPLE_CHAPTERS));
    h.file("有声/01.mp3");
    await h.scan();
    const voices = await call(h, token, "list_voices");
    expect(voices.sources.map((s: any) => s.source_id)).not.toContain("paid");
    const id = async (i: number) => (await h.byTitle(`书 ${i}`)).id;
    const start = async (work_id: string, extra = {}) => call(h, token, "start_conversion", { work_id, source_id: "mac", ...extra });
    await expect(start(await id(0), { source_id: "paid" })).rejects.toThrow("isn't available to agents");
    await expect(start(await id(0), { voice_id: "nope" })).rejects.toThrow("doesn't exist");
    await expect(start((await h.byTitle("有声")).id)).rejects.toThrow("already has audio");
    expect(await start(await id(0))).toMatchObject({ title: "书 0", queued_by_you: true });
    await expect(start(await id(0))).rejects.toThrow("already has a conversion");
    // 同时发 6 个，只有 4 个排得上
    const rest = await Promise.allSettled([1, 2, 3, 4, 5, 6].map(async (i) => start(await id(i))));
    expect(rest.filter((r) => r.status === "fulfilled")).toHaveLength(4);
    expect(String((rest.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toContain("limit is 5");
    expect(h.ctx.db.select().from(ttsJobs).all()).toHaveLength(5);
    expect((await call(h, token, "conversion_status")).conversions).toHaveLength(5);
    expect((await h.adminJson("/agents")).items[0].activeConversions).toBe(5);
    // 电脑离线停下的还占着名额，回来自己接着转；别的错误不占
    const failed = (error: string) => h.ctx.db.update(ttsJobs).set({ status: "error", error }).run();
    failed(msg("连不上语音服务：{error}", { error: "x" }).encode());
    await expect(start(await id(6))).rejects.toThrow("limit is 5");
    const offline = (await call(h, token, "conversion_status")).conversions[0];
    expect(offline).toMatchObject({ status: "offline", note: expect.stringContaining("continues by itself") });
    failed(msg("作品不存在").encode());
    expect((await h.adminJson("/agents")).items[0].activeConversions).toBe(0);
    // 别的 Agent 看得到进度，知道不是自己排的
    const other = (await h.connect(["convert"])).token;
    expect((await call(h, other, "conversion_status", { work_id: await id(0) })).conversions).toMatchObject([{ queued_by_you: false }]);
  });
});

describe("后台接口", () => {
  test("接入信息：每种客户端一份，密钥只在创建时填进去；局域网地址在前", async () => {
    const list = await h.adminJson("/agents");
    expect(list.items).toHaveLength(1);
    expect(list.connect[0].url).toEndWith("/mcp");
    expect(list.connect[0].snippets.map((s: any) => s.client)).toEqual(["claude-code", "codex", "claude-desktop", "other"]);
    expect(list.connect[0].snippets[0].text).toContain("{token}");
    const res = await h.admin("/agents", { method: "POST", body: JSON.stringify({ client: "codex", name: null, permissions: ["organize"] }) });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const made = (await res.json()) as any;
    for (const s of made.connect[0].snippets) expect(s.text).toContain(made.token);
    expect(JSON.parse(made.connect[0].snippets[2].text).mcpServers.tingvia.env.TINGVIA_AUTH).toBe(`Bearer ${made.token}`);
    expect((await h.admin("/agents/batches/nope")).status).toBe(404);
  });

  test("断开之后改动记录还在，仍然能撤", async () => {
    h.file("书/01.mp3");
    await h.scan();
    const { id } = await h.byTitle("书");
    const b = await batch();
    await update(b, [{ work_id: id, title: "新" }]);
    for (const a of (await h.adminJson("/agents")).items) await h.admin(`/agents/${a.id}`, { method: "DELETE" });
    expect((await h.adminJson("/agents/batches")).items[0].agent.revoked).toBe(true);
    await h.post(`/agents/batches/${b}/undo`);
    expect(row(id).title).toBe("书");
    expect(h.ctx.db.select().from(changeEntries).all()).toHaveLength(1);
  });
});
