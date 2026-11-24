import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { langOf, Msg, translate, type MsgKey, type Param, type ParamsArg } from "../i18n";

/**
 * 统一错误格式：{ error: { code, message } }。code 给程序判断，固定不变；
 * message 给人看，按请求的 Accept-Language 返回中文或英文（词条在 src/i18n.ts）。
 */
export function apiError<K extends MsgKey>(c: Context, status: ContentfulStatusCode, code: string, key: K, ...params: ParamsArg<K>): Response;
export function apiError(c: Context, status: ContentfulStatusCode, code: string, message: Msg): Response;
export function apiError(c: Context, status: ContentfulStatusCode, code: string, m: MsgKey | Msg, params?: Record<string, Param>) {
  const lang = langOf(c);
  const message = m instanceof Msg ? m.render(lang) : translate(lang, m, params);
  return c.json({ error: { code, message } }, status);
}

/** 429 + Retry-After（秒） */
export function rateLimited(c: Context, retryAfter: number, message: Msg = Msg.of("尝试过于频繁，请稍后再试")) {
  c.header("Retry-After", String(retryAfter));
  return apiError(c, 429, "rate_limited", message);
}
