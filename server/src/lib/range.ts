/**
 * 支持 HTTP Range 的文件响应。AVPlayer 拖动进度、断点下载都依赖它。
 * 只处理单区间（bytes=a-b / bytes=a- / bytes=-n），多区间请求退化为整文件。
 */
export async function fileResponse(
  req: Request,
  path: string,
  opts: { mime: string; downloadName?: string },
): Promise<Response> {
  const file = Bun.file(path);
  if (!(await file.exists())) return new Response("Not Found", { status: 404 });

  const size = file.size;
  const headers = new Headers({
    "Content-Type": opts.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    "Last-Modified": new Date(file.lastModified).toUTCString(),
  });
  if (opts.downloadName) {
    headers.set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(opts.downloadName)}`);
  }

  const range = req.headers.get("range");
  const match = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (match[1] === "" && match[2] === "")) {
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
