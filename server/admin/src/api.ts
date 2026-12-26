/** 后台接口：/admin/api 下，Cookie 鉴权；写操作带 X-Tingvia-Admin 头（防 CSRF）；Accept-Language 跟后台语言走，服务端的报错也是同一种语言 */
import { langTag, t } from "./i18n";

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

let onUnauthorized = () => {};
/** 会话失效（401）时回到登录页 */
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn;
};

export async function api<T = unknown>(path: string, { method = "GET", body }: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { "X-Tingvia-Admin": "1", "Accept-Language": langTag() };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(`/admin/api${path}`, init);
  } catch {
    throw new ApiError(t("连不上服务器，请检查网络"), 0);
  }
  if (res.status === 401 && path !== "/login") {
    onUnauthorized();
    throw new ApiError(t("请先登录"), 401);
  }
  if (res.status === 204) return null as T;
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(data?.error?.message ?? t("请求失败（{status}）", { status: res.status }), res.status, data?.error?.code);
  return data as T;
}

// 上传没完就关页面、刷新：浏览器先问一句。计数而不是开关：可能几处同时在传
let holds = 0;
const askBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
/** 从现在起关页面要先确认；做完调用返回的函数。放在这里不放在组件里：换到别的页面时上传还在继续 */
export function holdPage(): () => void {
  if (holds++ === 0) window.addEventListener("beforeunload", askBeforeUnload);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--holds === 0) window.removeEventListener("beforeunload", askBeforeUnload);
  };
}

/** 返回文件的 POST（试听音频）：成功给 Blob，失败按 JSON 报错抛出 */
export async function apiBlob(path: string, body: unknown): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(`/admin/api${path}`, {
      method: "POST",
      headers: { "X-Tingvia-Admin": "1", "Accept-Language": langTag(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(t("连不上服务器，请检查网络"), 0);
  }
  if (res.status === 401) {
    onUnauthorized();
    throw new ApiError(t("请先登录"), 401);
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(data?.error?.message ?? t("请求失败（{status}）", { status: res.status }), res.status, data?.error?.code);
  }
  return res.blob();
}

/** 带进度的上传：请求体是文件原始字节（fetch 拿不到上传进度，用 XHR） */
export function upload<T = unknown>(path: string, file: File, onProgress?: (fraction: number) => void): Promise<T> {
  const release = holdPage();
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/admin/api${path}`);
    xhr.setRequestHeader("X-Tingvia-Admin", "1");
    xhr.setRequestHeader("Accept-Language", langTag());
    if (file.type) xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data: any = null;
      try {
        data = JSON.parse(xhr.responseText || "null");
      } catch {}
      if (xhr.status === 401) onUnauthorized();
      if (xhr.status < 300) resolve(data as T);
      else reject(new ApiError(data?.error?.message ?? t("上传失败（{status}）", { status: xhr.status }), xhr.status, data?.error?.code));
    };
    xhr.onerror = () => reject(new ApiError(t("网络错误，上传没有完成"), 0));
    xhr.send(file);
  }).finally(release);
}

/** 后台看封面走 Cookie 鉴权的入口（客户端接口要设备令牌） */
export const coverSrc = (w: { id: string; coverUrl: string | null; updatedAt?: string | null }) =>
  w.coverUrl ? `/admin/api/works/${w.id}/cover?v=${encodeURIComponent(w.updatedAt ?? "")}` : null;
