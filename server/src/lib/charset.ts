import { open } from "node:fs/promises";

const SAMPLE_BYTES = 64 * 1024;
/** 文字类、但没有写明编码的类型（text/markdown 自己带着 charset） */
const TEXT_TYPES = new Set(["text/plain", "text/vtt", "application/x-subrip"]);

/**
 * 纯文本的 Content-Type 补上 charset：有 BOM、或内容确实是 UTF-8 才标。
 * 不确定的（中文 Windows 存的 GBK 等）不标，让客户端自己认：标错了浏览器就按错的解码，满屏乱码
 */
export async function withCharset(mime: string, path: string): Promise<string> {
  if (!TEXT_TYPES.has(mime)) return mime;
  const charset = await sniffCharset(path).catch(() => null);
  return charset ? `${mime}; charset=${charset}` : mime;
}

async function sniffCharset(path: string): Promise<string | null> {
  const file = await open(path, "r");
  try {
    const buffer = new Uint8Array(SAMPLE_BYTES);
    const { bytesRead } = await file.read(buffer, 0, SAMPLE_BYTES, 0);
    const complete = bytesRead < SAMPLE_BYTES;
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
    if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return "utf-16";
    try {
      // 没读完时末尾可能切在一个字中间：stream 模式不算错
      new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: !complete });
    } catch {
      return null;
    }
    // 读到的都是 ASCII、后面还有：后面是什么编码不知道
    return complete || bytes.some((b) => b >= 0x80) ? "utf-8" : null;
  } finally {
    await file.close();
  }
}
