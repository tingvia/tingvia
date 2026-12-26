// Docker 镜像的打包阶段只复制前端目录：前端引用了外面的文件，Dockerfile 里也要复制，不然镜像构建不出来
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { Glob } from "bun";

const root = join(import.meta.dir, "..");

test("前端引用的 src 文件都复制进了镜像的打包阶段", () => {
  const stage = readFileSync(join(root, "Dockerfile"), "utf8").split(/^FROM /m)[1]!;
  const copied = [...stage.matchAll(/^COPY (.+) \S+$/gm)].flatMap((m) => m[1]!.split(" "));
  expect(copied).toContain("web");
  const isCopied = (path: string) => copied.some((c) => path === c || path.startsWith(`${c}/`));
  const seen = new Set<string>();
  const missing: string[] = [];
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(join(root, file), "utf8");
    for (const [, spec] of text.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
      const target = relative(root, Bun.resolveSync(spec!, dirname(join(root, file))));
      if (!isCopied(target)) missing.push(`${file} → ${target}`);
      else if (/\.tsx?$/.test(target)) visit(target);
    }
  };
  for (const dir of ["web", "admin"])
    for (const f of new Glob("**/*.{ts,tsx}").scanSync(join(root, dir))) {
      if (f.startsWith("dist/") || /\.test\.tsx?$/.test(f)) continue;
      visit(`${dir}/${f}`);
    }
  expect(missing).toEqual([]);
});
