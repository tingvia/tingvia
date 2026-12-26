import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  applying,
  AUDIO_EXTENSIONS,
  BOOK_FALLBACK,
  chineseNumber,
  COVER_NAMES,
  DOCUMENT_EXTENSIONS,
  IGNORED_NAMES,
  IMAGE_EXTENSIONS,
  mediaType,
  naturalCompare,
  parseVolume,
  plan,
  planFiles,
  splitSeries,
  TIMELINE_GROUP,
  SUBTITLE_EXTENSIONS,
  SUBTITLE_LANGUAGES,
  TEXT_EXTENSIONS,
  VIDEO_EXTENSIONS,
  type MediaMetadata,
} from "../src/library/rules";
import { planUnits } from "../src/library/units";

// 和客户端（ios/TingviaKit/Local/LocalImportRules.swift）共用的导入规则用例：spec/import-rules/{rules,cases}.json

const SPEC = join(import.meta.dir, "../../spec/import-rules");
const rules = await Bun.file(join(SPEC, "rules.json")).json();
const cases = await Bun.file(join(SPEC, "cases.json")).json();

type CaseMetadata = Omit<MediaMetadata, "artwork"> & { artwork?: boolean };
type PlanCase = {
  name: string;
  input: { name: string; isFolder: boolean; files: string[]; metadata?: Record<string, CaseMetadata> };
  expect: null | {
    title: string;
    kind: string;
    coverPath: string | null;
    author?: string;
    embeddedCover?: string | null;
    files?: string[];
    documents?: { book: string | null; work: string[]; containers: string[] };
    episodes?: {
      key: string;
      title: string;
      assets: (string | null)[][];
      duration?: number;
      assetDurations?: number[];
      chapters?: Record<string, unknown>;
    }[];
  };
};

test("常量和 rules.json 一致", () => {
  expect(AUDIO_EXTENSIONS).toEqual(new Set(rules.audioExtensions));
  expect(VIDEO_EXTENSIONS).toEqual(new Set(rules.videoExtensions));
  expect(DOCUMENT_EXTENSIONS).toEqual(new Set(rules.documentExtensions));
  expect(TEXT_EXTENSIONS).toEqual(new Set(rules.textExtensions));
  expect(SUBTITLE_EXTENSIONS).toEqual(new Set(rules.subtitleExtensions));
  expect(SUBTITLE_LANGUAGES).toEqual(new Set(rules.subtitleLanguages));
  expect(IMAGE_EXTENSIONS).toEqual(rules.imageExtensions);
  expect(COVER_NAMES).toEqual(rules.coverNames);
  expect(BOOK_FALLBACK as string[]).toEqual(rules.bookFallbackTypes);
  expect(TIMELINE_GROUP).toBe(rules.timelineGroup);
  expect(IGNORED_NAMES).toEqual(new Set(rules.ignoredNames));
  for (const ext of ["ogg", "opus", "webp", "doc", "mkv"]) expect(mediaType(`x.${ext}`)).toBeNull();
});

describe("自然排序", () => {
  for (const c of cases.naturalOrder as { name: string; input: string[]; expect: string[] }[]) {
    test(c.name, () => expect([...c.input].sort(naturalCompare)).toEqual(c.expect));
  }
  test("中文数字", () => {
    for (const [text, value] of Object.entries(cases.chineseNumber as Record<string, number>)) expect([text, chineseNumber(text)]).toEqual([text, value]);
  });
});

describe("系列", () => {
  type Volume = { index: number; title: string };
  for (const c of cases.volume as { name: string; input: string[]; expect: (Volume | null)[] }[]) {
    test(`卷号：${c.name}`, () => expect(c.input.map(parseVolume)).toEqual(c.expect));
  }
  for (const c of cases.series as { name: string; input: string[]; expect: (Volume & { folder: string })[] | null }[]) {
    test(c.name, () => expect(splitSeries(c.input.map((path) => ({ path, size: 100 })))).toEqual(c.expect));
  }
});

describe("分作品", () => {
  type GroupCase = { name: string; depth: number; input: string[]; expect: { path: string; files: string[] }[] };
  for (const c of cases.groups as GroupCase[]) {
    test(c.name, async () => {
      const drafts = await planUnits(c.input.map((rel, i) => ({ rel, size: 100, mtimeMs: 0, devIno: `1:${i}` })), c.depth);
      const actual = drafts.map((d) => ({ path: d.path, files: planFiles(d.plan).sort() }));
      expect(actual.sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual(c.expect);
    });
  }
});

describe("导入计划", () => {
  for (const c of cases.plans as PlanCase[]) {
    test(c.name, () => {
      const files = c.input.files.map((path) => ({ path, size: 100 }));
      let p = plan(c.input.name, files, c.input.isFolder);
      if (c.expect === null) {
        expect(p).toBeNull();
        return;
      }
      expect(p).not.toBeNull();
      if (c.input.metadata) {
        // 内嵌封面的字节用文件路径表示，便于检查取的是哪个文件
        const metadata = Object.fromEntries(
          Object.entries(c.input.metadata).map(([path, m]) => [path, { ...m, artwork: m.artwork ? new TextEncoder().encode(path) : null }]),
        );
        p = applying(metadata, p!, c.input.isFolder);
      }
      const e = c.expect;
      expect(p!.title).toBe(e.title);
      expect(p!.kind).toBe(e.kind as never);
      expect(p!.coverPath).toBe(e.coverPath);
      if (e.author !== undefined) expect(p!.author).toBe(e.author);
      if (e.embeddedCover !== undefined) {
        expect(p!.embeddedCover ? new TextDecoder().decode(p!.embeddedCover) : null).toBe(e.embeddedCover);
      }
      if (e.files) expect(planFiles(p!)).toEqual(e.files);
      if (e.documents) {
        const all = p!.episodes.flatMap((x) => x.assets);
        // 只比有哪些，不比先后：纯中文文件名的排序两边可能不同
        expect({
          book: all.filter((a) => a.isBook).map((a) => a.path),
          work: all.filter((a) => a.scope === "work").map((a) => a.path).sort(),
          containers: p!.episodes.filter((x) => x.role === "documents").map((x) => x.key).sort(),
        }).toEqual({
          book: e.documents.book == null ? [] : [e.documents.book],
          work: [...e.documents.work].sort(),
          containers: [...e.documents.containers].sort(),
        });
      }
      if (!e.episodes) return;
      expect(p!.episodes.length).toBe(e.episodes.length);
      p!.episodes.forEach((actual, i) => {
        const ex = e.episodes![i]!;
        expect(actual.key).toBe(ex.key);
        expect(actual.title).toBe(ex.title);
        expect(actual.assets.map((a) => [a.path, a.role, a.mediaType, a.timelineGroup])).toEqual(ex.assets);
        if (ex.duration !== undefined) expect(actual.duration).toBe(ex.duration);
        if (ex.assetDurations) expect(actual.assets.map((a) => a.duration)).toEqual(ex.assetDurations);
        for (const [path, chapters] of Object.entries(ex.chapters ?? {})) {
          expect(actual.assets.find((a) => a.path === path)?.chapters).toEqual(chapters as never);
        }
      });
    });
  }
});
