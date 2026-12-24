/**
 * 纯文本的编码：BOM（UTF-8 / UTF-16）→ 内容是合法的 UTF-8 → 其他当 GB18030（中文 Windows 存的 GBK）。
 * 和 App 的 MarkdownBook.decode 一致
 */
export function decodeText(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  // TextDecoder 默认去掉开头的 BOM
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030").decode(bytes);
  }
}
