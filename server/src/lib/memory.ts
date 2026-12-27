import { readFileSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";

/** 容器限了内存时，限额写在这里：cgroup v2、v1。没限的分别是 "max" 和一个极大的数 */
const LIMIT_FILES = ["memory.max", "memory/memory.limit_in_bytes"];

/** 能用多少内存（字节）：整机的，或者容器的限额，取小的那个 */
export function memoryLimit(total = totalmem(), cgroup = "/sys/fs/cgroup"): number {
  let limit = total;
  for (const f of LIMIT_FILES) {
    try {
      const n = Number(readFileSync(join(cgroup, f), "utf8").trim());
      if (n > 0) limit = Math.min(limit, n);
    } catch {
      // 不是 Linux、不在容器里，或者是另一版 cgroup
    }
  }
  return limit;
}
