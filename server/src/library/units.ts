import { and, eq, isNull, ne } from "drizzle-orm";
import type { DB } from "../db";
import { libraryFiles, works } from "../db/schema";
import { newId } from "../lib/crypto";
import { loadState, pickColumns, rawRows, type State } from "./rows";
import { companionKey, deletingExtension, groupKey, isCompanion, mediaType, parseVolume, plan, splitSeries } from "./rules";
import type { Claim, Draft, Entry, FileRow, Group, LibraryRow, Unit } from "./types";
import { basename, groupBy, sliced } from "./util";

/** 分作品、按导入规则分集；id 还没定。只看文件清单，可以分段算 */
export async function planUnits(entries: Entry[], depth: number): Promise<Draft[]> {
  const drafts: Draft[] = [];
  await sliced(attachLooseCompanions(groupByWork(entries, depth)), (group) => {
    for (const g of splitVolumes(group)) {
      const p = plan(g.name, [...g.files].map(([inner, e]) => ({ path: inner, size: e.size })), g.isFolder);
      if (p) drafts.push({ ...g, plan: p });
    }
  });
  return drafts;
}

/**
 * 文件认领 id 时的票：txt、字幕只在没有别的票时起作用。
 * 不然视频换了位置、几份字幕还留在原处，作品和集的 id（进度）会跟着字幕走
 */
const voteWeight = (path: string) => (isCompanion(mediaType(path)) ? 1e-6 : 1);

export function assignIds(db: DB, lib: LibraryRow, drafts: Draft[], claims: Map<string, Claim>): { units: Unit[]; state: State } {
  const units = drafts.map((d): Unit => {
    const assetIds = new Map<string, string>();
    for (const ep of d.plan.episodes) for (const a of ep.assets) assetIds.set(a.path, claims.get(d.files.get(a.path)!.rel)!.id);
    return { ...d, workId: "", fresh: false, episodeIds: new Map(), assetIds };
  });
  const prevOf = (u: Unit, inner: string) => claims.get(u.files.get(inner)!.rel)?.prev ?? null;
  const ranked = (values: { id: string | null | undefined; weight: number }[]) => {
    const votes = new Map<string, number>();
    for (const { id, weight } of values) if (id != null) votes.set(id, (votes.get(id) ?? 0) + weight);
    return [...votes].sort((a, b) => b[1] - a[1]);
  };

  // 一部作品只搬了一部分到别的媒体库：两边的文件都会投给原来那部。文件多的一边留着旧 id，一样多就留给没在扫描的那边；
  // 不管的话两个媒体库每次扫描都把它抢过来，另一边的集就从 App 里消失
  const claimedIds = new Set([...claims.values()].map((c) => c.id));
  const elsewhere = new Map<string, number>();
  const live = and(ne(libraryFiles.libraryId, lib.id), isNull(libraryFiles.missingSince));
  for (const r of rawRows<Pick<FileRow, "id" | "relPath" | "workId" | "episodeId">>(db, libraryFiles, pickColumns(libraryFiles, ["id", "relPath", "workId", "episodeId"]), live)) {
    if (claimedIds.has(r.id)) continue;
    for (const id of [r.workId, r.episodeId]) if (id) elsewhere.set(id, (elsewhere.get(id) ?? 0) + voteWeight(r.relPath));
  }
  const elected = (values: Parameters<typeof ranked>[0]) => ranked(values).filter(([id, n]) => n > (elsewhere.get(id) ?? 0)).map(([id]) => id);

  // 作品：资源原来属于哪部作品，票多的先挑；投不出来就找同一路径的旧作品；再没有就新建
  const libraryWorks = db.select({ id: works.id, libraryId: works.libraryId, libraryPath: works.libraryPath }).from(works).where(eq(works.origin, "library")).all();
  const isLibraryWork = new Set(libraryWorks.map((w) => w.id));
  const votes = new Map(units.map((u) => [u, elected([...u.assetIds.keys()].map((inner) => ({ id: prevOf(u, inner)?.workId, weight: voteWeight(inner) }))).filter((id) => isLibraryWork.has(id))]));
  const support = new Map(units.map((u) => [u, [...u.assetIds.keys()].filter((inner) => prevOf(u, inner)?.workId === votes.get(u)![0]).reduce((n, inner) => n + voteWeight(inner), 0)]));
  // 按路径找旧作品、按合并键找旧集都先建索引：逐个 find 是平方复杂度，几万集的媒体库会把事件循环卡住几十秒
  const worksByPath = groupBy(libraryWorks.filter((w) => w.libraryId === lib.id && w.libraryPath != null), (w) => w.libraryPath!);
  const takenWorks = new Set<string>();
  for (const u of [...units].sort((a, b) => support.get(b)! - support.get(a)!)) {
    const voted = votes.get(u)!.find((id) => !takenWorks.has(id));
    const old = voted ?? worksByPath.get(u.path)?.find((w) => !takenWorks.has(w.id))?.id;
    u.workId = old ?? newId();
    u.fresh = old == null && ![...u.assetIds.keys()].some((inner) => prevOf(u, inner));
    takenWorks.add(u.workId);
  }

  // 集：同理按资源投票；投不出来就找同一作品里合并键相同的旧集
  const known = units.filter((u) => !u.fresh);
  const prevs = known.flatMap((u) => [...u.assetIds.keys()].flatMap((inner) => prevOf(u, inner) ?? []));
  const state = loadState(db, known.map((u) => u.workId), prevs.flatMap((r) => r.episodeId ?? []), prevs.map((r) => r.id));
  const takenEpisodes = new Set<string>();
  const assign = (u: Unit, key: string, id: string) => {
    takenEpisodes.add(id);
    u.episodeIds.set(key, id);
  };
  // 先让所有有票的挑完，再按合并键找：前面插一集整体顺移时，新的 01 不能抢走原来的 01（它现在是 02）
  for (const u of known) {
    for (const ep of u.plan.episodes) {
      const voted = elected(ep.assets.map((a) => ({ id: prevOf(u, a.path)?.episodeId, weight: voteWeight(a.path) }))).find((id) => state.episodes.has(id) && !takenEpisodes.has(id));
      if (voted) assign(u, ep.key, voted);
    }
  }
  for (const u of units) {
    const byKey = u.fresh ? null : groupBy((state.episodesOf.get(u.workId) ?? []).filter((e) => e.libraryKey != null), (e) => e.libraryKey!);
    for (const ep of u.plan.episodes) {
      if (!u.episodeIds.has(ep.key)) assign(u, ep.key, byKey?.get(ep.key)?.find((e) => !takenEpisodes.has(e.id))?.id ?? newId());
    }
  }
  return { units, state };
}

/**
 * 按作品层级把文件分成作品：比层级深的文件归到对应的作品文件夹，不够深的文件各自是单集作品。
 * 层级 1 = 作品/，2 = 作者/作品/，≥ 3 = …/作者/系列/作品/（作品文件夹名里的卷号是系列里的第几部）
 */
function groupByWork(entries: Entry[], depth: number): Group[] {
  const groups = new Map<string, Group>();
  for (const e of entries) {
    const parts = e.rel.split("/");
    const isFolder = parts.length > depth;
    const path = isFolder ? parts.slice(0, depth).join("/") : e.rel;
    const key = `${isFolder ? "d" : "f"}:${path}`;
    let g = groups.get(key);
    if (!g) {
      const level = isFolder ? depth : parts.length;
      const name = parts[level - 1]!;
      // 层级 ≥ 3 且作品在作品那一级：上一级是系列，再上一级是作者
      const inSeries = depth >= 3 && level === depth;
      const volume = inSeries ? parseVolume(isFolder ? name : deletingExtension(name)) : null;
      g = {
        path,
        isFolder,
        name: isFolder ? (volume?.title ?? name) : name,
        authorHint: depth >= 2 ? (parts[level - (inSeries ? 3 : 2)] ?? null) : null,
        seriesName: inSeries ? parts[level - 2]! : null,
        seriesIndex: volume?.index ?? null,
        files: new Map(),
      };
      groups.set(key, g);
    }
    g.files.set(isFolder ? parts.slice(depth).join("/") : parts.at(-1)!, e);
  }
  return [...groups.values()];
}

/**
 * 散放的文件（单文件作品）旁边的 txt、字幕：同一个目录里有同名的散放音视频就当它的附件；
 * 配不上的 txt，这个目录（含下面各级文件夹）里有音视频时忽略（媒体库根目录的「说明.txt」），都没有时各自是一部作品
 */
function attachLooseCompanions(groups: Group[]): Group[] {
  const parentOf = (g: Group) => g.path.slice(0, Math.max(0, g.path.lastIndexOf("/")));
  const typeOf = (g: Group) => (g.isFolder ? null : mediaType(g.name));
  const isMedia = (path: string) => ["audio", "video"].includes(mediaType(path) ?? "");
  if (!groups.some((g) => isCompanion(typeOf(g)))) return groups;
  /** 自己或下面某一级有音视频的目录 */
  const mediaDirs = new Set<string>();
  const hosts = new Map<string, Map<string, Group>>();
  for (const g of groups) {
    for (const e of g.files.values()) {
      if (!isMedia(e.rel)) continue;
      for (let dir = e.rel; dir; ) {
        dir = dir.slice(0, Math.max(0, dir.lastIndexOf("/")));
        if (mediaDirs.has(dir)) break;
        mediaDirs.add(dir);
      }
    }
    const type = typeOf(g);
    if (g.isFolder || !isMedia(g.name)) continue;
    const dir = hosts.get(parentOf(g)) ?? new Map<string, Group>();
    hosts.set(parentOf(g), dir);
    const key = groupKey(g.name);
    const other = dir.get(key);
    // 同名的视频和音频各是一部：给视频
    if (!other || (type === "video" && typeOf(other) === "audio")) dir.set(key, g);
  }
  return groups.filter((g) => {
    if (!isCompanion(typeOf(g))) return true;
    const dir = hosts.get(parentOf(g));
    const key = dir && companionKey(g.name, dir);
    if (key == null) return !mediaDirs.has(parentOf(g));
    for (const [inner, e] of g.files) dir!.get(key)!.files.set(inner, e);
    return false;
  });
}

/** 作品文件夹是系列（子文件夹都带卷号和书名）：拆成每卷一部作品。根目录的封面等文件不属于任何一卷 */
function splitVolumes(g: Group): Group[] {
  const volumes = g.isFolder ? splitSeries([...g.files].map(([path, e]) => ({ path, size: e.size }))) : null;
  if (!volumes) return [g];
  return volumes.map((v) => {
    const prefix = `${v.folder}/`;
    const files = new Map([...g.files].filter(([inner]) => inner.startsWith(prefix)).map(([inner, e]) => [inner.slice(prefix.length), e]));
    return { path: `${g.path}/${v.folder}`, isFolder: true, name: v.title, authorHint: g.authorHint, seriesName: basename(g.path), seriesIndex: v.index, files };
  });
}
