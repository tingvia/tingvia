import { and, eq, isNull } from "drizzle-orm";
import type { AppContext } from "../context";
import { assets, episodes, works } from "../db/schema";
import { linkOfTarget, pairedTargets } from "./links";
import { ToolError } from "./errors";
import { redact } from "./redact";

// 「文字跟着录音走」：能不能做、怎么做都由 follow 模块决定，这里只换成给 Agent 看的说法。

/** 一次最多列几个录音：几百集的作品不能把回答撑爆 */
const MAX_FILES = 200;

function liveTitle(ctx: AppContext, workId: string): string {
  const w = ctx.db.select({ title: works.title }).from(works).where(and(eq(works.id, workId), isNull(works.deletedAt))).get();
  if (!w) throw new ToolError(`Work ${workId} not found.`);
  return w.title;
}

/** 电子书挂在某一集下面，没有当成整部的书 */
const hasEpisodeEpub = (ctx: AppContext, workId: string) =>
  !!ctx.db
    .select({ id: assets.id })
    .from(assets)
    .innerJoin(episodes, eq(episodes.id, assets.episodeId))
    .where(and(eq(episodes.workId, workId), eq(assets.mediaType, "epub"), isNull(assets.deletedAt), isNull(episodes.deletedAt)))
    .get();

export async function startFollow(ctx: AppContext, workId: string) {
  const title = liveTitle(ctx, workId);
  const blocked = await ctx.follow.availability(workId);
  if (blocked) {
    const target = pairedTargets(ctx.db).get(workId);
    const hint =
      target ? ` This ebook is paired with work ${target}: use that work_id.`
      : blocked.reason === "no_ebook" && !linkOfTarget(ctx.db, workId) ? (hasEpisodeEpub(ctx, workId) ? " It has an EPUB, but that file belongs to one episode. If it is the text of the whole work, set it as the book with assign_documents; if not, leave it and pair the right ebook with pair_ebook." : " Pair one with pair_ebook, or set one with assign_documents.")
      : "";
    throw new ToolError(`"${title}" can't do this. ${blocked.msg.render("en")}.${hint}`);
  }
  ctx.follow.begin(workId);
  return followStatus(ctx, workId);
}

export async function followStatus(ctx: AppContext, workId: string) {
  const title = liveTitle(ctx, workId);
  const s = await ctx.follow.status(workId, "en");
  const text = (m: string | null) => (m ? { message: redact(ctx, m) } : {});
  return {
    work_id: workId,
    title,
    available: s.available,
    ...(s.reason && { reason: s.reason }),
    status: s.status,
    ...text(s.message),
    progress_percent: s.status === "done" ? 100 : s.total > 0 ? Math.floor((s.done / s.total) * 100) : 0,
    eta_seconds: s.etaSeconds,
    matched: s.matched,
    files: s.files.slice(0, MAX_FILES).map((f) => ({ episode_id: f.episodeId, file_id: f.assetId, title: f.title, state: f.state, matched: f.matched, ...text(f.message) })),
    ...(s.files.length > MAX_FILES && { more_files: s.files.length - MAX_FILES }),
  };
}
