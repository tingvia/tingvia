/**
 * 客户端接口（/api/v1，和 App 用的是同一套）。设备令牌在 HttpOnly Cookie 里，浏览器自动带上，页面脚本碰不到；
 * 写请求浏览器会带 Sec-Fetch-Site / Origin，服务端据此防跨站请求伪造。Accept-Language 跟界面语言走，报错也是同一种语言
 */
import { langTag, t } from "./i18n";

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

let onUnauthorized = () => {};
/** 令牌失效（被撤销、退出）时回到加入页 */
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn;
};
/** 不经过 api() 的请求（音视频、文档）发现令牌失效时用 */
export const notifyUnauthorized = () => onUnauthorized();

export async function api<T = unknown>(path: string, { method = "GET", body }: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { "Accept-Language": langTag() };
  const init: RequestInit = { method, headers, credentials: "same-origin" };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, init);
  } catch {
    throw new ApiError(t("连不上服务器，请检查网络"), 0);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && path !== "/auth/me") onUnauthorized();
    throw new ApiError(data?.error?.message ?? t("请求失败（{status}）", { status: res.status }), res.status, data?.error?.code);
  }
  return data as T;
}
