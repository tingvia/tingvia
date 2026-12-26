import { inflateRawSync } from "node:zlib";

/** 单个条目解压后的上限：正常的一章不到 1 MB，坏文件（压缩炸弹）不能把内存撑爆 */
const MAX_ENTRY = 64 * 1024 * 1024;

/**
 * 最小的 ZIP 读取（只读 EPUB 用）：读中央目录，支持 stored / deflate 两种压缩，不支持加密和 ZIP64。
 * 只读用到的部分：图多的 EPUB 有几百 MB，不能整个读进内存。
 */
export class ZipReader {
  private readonly entries = new Map<string, { method: number; offset: number; compressed: number; size: number }>();

  private constructor(private readonly file: Blob) {}

  static async open(path: string): Promise<ZipReader> {
    const zip = new ZipReader(Bun.file(path));
    await zip.readDirectory(Bun.file(path).size);
    return zip;
  }

  private async bytes(start: number, end: number): Promise<{ buf: Uint8Array; view: DataView }> {
    const buf = new Uint8Array(await this.file.slice(start, end).arrayBuffer());
    return { buf, view: new DataView(buf.buffer, buf.byteOffset, buf.byteLength) };
  }

  private async readDirectory(size: number) {
    // 中央目录结束记录在文件末尾（后面最多跟 64 KB 注释）
    const tailStart = Math.max(0, size - 22 - 0xffff);
    const tail = await this.bytes(tailStart, size);
    let eocd = -1;
    for (let i = tail.buf.length - 22; i >= 0; i--) {
      if (tail.view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("not a zip file");
    const count = tail.view.getUint16(eocd + 10, true);
    const start = tail.view.getUint32(eocd + 16, true);
    if (start === 0xffffffff) throw new Error("zip64 is not supported");
    const { buf, view } = await this.bytes(start, tailStart + eocd);
    const decoder = new TextDecoder();
    let p = 0;
    for (let n = 0; n < count; n++) {
      if (p + 46 > buf.length || view.getUint32(p, true) !== 0x02014b50) throw new Error("broken zip central directory");
      const nameLen = view.getUint16(p + 28, true);
      this.entries.set(decoder.decode(buf.subarray(p + 46, p + 46 + nameLen)), {
        method: view.getUint16(p + 10, true),
        compressed: view.getUint32(p + 20, true),
        size: view.getUint32(p + 24, true),
        offset: view.getUint32(p + 42, true),
      });
      p += 46 + nameLen + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    }
  }

  async text(name: string): Promise<string | null> {
    const e = this.entries.get(name);
    if (!e) return null;
    if (e.size > MAX_ENTRY || e.compressed > MAX_ENTRY) throw new Error(`zip entry too large: ${name}`);
    const { buf, view } = await this.bytes(e.offset, e.offset + 30);
    if (buf.length < 30 || view.getUint32(0, true) !== 0x04034b50) throw new Error(`broken zip entry ${name}`);
    const start = e.offset + 30 + view.getUint16(26, true) + view.getUint16(28, true);
    const data = (await this.bytes(start, start + e.compressed)).buf;
    if (e.method === 0) return new TextDecoder().decode(data);
    if (e.method === 8) return new TextDecoder().decode(inflateRawSync(data, { maxOutputLength: MAX_ENTRY }));
    throw new Error(`unsupported zip compression ${e.method} (${name})`);
  }
}
