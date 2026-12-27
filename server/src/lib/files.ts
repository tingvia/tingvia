import { open, rename, rm } from "node:fs/promises";

/** 先写到 .tmp，写全了再改名：断电、磁盘满时原来的名字下面要么是旧的，要么是完整的 */
export async function writeWhole(path: string, data: Uint8Array | string): Promise<void> {
  await writeAll(`${path}.tmp`, [data]);
  await rename(`${path}.tmp`, path);
}

/** 一段段写进一个文件。写不进去（磁盘满了）就抛错，半截文件删掉 */
export async function writeAll(path: string, parts: Iterable<Uint8Array | string> | AsyncIterable<Uint8Array | string>): Promise<void> {
  const file = await open(path, "w");
  try {
    for await (const p of parts) {
      const data = typeof p === "string" ? Buffer.from(p) : p;
      for (let at = 0; at < data.length; ) {
        const { bytesWritten } = await file.write(data, at, data.length - at);
        if (bytesWritten <= 0) throw new Error("could not write the file");
        at += bytesWritten;
      }
    }
  } catch (e) {
    await file.close();
    await rm(path, { force: true });
    throw e;
  }
  await file.close();
}
