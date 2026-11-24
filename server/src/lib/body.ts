import type { Context } from "hono";
import { apiError } from "./errors";

type FieldType = "string" | "number" | "boolean" | "array";
/** 字段允许的类型；「?null」表示也可以是 null。没出现（undefined）的字段总是可以 */
type FieldSpec = FieldType | `${FieldType}|null`;

/**
 * 读 JSON 请求体并检查字段类型。请求体不是 JSON 对象、或某个字段类型不对时返回 400 响应（调用方直接 return），
 * 否则返回请求体。TypeScript 的类型标注不会在运行时检查：没有这一步，`{ "name": 1 }` 会在 `.trim()` 上抛错变成 500。
 *
 *   const body = await jsonBody<{ name?: string }>(c, { name: "string" });
 *   if (body instanceof Response) return body;
 */
export async function jsonBody<T extends object>(c: Context, spec: Partial<Record<keyof T & string, FieldSpec>>): Promise<T | Response> {
  // 没有请求体当作空对象（建邀请、加媒体库都可以不带参数）
  const text = await c.req.text().catch(() => "");
  let value: unknown;
  try {
    value = text.trim() === "" ? {} : JSON.parse(text);
  } catch {
    value = undefined;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return apiError(c, 400, "invalid_request", "请求格式不对");
  const body = value as Record<string, unknown>;
  for (const [field, allowed] of Object.entries(spec) as [string, FieldSpec][]) {
    const v = body[field];
    if (v === undefined) continue;
    if (v === null && allowed.endsWith("|null")) continue;
    const type = allowed.replace("|null", "") as FieldType;
    const ok = type === "array" ? Array.isArray(v) : typeof v === type && (type !== "number" || Number.isFinite(v));
    if (!ok) return apiError(c, 400, "invalid_request", "字段 {field} 的类型不对", { field });
  }
  return body as T;
}
