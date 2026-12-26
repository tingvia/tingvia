import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchFile, untar } from "../src/tts/builtin";
import { BUILTIN_VOICES, ffmpegFile, MODEL_FILES, runtimeFile, type RemoteFile } from "../src/tts/builtin-files";
import { speakable } from "../src/tts/engine";

// 内置语音：下载（换镜像、断点续传、校验）、解包、念之前的整理。真的合成要下 400 MB 模型，不在这里测

const data = crypto.getRandomValues(new Uint8Array(50_000));
let dir: string;
let server: ReturnType<typeof Bun.serve>;
let ranges: (string | null)[] = [];
let dripped = 0;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      ranges.push(req.headers.get("range"));
      if (path === "/down") return new Response("no", { status: 503 });
      if (path === "/bad") return new Response(new Uint8Array(50_000));
      if (path === "/drip") {
        // 不断开，但慢得下不完
        return new Response(new ReadableStream({
          async pull(c) {
            await Bun.sleep(20);
            try { c.enqueue(data.slice(dripped, (dripped += 10))); } catch {}
          },
        }));
      }
      const from = Number(/bytes=(\d+)-/.exec(req.headers.get("range") ?? "")?.[1] ?? 0);
      return from > 0 ? new Response(data.slice(from), { status: 206 }) : new Response(data);
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tingvia-builtin-"));
  ranges = [];
  return () => rmSync(dir, { recursive: true, force: true });
});

const file = (...paths: string[]): RemoteFile => ({
  path: "x",
  size: data.length,
  hash: createHash("sha256").update(data).digest("hex"),
  algorithm: "sha256",
  urls: paths.map((p) => `http://127.0.0.1:${server.port}${p}`),
});

test("下载：第一个地址不行换下一个；断了从断点接着下", async () => {
  const path = join(dir, "sub/x");
  await fetchFile(file("/down", "/ok"), path);
  expect(await Bun.file(path).bytes()).toEqual(data);
  const again = join(dir, "y");
  writeFileSync(`${again}.part`, data.slice(0, 20_000));
  const seen: number[] = [];
  await fetchFile(file("/ok"), again, undefined, (n) => seen.push(n));
  expect(ranges.at(-1)).toBe("bytes=20000-");
  expect(await Bun.file(again).bytes()).toEqual(data);
  expect(seen.at(-1)).toBe(data.length);
});

test("下载：第一个地址不行时记住能用的，后面的文件直接用它", async () => {
  await fetchFile(file("/down", "/ok"), join(dir, "a"));
  ranges = [];
  await fetchFile(file("/down", "/ok"), join(dir, "b"));
  expect(ranges.length).toBe(1);
  // 它也不行了照样换回来
  await fetchFile(file("/ok", "/down"), join(dir, "c"));
  expect(await Bun.file(join(dir, "c")).bytes()).toEqual(data);
});

test("下载：连得上但太慢，换下一个地址从断点接着下", async () => {
  const path = join(dir, "x");
  dripped = 0;
  await fetchFile(file("/drip", "/ok"), path, undefined, undefined, { ms: 200, bytes: 5000 });
  expect(ranges.at(-1)).toMatch(/^bytes=\d+-$/);
  expect(await Bun.file(path).bytes()).toEqual(data);
}, 5000);

test("下载：校验值不对的丢掉，换别的地址", async () => {
  const path = join(dir, "x");
  await fetchFile(file("/bad", "/ok"), path);
  expect(await Bun.file(path).bytes()).toEqual(data);
  expect(existsSync(`${path}.part`)).toBe(false);
});

test("解包：普通文件照原路径，跑出目录的不写", async () => {
  const entry = (name: string, body: string) => {
    const b = new Uint8Array(1024);
    const put = (o: number, s: string) => b.set(new TextEncoder().encode(s), o);
    put(0, name);
    put(124, body.length.toString(8).padStart(11, "0"));
    b[156] = 0x30;
    put(512, body);
    return b;
  };
  await untar(new Uint8Array(await new Blob([entry("package/a.node", "hello"), entry("../evil", "x"), new Uint8Array(1024)]).arrayBuffer()), join(dir, "out"));
  expect(await Bun.file(join(dir, "out/package/a.node")).text()).toBe("hello");
  expect(existsSync(join(dir, "evil"))).toBe(false);
});

test("念之前的整理", () => {
  expect(speakable("第二章 · 守夜", "zh")).toBe("第二章，守夜");
  expect(speakable("列夫·托尔斯泰", "zh")).toBe("列夫托尔斯泰");
  expect(speakable("Chapter One - The Watch", "en")).toBe("Chapter One, The Watch");
  expect(speakable("a well-known man paid $1,200.50", "en")).toBe("a well-known man paid 1200.50 dollars");
});

test("文件清单：校验值齐全，声音编号不重复；常见平台都有运行库和 ffmpeg", () => {
  for (const f of MODEL_FILES) expect(f.hash).toMatch(/^[0-9a-f]{64}$/);
  expect(new Set(BUILTIN_VOICES.map((v) => v.sid)).size).toBe(BUILTIN_VOICES.length);
  for (const p of ["linux-x64", "linux-arm64", "win32-x64", "darwin-arm64"]) {
    expect(runtimeFile(p)?.urls.length).toBe(2);
    expect(ffmpegFile(p)?.urls.length).toBe(2);
  }
  expect(runtimeFile("linux-arm")).toBeNull();
});
