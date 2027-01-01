import { readdirSync, readFileSync, statSync } from "node:fs";

/**
 * 默认媒体库（Docker 镜像的 /media）实际对应哪些目录。
 * 好几个文件夹分别挂到 /media/有声书、/media/课程，而 /media 自己没有挂载时，每个挂载点各是一个媒体库，
 * 不用再写 TINGVIA_LIBRARIES。有挂载点里没有子文件夹（可能是一本书挂一个）或读不了时不拆，照旧用整个目录。
 */
export function defaultLibraryPaths(path: string, mountinfo = readMountinfo()): string[] {
  const mounts = [...new Set(mountPoints(mountinfo))].filter((m) => m === path || m.startsWith(`${path}/`)).sort();
  if (mounts.length === 0 || mounts.includes(path)) return [path];
  // 挂载点里面又有挂载的，只算外面那个
  const top = mounts.filter((m) => !mounts.some((o) => m.startsWith(`${o}/`)));
  return top.every(hasFolder) ? top : [path];
}

/** mountinfo 第 5 列是挂载点，空格等写成 \040 这样的八进制 */
function mountPoints(mountinfo: string): string[] {
  return mountinfo
    .split("\n")
    .map((line) => line.split(" ")[4])
    .filter((m): m is string => !!m)
    .map((m) => m.replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8))));
}

function readMountinfo(): string {
  try {
    return readFileSync("/proc/self/mountinfo", "utf8");
  } catch {
    return ""; // 不是 Linux
  }
}

function hasFolder(dir: string): boolean {
  try {
    return readdirSync(dir).some((name) => !name.startsWith(".") && !name.startsWith("@") && !name.startsWith("#") && isFolder(`${dir}/${name}`));
  } catch {
    return false;
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
