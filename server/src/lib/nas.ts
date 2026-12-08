import { accessSync, constants, existsSync, opendirSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { NasKind } from "../config";

/** 目录选择器的一项：readable = 服务进程能不能打开它（NAS 套件以自己的系统用户运行，没授权的共享文件夹打不开） */
export type DirEntry = { name: string; path: string; readable: boolean };

export function canRead(path: string): boolean {
  try {
    accessSync(path, constants.R_OK | constants.X_OK);
    opendirSync(path).closeSync();
    return true;
  } catch {
    return false;
  }
}

const listDirs = (path: string): string[] => {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.isSymbolicLink())
      .map((d) => d.name);
  } catch {
    return [];
  }
};

const byName = (a: DirEntry, b: DirEntry) => a.name.localeCompare(b.name, "zh-Hans", { numeric: true });

/**
 * 群晖：共享文件夹都在 /volumeN/ 下一层。@ 开头的是系统目录（@appstore、@eaDir…），#recycle 是回收站。
 * 共享文件夹名在不同存储卷上不会重复，多个存储卷时名字后面不用再注明卷。
 */
export function synologyShares(root = "/"): DirEntry[] {
  const volumes = listDirs(root).filter((n) => /^volume\d+$/.test(n)).sort((a, b) => Number(a.slice(6)) - Number(b.slice(6)));
  const out: DirEntry[] = [];
  for (const v of volumes) {
    for (const name of listDirs(join(root, v))) {
      if (name.startsWith("@") || name.startsWith("#") || name.startsWith(".") || name === "lost+found") continue;
      const path = join(root, v, name);
      out.push({ name, path, readable: canRead(path) });
    }
  }
  return out.sort(byName);
}

/** 选择器的起点：NAS 上列出共享文件夹（含没授权的，方便提示去授权）；其他环境返回 null，从根目录浏览 */
export async function nasPlaces(nas: NasKind | null, env: Record<string, string | undefined> = process.env): Promise<DirEntry[] | null> {
  if (nas === "synology") return synologyShares();
  if (nas === "fnos") return fnosPlaces(env, await fnosSharedFolders(env));
  return null;
}

/** 飞牛开放 API：后端经 Unix Socket 调用，令牌是系统启动 cmd/main 时注入的 TRIM_API_TOKEN（docs/deploy-nas.md） */
export const FNOS_API_SOCKET = "/var/run/trim_open_gateway_apiscope.socket";

/**
 * 管理员在 Tingvia 后台里用飞牛的文件夹选择框（pickSharedFile）授权的目录。fnOS 1.2.0401 起才有；
 * 旧系统、没有令牌、接口出错都返回空，退回只用「应用设置 → 授权目录」的结果
 */
export async function fnosSharedFolders(env: Record<string, string | undefined> = process.env): Promise<string[]> {
  const token = env.TRIM_API_TOKEN;
  const socket = env.TINGVIA_FNOS_API_SOCKET || FNOS_API_SOCKET;
  if (!token || !existsSync(socket)) return [];
  try {
    const res = await fetch("http://localhost/api/v1/trimapp", {
      unix: socket,
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reqId: String(Date.now()), req: "trim.file.getSharedAccessibleFolders", appName: env.TRIM_APPNAME || "tingvia", data: {} }),
      signal: AbortSignal.timeout(3000),
    });
    const body = (await res.json()) as { code?: number; data?: { paths?: unknown } };
    if (body.code !== 0 || !Array.isArray(body.data?.paths)) return [];
    return body.data.paths.filter((p): p is string => typeof p === "string");
  } catch {
    return [];
  }
}

/**
 * 飞牛：用户在「应用设置 → 授权目录」里授权的文件夹。系统通过 TRIM_DATA_ACCESSIBLE_PATHS（冒号分隔）告诉套件脚本，
 * 但运行中的进程拿不到新值，所以 cmd/main 和 cmd/config_callback 把它写进 TINGVIA_NAS_PATHS_FILE（一行一个），这里每次现读。
 * 授权了「禁止访问」或子目录权限不够的，readable 为 false。
 */
export function fnosPlaces(env: Record<string, string | undefined>, extra: string[] = []): DirEntry[] {
  let paths: string[];
  const file = env.TINGVIA_NAS_PATHS_FILE;
  try {
    paths = file ? readFileSync(file, "utf8").split("\n") : (env.TRIM_DATA_ACCESSIBLE_PATHS ?? "").split(":");
  } catch {
    paths = (env.TRIM_DATA_ACCESSIBLE_PATHS ?? "").split(":");
  }
  const seen = new Set<string>();
  return [...paths, ...extra]
    .map((p) => p.trim())
    .filter((p) => p.startsWith("/") && !seen.has(p) && seen.add(p))
    .map((path) => ({ name: basename(path), path, readable: canRead(path) }))
    .sort(byName);
}
