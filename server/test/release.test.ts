import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { PROTOCOL_VERSION, SERVER_VERSION } from "../src/context";

// 发布前容易漏改的地方：版本号散在几个打包模板里，更新日志要有这一版

const ROOT = join(import.meta.dir, "../..");
const read = (rel: string) => Bun.file(join(ROOT, rel)).text();

test("各处版本号和 package.json 一致", async () => {
  expect(SERVER_VERSION).toBe(pkg.version);
  expect((await read("deploy/qnap/qpkg.cfg")).match(/^QPKG_VER="([^"]+)"/m)?.[1]).toBe(pkg.version);
  expect((await read("deploy/umbrel/umbrel-app.yml")).match(/^version: "([^"]+)"/m)?.[1]).toBe(pkg.version);
  expect((await read("deploy/umbrel/docker-compose.yml")).match(/tingvia-server:([\w.-]+)/)?.[1]).toBe(pkg.version);
  // 公开仓库的安全政策、README 徽章、示例文件名（major.minor 对上就行）。内部仓库在 oss/，导出到公开仓库后在根目录
  const oss = (f: string) => (existsSync(join(ROOT, "oss", f)) ? `oss/${f}` : f);
  const minor = pkg.version.split(".").slice(0, 2).join(".");
  // 对外文档英文为主、另有 .zh-CN.md 中文版，两份都要改
  expect((await read(oss("SECURITY.md"))).match(/Latest (\d+\.\d+)\.x/)?.[1]).toBe(minor);
  expect((await read(oss("SECURITY.zh-CN.md"))).match(/最新的 (\d+\.\d+)\.x/)?.[1]).toBe(minor);
  for (const f of ["README.md", "README.zh-CN.md"]) {
    expect([f, (await read(oss(f))).match(/badge\/status-(\d+\.\d+)%20/)?.[1]]).toEqual([f, minor]);
    expect([f, (await read(oss(f))).match(/badge\/protocol-([\d.]+)-/)?.[1]]).toEqual([f, PROTOCOL_VERSION]);
  }
  for (const f of ["server/README.md", "server/README.zh-CN.md"]) {
    expect([f, (await read(f)).match(/tingvia-server-(\d+\.\d+\.\d+)-linux-x64/)?.[1]]).toEqual([f, pkg.version]);
  }
});

test("更新日志里有当前版本", async () => {
  // 发布工作流按「## <版本>」加空格或行尾找这一节
  expect(await read("server/CHANGELOG.md")).toMatch(new RegExp(`\\n## ${pkg.version.replaceAll(".", "\\.")}( |\\n)`));
});

test("许可文件都在", () => {
  for (const f of ["server/LICENSE", "spec/LICENSE"]) expect([f, existsSync(join(ROOT, f))]).toEqual([f, true]);
  // 公开仓库根目录的文件：内部仓库放在 oss/，导出到公开仓库后在根目录
  for (const f of ["CLA.md", "SECURITY.md", "CONTRIBUTING.md"]) {
    expect([f, existsSync(join(ROOT, "oss", f)) || existsSync(join(ROOT, f))]).toEqual([f, true]);
  }
  expect(pkg.license).toBe("AGPL-3.0-only");
});
