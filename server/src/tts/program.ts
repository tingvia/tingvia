import type { Hono } from "hono";
import { WORKER_CONNECT, WORKER_FILES } from "../embedded.js";

// 语音程序（tts-worker）由服务端自己发：后台给的命令先下载脚本，脚本再下载程序包，版本总和服务端一致。
// 都是公开的源码，不用令牌。

/** 后台显示的连接命令 */
export const connectCommand = (url: string, token: string) => `curl -fsSL ${quote(`${url}/tts-worker.sh`)} | sh -s -- --connect ${quote(url)} --token ${token}`;

const quote = (s: string) => (/^[\w.:/-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

/** 程序的指纹：电脑上的和这里不一样时，它会提示重新下载 */
let hash: Promise<string> | null = null;
export const programHash = () => (hash ??= Bun.file(WORKER_FILES["tingvia_tts.py"]!).bytes().then((b) => new Bun.CryptoHasher("sha256").update(b).digest("hex").slice(0, 16)));

let packed: Promise<Uint8Array<ArrayBuffer>> | null = null;
const pack = () =>
  (packed ??= (async () => {
    const parts: Uint8Array[] = [];
    for (const [name, path] of Object.entries(WORKER_FILES)) {
      const data = await Bun.file(path).bytes();
      parts.push(tarHeader(name, data.length), data, new Uint8Array(-data.length & 511));
    }
    return Bun.gzipSync(Buffer.concat([...parts, new Uint8Array(1024)]));
  })());

/** ustar 的文件头，只有普通文件 */
function tarHeader(name: string, size: number): Uint8Array {
  const h = Buffer.alloc(512);
  const octal = (n: number, at: number, length: number) => h.write(n.toString(8).padStart(length - 1, "0"), at);
  h.write(name, 0, 100);
  octal(0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  h.write("        0", 148);
  h.write("ustar\x0000", 257, "latin1");
  h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return h;
}

export function programRoutes(app: Hono) {
  app.get("/tts-worker.sh", async (c) => c.body(await Bun.file(WORKER_CONNECT).text(), 200, { "Content-Type": "text/x-shellscript; charset=utf-8", "Cache-Control": "no-cache" }));
  app.get("/tts-worker.tar.gz", async (c) => c.body(await pack(), 200, { "Content-Type": "application/gzip", "Cache-Control": "no-cache" }));
}
