/** 后台接口：/admin/api 下，Cookie 鉴权；写操作带 X-Tingvia-Admin 头（防 CSRF） */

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
  const headers: Record<string, string> = { "X-Tingvia-Admin": "1" };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(`/admin/api${path}`, init);
  if (res.status === 401 && path !== "/login") {
    onUnauthorized();
    throw new ApiError("请先登录", 401);
  }
  if (res.status === 204) return null as T;
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(data?.error?.message ?? `请求失败（${res.status}）`, res.status, data?.error?.code);
  return data as T;
}

/** 带进度的上传：请求体是文件原始字节（fetch 拿不到上传进度，用 XHR） */
export function upload<T = unknown>(path: string, file: File, onProgress?: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/admin/api${path}`);
    xhr.setRequestHeader("X-Tingvia-Admin", "1");
    if (file.type) xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data: any = null;
      try {
        data = JSON.parse(xhr.responseText || "null");
      } catch {}
      if (xhr.status === 401) onUnauthorized();
      if (xhr.status < 300) resolve(data as T);
      else reject(new ApiError(data?.error?.message ?? `上传失败（${xhr.status}）`, xhr.status, data?.error?.code));
    };
    xhr.onerror = () => reject(new ApiError("网络错误，上传没有完成", 0));
    xhr.send(file);
  });
}

/** 后台看封面走 Cookie 鉴权的入口（客户端接口要设备令牌） */
export const coverSrc = (w: { id: string; coverUrl: string | null; updatedAt?: string | null }) =>
  w.coverUrl ? `/admin/api/works/${w.id}/cover?v=${encodeURIComponent(w.updatedAt ?? "")}` : null;
