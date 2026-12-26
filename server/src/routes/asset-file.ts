import type { Context } from "hono";
import { and, eq, isNull } from "drizzle-orm";
import type { AppContext } from "../context";
import { assets, episodes, works } from "../db/schema";
import { withCharset } from "../lib/charset";
import { apiError } from "../lib/errors";
import { storedToAbsolute } from "../lib/managed-path";
import { fileResponse } from "../lib/range";
import { servablePath } from "../lib/safe-path";

/** 发送一个资源的文件（支持 Range）。客户端接口和后台试听共用；登录由调用方先查过。generatedOnly：只给服务端转出来的音频 */
export async function assetResponse(ctx: AppContext, c: Context, { download, generatedOnly }: { download?: boolean; generatedOnly?: boolean } = {}): Promise<Response> {
  // 作品、集也要还在：隐藏的媒体库作品只标记了作品，资源行本身没有删除
  const a = ctx.db
    .select({ filePath: assets.filePath, mimeType: assets.mimeType, fileName: assets.fileName })
    .from(assets)
    .innerJoin(episodes, eq(episodes.id, assets.episodeId))
    .innerJoin(works, eq(works.id, episodes.workId))
    .where(
      and(
        eq(assets.id, c.req.param("id") ?? ""),
        generatedOnly ? eq(assets.origin, "generated") : undefined,
        isNull(assets.deletedAt),
        isNull(episodes.deletedAt),
        isNull(works.deletedAt),
      ),
    )
    .get();
  const path = a && (await servablePath(ctx, storedToAbsolute(ctx.config.mediaDir, a.filePath)));
  if (!a || !path) return apiError(c, 404, "not_found", "资源不存在");
  return fileResponse(c.req.raw, path, { mime: await withCharset(a.mimeType, path), downloadName: download ? a.fileName : undefined });
}
