/**
 * 文件的强 ETag：大小 + 修改时间（毫秒）。只看秒的话，同一秒里换掉的文件会被当成没变，断点续传就会把新旧两个文件拼在一起
 */
const etagOf = (size: number, mtimeMs: number) => `"${size.toString(36)}-${Math.floor(mtimeMs).toString(36)}"`;

/** If-None-Match：* 或列表里有一个对得上（弱比较，W/ 前缀不算差别） */
const noneMatchHit = (header: string, etag: string) => header.trim() === "*" || (header.match(/"[^"]*"/g)?.includes(etag) ?? false);

/** 浏览器手里的版本没变，可以回 304。有 If-None-Match 时不看 If-Modified-Since（RFC 9110 13.2.2） */
function notModified(req: Request, etag: string, mtimeMs: number): boolean {
  const none = req.headers.get("if-none-match");
  if (none != null) return noneMatchHit(none, etag);
  const since = Date.parse(req.headers.get("if-modified-since") ?? "");
  // HTTP 日期只到秒
  return Number.isFinite(since) && Math.floor(mtimeMs / 1000) * 1000 <= since;
}

/**
 * If-Range：客户端手里的那一半还是不是现在这个文件的。对不上就要回整个文件，不能只给后半段。
 * ETag 要强比较：弱 ETag（W/）只说「内容差不多」，字节可能不同，不能用来拼接；日期要和 Last-Modified 完全一样（不是「不早于」）
 */
function rangeStillValid(req: Request, etag: string, lastModified: string): boolean {
  const v = req.headers.get("if-range")?.trim();
  if (!v) return true;
  if (v.startsWith('"')) return v === etag;
  if (v.startsWith("W/")) return false;
  return Date.parse(v) === Date.parse(lastModified);
}

/**
 * 支持 HTTP Range 的文件响应。AVPlayer 拖动进度、断点下载都依赖它。
 * 只处理单区间（bytes=a-b / bytes=a- / bytes=-n），多区间请求退化为整文件。
 *
 * 缓存：浏览器可以存，但每次用之前都要回来问（no-cache），没变就回 304、不重发内容。
 * 这样退出登录、撤销设备之后，鉴权先挡下来（401），缓存里的私有内容就读不出来了；
 * 没用 Clear-Site-Data：它只在 https 下有效，局域网 http 正好用不了。
 * 音视频不受影响：播放中的数据在播放器自己的缓冲里，只有重新打开、拖到没缓冲的地方才多一次很小的校验。
 */
export async function fileResponse(
  req: Request,
  path: string,
  opts: { mime: string; downloadName?: string },
): Promise<Response> {
  const file = Bun.file(path);
  if (!(await file.exists())) return new Response("Not Found", { status: 404 });

  const size = file.size;
  const lastModified = new Date(file.lastModified).toUTCString();
  const etag = etagOf(size, file.lastModified);
  const headers = new Headers({
    "Content-Type": opts.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-cache",
    "Last-Modified": lastModified,
    ETag: etag,
  });
  if (notModified(req, etag, file.lastModified)) {
    headers.delete("Content-Type");
    return new Response(null, { status: 304, headers });
  }
  if (opts.downloadName) {
    headers.set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(opts.downloadName)}`);
  }

  const range = req.headers.get("range");
  const match = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (match[1] === "" && match[2] === "") || !rangeStillValid(req, etag, lastModified)) {
    headers.set("Content-Length", String(size));
    return new Response(req.method === "HEAD" ? null : file, { status: 200, headers });
  }

  let start: number;
  let end: number;
  if (match[1] === "") {
    // 后缀区间：最后 n 字节
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  }

  if (start >= size || start > end) {
    headers.set("Content-Range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }

  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(req.method === "HEAD" ? null : file.slice(start, end + 1), { status: 206, headers });
}
