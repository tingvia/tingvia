import { and, eq, isNull } from "drizzle-orm";
import { Hono, type Context } from "hono";
import type { AppContext } from "../context";
import { works } from "../db/schema";
import { langOf } from "../i18n";
import { apiError } from "../lib/errors";

// 管理后台的「文字跟着录音走」。不属于客户端协议

export function followAdminRoutes(ctx: AppContext) {
  const app = new Hono();
  const { db, follow } = ctx;

  const on = (act?: (workId: string, c: Context) => Promise<Response | void>) => async (c: Context) => {
    const id = c.req.param("id") ?? "";
    if (!db.select({ id: works.id }).from(works).where(and(eq(works.id, id), isNull(works.deletedAt))).get()) return apiError(c, 404, "not_found", "作品不存在");
    return (await act?.(id, c)) ?? c.json(await follow.status(id, langOf(c)));
  };

  app.get("/works/:id/follow", on());
  /** 开始，或者从暂停、出错的地方继续 */
  app.post(
    "/works/:id/follow",
    on(async (id, c) => {
      const blocked = await follow.availability(id);
      if (blocked) return apiError(c, 409, blocked.reason, blocked.msg);
      follow.begin(id);
    }),
  );
  app.post("/works/:id/follow/pause", on((id) => follow.pause(id)));
  /** 取消，已经对上的也删掉 */
  app.delete("/works/:id/follow", on((id) => follow.remove(id)));
  return app;
}
