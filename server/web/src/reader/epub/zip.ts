/**
 * 在浏览器里读 EPUB（ZIP）：先取文件末尾的目录，再按需分段取用到的那几个文件——图多的书有几百 MB，不整本下载。
 * 支持 stored / deflate，不支持加密和 ZIP64，和服务端的 src/tts/zip.ts 一样
 */
export type ReadRange = (start: number, end: number) => Promise<Uint8Array<ArrayBuffer>>;
type Entry = { method: number; offset: number; compressed: number; size: number };

/** 单个文件解压后的上限：正常的一章不到 1 MB，坏文件（压缩炸弹）不能把内存撑爆 */
const MAX_ENTRY = 64 * 1024 * 1024;
/** 中央目录结束记录 22 字节，后面最多跟 64 KB 注释 */
const TAIL = 22 + 0xffff;
/** 读一个文件时顺带多要这么多：本地文件头里的文件名和附加字段长度事先不知道，免得分两次请求 */
const HEADER_SLACK = 1024;

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export class Zip {
  private constructor(
    private readonly read: ReadRange,
    private readonly size: number,
    private readonly entries: Map<string, Entry>,
  ) {}

  static async open(read: ReadRange, size: number): Promise<Zip> {
    const tailStart = Math.max(0, size - TAIL);
    const tail = await read(tailStart, size);
    const v = view(tail);
    let end = tail.length - 22;
    while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new Error("not a zip file");
    const count = v.getUint16(end + 10, true);
    const start = v.getUint32(end + 16, true);
    if (start === 0xffffffff) throw new Error("zip64 is not supported");
    const dir = start >= tailStart ? tail.subarray(start - tailStart, end) : await read(start, tailStart + end);
    const d = view(dir);
    const entries = new Map<string, Entry>();
    const decoder = new TextDecoder();
    for (let p = 0, n = 0; n < count; n++) {
      if (p + 46 > dir.length || d.getUint32(p, true) !== 0x02014b50) throw new Error("broken zip central directory");
      const nameLength = d.getUint16(p + 28, true);
      entries.set(decoder.decode(dir.subarray(p + 46, p + 46 + nameLength)), {
        method: d.getUint16(p + 10, true),
        compressed: d.getUint32(p + 20, true),
        size: d.getUint32(p + 24, true),
        offset: d.getUint32(p + 42, true),
      });
      p += 46 + nameLength + d.getUint16(p + 30, true) + d.getUint16(p + 32, true);
    }
    return new Zip(read, size, entries);
  }

  /** 没有这个文件返回 null */
  async bytes(name: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const e = this.entries.get(name);
    if (!e) return null;
    if (e.size > MAX_ENTRY || e.compressed > MAX_ENTRY) throw new Error(`zip entry too large: ${name}`);
    let buf = await this.read(e.offset, Math.min(this.size, e.offset + 30 + HEADER_SLACK + e.compressed));
    const v = view(buf);
    if (buf.length < 30 || v.getUint32(0, true) !== 0x04034b50) throw new Error(`broken zip entry ${name}`);
    let start = 30 + v.getUint16(26, true) + v.getUint16(28, true);
    if (start + e.compressed > buf.length) {
      buf = await this.read(e.offset + start, e.offset + start + e.compressed);
      start = 0;
    }
    const data = buf.subarray(start, start + e.compressed);
    if (e.method === 0) return data;
    if (e.method !== 8) throw new Error(`unsupported zip compression ${e.method} (${name})`);
    return inflate(data);
  }
}

async function inflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_ENTRY) {
      void reader.cancel();
      throw new Error("zip entry too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}
