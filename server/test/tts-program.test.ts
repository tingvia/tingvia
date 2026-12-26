import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WORKER_FILES } from "../src/embedded.js";
import { connectCommand } from "../src/tts/program";
import { harness, type Harness } from "./mcp-fixtures";

// 后台给的命令：从服务端下载语音程序并运行（tts-worker/connect.sh）

const SOURCE = join(import.meta.dir, "../tts-worker");
let h: Harness;
let server: Bun.Server<undefined>;
let bin: string;
beforeEach(async () => {
  h = await harness();
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => h.app.fetch(r) });
  bin = join(h.root, "bin");
  mkdirSync(bin);
});
afterEach(async () => {
  await server.stop(true);
  rmSync(h.root, { recursive: true, force: true });
});
const tool = (name: string, body: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};
const run = async (command: string, home = join(h.root, "home"), lang = "en_US.UTF-8") => {
  mkdirSync(home, { recursive: true });
  const p = Bun.spawn(["/bin/sh", "-c", command], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: lang }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code, home };
};

test("程序文件都嵌入了，和 tts-worker 里的一致", () => {
  const voices = readdirSync(join(SOURCE, "voices")).map((f) => `voices/${f}`);
  expect(Object.keys(WORKER_FILES).sort()).toEqual(["README.md", "tingvia_tts.py", ...voices].sort());
});

test("一条命令装好并运行：文件齐全，参数原样传过去；再运行一次换成新的", async () => {
  tool("uname", "echo Darwin");
  tool("sysctl", "echo 1");
  tool("uv", 'echo "uv $*"');
  const url = `http://127.0.0.1:${server.port}`;
  const command = connectCommand(url, "tvc_abc");
  const r = await run(command);
  const app = join(r.home, ".tingvia-tts/app");
  expect([r.code, r.err, r.out]).toEqual([0, "", `uv run --script ${app}/tingvia_tts.py --connect ${url} --token tvc_abc\n`]);
  for (const name of Object.keys(WORKER_FILES)) expect(readFileSync(join(app, name)).equals(readFileSync(join(SOURCE, name)))).toBe(true);
  writeFileSync(join(app, "old"), "");
  expect((await run(command)).code).toBe(0);
  expect(existsSync(join(app, "old"))).toBe(false);
  expect(readdirSync(join(r.home, ".tingvia-tts"))).toEqual(["app"]);
  // 服务端中途没了：说清楚，不留半个，原来装好的还在
  const gone = await run(`curl -fsSL ${url}/tts-worker.sh | sed 's/tar.gz" -o/nope" -o/' | sh -s -- --connect ${url}`);
  expect([gone.code, gone.err]).toEqual([1, expect.stringContaining("Could not download")]);
  expect(readdirSync(join(r.home, ".tingvia-tts"))).toEqual(["app"]);
});

test("没装 uv、不是 Apple 芯片、没写地址：一句说明，什么都不写", async () => {
  const url = `http://127.0.0.1:${server.port}`;
  const command = connectCommand(url, "tvc_abc");
  tool("uname", "echo Linux");
  tool("sysctl", "echo 1");
  expect(await run(command)).toMatchObject({ code: 1, err: expect.stringContaining("Apple chip") });
  tool("uname", "echo Darwin");
  // 这台电脑自己装在 /opt/homebrew 里的不算
  const without = command.replace("| sh", "| sed 's#:/opt/homebrew/bin:/usr/local/bin##' | sh");
  expect(await run(without)).toMatchObject({ code: 1, err: expect.stringContaining("needs uv") });
  const zh = await run(without, undefined, "zh_CN.UTF-8");
  expect(zh.err).toContain("还需要 uv");
  expect(await run(`curl -fsSL ${url}/tts-worker.sh | sh`)).toMatchObject({ code: 1, err: expect.stringContaining("--connect") });
  expect(readdirSync(zh.home)).toEqual([]);
});

test("命令里的地址不会被终端当成别的", () => {
  expect(connectCommand("http://nas.local:8080", "tvc_a")).toBe("curl -fsSL http://nas.local:8080/tts-worker.sh | sh -s -- --connect http://nas.local:8080 --token tvc_a");
  expect(connectCommand("http://[fd00::1]:8080/a'b", "tvc_a")).toContain(`--connect 'http://[fd00::1]:8080/a'\\''b' --token`);
});
