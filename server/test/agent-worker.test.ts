import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EXAMPLE } from "../src/mcp/worker-guide";
import { makeEpub, SAMPLE_CHAPTERS } from "./tts-fixtures";
import { BASE, call, harness, type Harness } from "./mcp-fixtures";

// Agent 用自己的电脑转：claim_conversion / release_conversion，和说明里的示例脚本

const python = Bun.which("python3");
const ready = !!Bun.which("ffmpeg");
let h: Harness;
let agent: { token: string; id: string };
beforeEach(async () => {
  h = await harness();
  h.ctx.tts.retryDelayMs = 1;
  agent = await h.connect(["convert"], "工作室");
});
afterEach(async () => {
  await h.ctx.tts.stop();
  rmSync(h.root, { recursive: true, force: true });
});

const books = async (...titles: string[]): Promise<string[]> => {
  for (const t of titles) h.file(`${t}/${t}.epub`, makeEpub(SAMPLE_CHAPTERS, { title: t }));
  await h.scan();
  return Promise.all(titles.map(async (t) => (await h.byTitle(t)).id));
};
const computer = async (hello = true) => {
  const r = await h.post("/tts/computers", { name: "客厅" });
  if (hello) await worker(r.token, "/hello", { voices: [{ id: "lin", name: "林", language: "zh" }] });
  return { id: r.computer.id as string, token: r.token as string };
};
const worker = (token: string, path: string, body: unknown = {}) => h.app.request(`${BASE}/api/worker/v1${path}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
const jobs = async (): Promise<any[]> => (await h.adminJson("/tts/jobs")).items;

describe.skipIf(!ready)("Agent 领书", () => {
  test("领指定的一本：返回接口说明；一次一本；退回就取消；别人的退不了", async () => {
    const [a, b] = await books("甲", "乙");
    const claimed = await call(h, agent.token, "claim_conversion", { work_id: a, voice_id: "say:Tingting", voice_name: "婷婷", model: "macOS say" });
    expect(claimed).toMatchObject({ title: "甲", worker: "工作室", voice: "婷婷", language: "zh", queued_by_you: true, worker_api: { url: `${BASE}/api/worker/v1` } });
    expect(JSON.stringify(claimed)).not.toContain(agent.token);
    const batch = (await (await worker(agent.token, "/next")).json()) as any;
    expect(batch).toMatchObject({ job: claimed.job_id, sentences: [{ voice: "say:Tingting", language: "zh" }, {}, {}, {}] });
    await expect(call(h, agent.token, "claim_conversion", { work_id: b, voice_id: "x" })).rejects.toThrow(`already converting "甲"`);
    const other = await h.connect(["convert"], "别人");
    await expect(call(h, other.token, "release_conversion", { job_id: claimed.job_id })).rejects.toThrow("isn't a conversion you claimed");
    await expect(call(h, other.token, "claim_conversion", { work_id: a, voice_id: "x" })).rejects.toThrow("already has a conversion");
    // Agent 自己那台不会出现在别人的选择里
    expect((await call(h, other.token, "list_voices")).sources.map((s: any) => s.source_id)).toEqual(["builtin"]);
    expect((await h.post("/tts/jobs", { assetId: (await jobs())[0].documentAssetId, sourceId: agent.id, voice: "x", replace: true })).error.code).toBe("not_found");
    expect(await call(h, agent.token, "release_conversion", { job_id: claimed.job_id })).toMatchObject({ released: true, result: expect.stringContaining("cancelled") });
    expect((await jobs())[0].status).toBe("cancelled");
    expect((await worker(agent.token, "/next", { wait: 0 })).headers.get("tingvia-idle")).toBe("1");
  });

  test("领没指定谁转的：按排队顺序拿；退回时回到队列，转了一半的不留；暂停的退回后还是暂停", async () => {
    await computer();
    const [a, b] = await books("甲", "乙");
    const doc = async (id: string) => (await h.adminJson(`/works/${id}`)).ebook.assetId;
    const j = await h.post("/tts/jobs", { assetId: await doc(a!), sourceId: "any" });
    await Bun.sleep(2);
    expect(await call(h, agent.token, "start_conversion", { work_id: b, source_id: "any" })).toMatchObject({ worker: "Any computer", note: expect.stringContaining("idle computer") });
    await expect(call(h, agent.token, "start_conversion", { work_id: b, source_id: "any" })).rejects.toThrow("already has a conversion");

    const claimed = await call(h, agent.token, "claim_conversion", { voice_id: "v" });
    expect(claimed).toMatchObject({ job_id: j.id, title: "甲", queued_by_you: false });
    expect((await h.adminJson("/agents")).items.find((x: any) => x.id === agent.id).activeConversions).toBe(2);
    await worker(agent.token, "/next");
    expect(await call(h, agent.token, "release_conversion", { job_id: j.id })).toMatchObject({ result: expect.stringContaining("back in the queue") });
    expect((await jobs()).find((x) => x.id === j.id)).toMatchObject({ status: "queued", sourceKind: "any", doneChars: 0 });

    // 自己排的「任意一台」自己领、再退回：还占着自己的名额
    const mine = await call(h, agent.token, "claim_conversion", { work_id: b, voice_id: "v" });
    expect(mine.queued_by_you).toBe(true);
    await h.post(`/tts/jobs/${mine.job_id}/pause`);
    await call(h, agent.token, "release_conversion", { job_id: mine.job_id });
    expect((await jobs()).find((x) => x.id === mine.job_id)).toMatchObject({ status: "paused", sourceKind: "any" });
    expect((await h.adminJson("/agents")).items.find((x: any) => x.id === agent.id).activeConversions).toBe(1);
  });

  test("选连上来的电脑转；它从没连过就说清楚；断开 Agent 后它领的书等用户换谁", async () => {
    const [a, b] = await books("甲", "乙");
    const never = await computer(false);
    await expect(call(h, agent.token, "start_conversion", { work_id: a, source_id: never.id })).rejects.toThrow("has never connected");
    const mac = await computer();
    expect((await call(h, agent.token, "list_voices")).sources).toContainEqual({ source_id: mac.id, source_name: "客厅", available: true, voices: [{ id: "lin", name: "林", language: "zh", gender: null }] });
    expect(await call(h, agent.token, "start_conversion", { work_id: a, source_id: mac.id })).toMatchObject({ worker: "客厅", voice: "林" });

    const claimed = await call(h, agent.token, "claim_conversion", { work_id: b, voice_id: "v" });
    await h.admin(`/agents/${agent.id}`, { method: "DELETE" });
    const all = await jobs();
    expect(all.find((x) => x.id === claimed.job_id)).toMatchObject({ offline: true, sourceKind: null });
    // 排给别的电脑的不受影响
    expect(all.find((x) => x.workTitle === "甲")).toMatchObject({ offline: false, sourceKind: "computer" });
    expect((await worker(agent.token, "/next")).status).toBe(401);
  });

  test.skipIf(!python)("说明里的示例脚本照抄就能转完一本，中间有退回、有失败", async () => {
    const [a] = await books("甲");
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 60, fetch: (r) => h.app.fetch(r) });
    try {
      const { job_id } = await call(h, agent.token, "claim_conversion", { work_id: a, voice_id: "tone" });
      const speak = `
import io, math, struct, wave
turn = 0
def speak(text, language, voice):
    global turn
    turn += 1
    if turn == 2: raise RuntimeError("just once")
    n = 0 if turn == 3 else int(24000 * max(0.3, len(text) * 0.05))
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000)
        w.writeframes(b"".join(struct.pack("<h", int(6000 * math.sin(i * 0.05))) for i in range(n)))
    return out.getvalue()
`;
      const script = EXAMPLE.replace(/def speak[\s\S]*?raise NotImplementedError\n/, speak);
      expect(script).toContain("just once");
      const file = join(h.root, "agent.py");
      writeFileSync(file, script);
      const run = Bun.spawn([python!, file], { env: { ...process.env, TINGVIA_TOKEN: agent.token, TINGVIA_WORKER_URL: `http://127.0.0.1:${server.port}/api/worker/v1` }, stdout: "pipe", stderr: "pipe" });
      // 转完自己退出，不用等满一次长轮询
      const t = Date.now();
      expect([await run.exited, await new Response(run.stderr).text()]).toEqual([0, ""]);
      expect(Date.now() - t).toBeLessThan(20_000);
      expect((await jobs()).find((x) => x.id === job_id)).toMatchObject({ status: "done", doneChapters: 2 });
      // 转好以后作品还是电子书：进度、列表都要说得出有声书已经有了
      expect((await call(h, agent.token, "conversion_status", { work_id: a })).conversions).toMatchObject([{ status: "done", note: expect.stringContaining("same work") }]);
      expect((await call(h, agent.token, "search_works", { query: "甲" })).works).toMatchObject([{ kind: "ebook", files: { epub: 1 }, generated_audio_chapters: 2 }]);
      expect(await new Response(run.stdout).text()).not.toContain(agent.token);
    } finally {
      await server.stop(true);
    }
  }, 30_000);
});
