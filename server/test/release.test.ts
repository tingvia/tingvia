import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { SERVER_VERSION } from "../src/context";

// 发布前容易漏改的地方：版本号散在几个打包模板里，更新日志要有这一版

const ROOT = join(import.meta.dir, "../..");
const read = (rel: string) => Bun.file(join(ROOT, rel)).text();

test("各处版本号和 package.json 一致", async () => {
  expect(SERVER_VERSION).toBe(pkg.version);
  expect((await read("deploy/qnap/qpkg.cfg")).match(/^QPKG_VER="([^"]+)"/m)?.[1]).toBe(pkg.version);
  expect((await read("deploy/umbrel/umbrel-app.yml")).match(/^version: "([^"]+)"/m)?.[1]).toBe(pkg.version);
  expect((await read("deploy/umbrel/docker-compose.yml")).match(/tingvia-server:([\w.-]+)/)?.[1]).toBe(pkg.version);
});

test("更新日志里有当前版本", async () => {
  expect(await read("server/CHANGELOG.md")).toContain(`\n## ${pkg.version}`);
});

test("许可文件都在", () => {
  for (const f of ["server/LICENSE", "spec/LICENSE"]) expect([f, existsSync(join(ROOT, f))]).toEqual([f, true]);
  // 公开仓库根目录的文件：内部仓库放在 oss/，导出后（scripts/export-oss.sh）在根目录
  for (const f of ["CLA.md", "SECURITY.md", "CONTRIBUTING.md"]) {
    expect([f, existsSync(join(ROOT, "oss", f)) || existsSync(join(ROOT, f))]).toEqual([f, true]);
  }
  expect(pkg.license).toBe("AGPL-3.0-only");
});
