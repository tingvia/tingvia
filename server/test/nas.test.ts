import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createContext } from "../src/context";
import { createApp, nasDesktopAncestors, nasDesktopPortsNow } from "../src/app";
import { fnosPlaces, fnosSharedFolders, synologyShares } from "../src/lib/nas";

// NAS 套件的目录授权：群晖安装向导选的共享文件夹、飞牛「授权目录」新加的文件夹自动成为媒体库；
// 后台目录选择器从共享文件夹 / 授权目录开始，标出没授权的（docs/deploy-nas.md）

const PASSWORD = "test-password-123";
const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) {
    try {
      chmodSync(join(d, "volume1", "私密"), 0o755);
    } catch {}
    rmSync(d, { recursive: true, force: true });
  }
});
// root 能读任何目录，「未授权」的断言只在普通用户下成立
const isRoot = process.getuid?.() === 0;

describe("pending-libraries", () => {
  test("启动时把安装向导选的目录加成媒体库，然后删掉文件；已存在的、读不到的跳过", async () => {
    const data = tmp("tingvia-nas-data-");
    const media = tmp("tingvia-nas-media-");
    mkdirSync(join(media, "有声书"));
    writeFileSync(join(data, "pending-libraries"), `${join(media, "有声书")}\n\n相对路径\n${join(media, "不存在")}\n${join(media, "有声书")}\n`);
    const logs: string[] = [];
    const ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: data, TINGVIA_ADMIN_PASSWORD: PASSWORD }), (m) => logs.push(m));
    expect(ctx.libraries.list().map((l) => l.path)).toEqual([join(media, "有声书")]);
    expect(existsSync(join(data, "pending-libraries"))).toBe(false);
    expect(logs.some((l) => l.includes("不存在"))).toBe(true);

    // 后台删掉之后不会再被加回来；运行中新写的 pending 由 importPending 加上
    ctx.libraries.remove(ctx.libraries.list()[0]!.id);
    mkdirSync(join(media, "课程"));
    writeFileSync(join(data, "pending-libraries"), `${join(media, "课程")}\n`);
    ctx.libraries.importPending(join(data, "pending-libraries"));
    expect(ctx.libraries.list().map((l) => l.path)).toEqual([join(media, "课程")]);
  });
});

describe("共享文件夹", () => {
  test("群晖：列出 /volumeN 下的共享文件夹，跳过 @ 和 # 开头的系统目录，标出读不到的", () => {
    const root = tmp("tingvia-syno-");
    for (const p of ["volume1/有声书", "volume1/@appstore", "volume1/#recycle", "volume1/私密", "volume2/video", "volumeX/不算", "other/x"]) mkdirSync(join(root, p), { recursive: true });
    chmodSync(join(root, "volume1", "私密"), 0o000);
    const shares = synologyShares(root);
    expect(shares.map((s) => s.name)).toEqual(["video", "私密", "有声书"].sort((a, b) => a.localeCompare(b, "zh-Hans", { numeric: true })));
    expect(shares.find((s) => s.name === "有声书")).toEqual({ name: "有声书", path: join(root, "volume1", "有声书"), readable: true });
    if (!isRoot) expect(shares.find((s) => s.name === "私密")!.readable).toBe(false);
  });

  test("飞牛：授权目录优先读脚本写的文件，没有就用环境变量（冒号分隔）", () => {
    const root = tmp("tingvia-fnos-");
    mkdirSync(join(root, "Music"));
    const file = join(root, "accessible-paths");
    writeFileSync(file, `${join(root, "Music")}\n${join(root, "Gone")}\n\n${join(root, "Music")}\n`);
    expect(fnosPlaces({ TINGVIA_NAS_PATHS_FILE: file })).toEqual([
      { name: "Gone", path: join(root, "Gone"), readable: false },
      { name: "Music", path: join(root, "Music"), readable: true },
    ]);
    expect(fnosPlaces({ TINGVIA_NAS_PATHS_FILE: join(root, "没有"), TRIM_DATA_ACCESSIBLE_PATHS: `${join(root, "Music")}:` }).map((p) => p.name)).toEqual(["Music"]);
    expect(fnosPlaces({})).toEqual([]);
  });

  test("/admin/api/fs/places：不在 NAS 套件里 places 为 null；/fs 每项带 readable", async () => {
    const data = tmp("tingvia-nas-api-");
    const ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: data, TINGVIA_ADMIN_PASSWORD: PASSWORD }), () => {});
    const app = createApp(ctx);
    const login = await app.request("http://tingvia.test/admin/api/login", { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
    const headers = { cookie: login.headers.get("set-cookie")!.split(";")[0]!, "x-tingvia-admin": "1" };
    const places: any = await (await app.request("http://tingvia.test/admin/api/fs/places", { headers })).json();
    expect(places).toEqual({ nas: null, places: null });
    const fs: any = await (await app.request(`http://tingvia.test/admin/api/fs?path=${encodeURIComponent(data)}`, { headers })).json();
    expect(fs.dirs.every((d: any) => typeof d.readable === "boolean")).toBe(true);
  });

  test("TINGVIA_NAS 只认 synology / fnos", () => {
    expect(loadConfig({ TINGVIA_NAS: "synology" }).nas).toBe("synology");
    expect(loadConfig({ TINGVIA_NAS: "fnos" }).nas).toBe("fnos");
    expect(loadConfig({ TINGVIA_NAS: "qnap" }).nas).toBe(null);
  });
});

describe("飞牛文件夹选择框", () => {
  test("飞牛「应用设置」里填的桌面端口：每次现读，加在默认端口后面", () => {
    const d = mkdtempSync(join(tmpdir(), "tingvia-desktop-ports-"));
    try {
      const file = join(d, "desktop-ports");
      const config = { nasDesktopPorts: [5666, 5667], nasDesktopPortsFile: file };
      expect(nasDesktopPortsNow(config)).toEqual([5666, 5667]);
      writeFileSync(file, "15666\n");
      expect(nasDesktopPortsNow(config)).toEqual([5666, 5667, 15666]);
      writeFileSync(file, "garbage\n");
      expect(nasDesktopPortsNow(config)).toEqual([5666, 5667]);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("frame-ancestors 只放行同一主机名上飞牛桌面的端口", () => {
    expect(nasDesktopAncestors("192.168.1.5:8080")).toBe(
      "http://192.168.1.5 https://192.168.1.5 http://192.168.1.5:5666 https://192.168.1.5:5666 http://192.168.1.5:5667 https://192.168.1.5:5667",
    );
    expect(nasDesktopAncestors("NAS.local", [9000])).toBe("http://nas.local https://nas.local http://nas.local:9000 https://nas.local:9000");
    expect(nasDesktopAncestors("[fd00::5]:8080", [5666])).toBe("http://[fd00::5] https://[fd00::5] http://[fd00::5]:5666 https://[fd00::5]:5666");
    expect(nasDesktopAncestors("nas:8080")).not.toContain(":*");
    expect(nasDesktopAncestors("evil.com; script-src *")).toBe(null);
    expect(nasDesktopAncestors(undefined)).toBe(null);
  });

  test("开放 API：经 Unix Socket 带令牌查询，出错时返回空", async () => {
    const dir = tmp("tingvia-fnos-api-");
    const socket = join(dir, "api.sock");
    let seen: any = null;
    const server = Bun.serve({
      unix: socket,
      async fetch(req) {
        seen = { auth: req.headers.get("authorization"), body: await req.json() };
        return Response.json({ code: 0, msg: "", data: { paths: ["/vol1/1000/Music", 3] } });
      },
    });
    try {
      expect(await fnosSharedFolders({ TRIM_API_TOKEN: "t1", TINGVIA_FNOS_API_SOCKET: socket })).toEqual(["/vol1/1000/Music"]);
      expect(seen.auth).toBe("Bearer t1");
      expect(seen.body).toMatchObject({ req: "trim.file.getSharedAccessibleFolders", appName: "tingvia" });
      expect(await fnosSharedFolders({ TINGVIA_FNOS_API_SOCKET: socket })).toEqual([]);
      expect(await fnosSharedFolders({ TRIM_API_TOKEN: "t1", TINGVIA_FNOS_API_SOCKET: join(dir, "没有.sock") })).toEqual([]);
    } finally {
      server.stop(true);
    }
  });

  test("POST /libraries/import：加成媒体库，已有的跳过，读不到的报错；飞牛上后台可被同主机嵌入", async () => {
    const data = tmp("tingvia-import-");
    const media = tmp("tingvia-import-media-");
    mkdirSync(join(media, "A"));
    const ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: data, TINGVIA_ADMIN_PASSWORD: PASSWORD, TINGVIA_NAS: "fnos" }), () => {});
    const app = createApp(ctx);
    const login = await app.request("http://nas:8080/admin/api/login", { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
    const headers = { cookie: login.headers.get("set-cookie")!.split(";")[0]!, "x-tingvia-admin": "1", "content-type": "application/json" };
    const post = (paths: unknown) => app.request("http://nas:8080/admin/api/libraries/import", { method: "POST", headers, body: JSON.stringify({ paths }) });
    const r1 = await post([join(media, "A"), join(media, "没有")]);
    expect(r1.status).toBe(201);
    const b1: any = await r1.json();
    expect(b1.added.map((l: any) => l.path)).toEqual([join(media, "A")]);
    expect(b1.errors).toHaveLength(1);
    expect(b1.existing).toEqual([]);
    // 都已经是媒体库：200，existing 里列出来，后台据此提示
    const b2: any = await (await post([join(media, "A")])).json();
    expect(b2).toEqual({ added: [], errors: [], existing: [join(media, "A")] });
    expect((await post([])).status).toBe(400);
    // 全部失败：400，error.message 带上每个目录的原因（后台直接显示它），明细仍在 errors 里
    const r3 = await post([join(media, "没有"), "relative/path"]);
    expect(r3.status).toBe(400);
    const b3: any = await r3.json();
    expect(b3.errors).toHaveLength(2);
    expect(b3.error.code).toBe("invalid_request");
    expect(b3.error.message).toContain(join(media, "没有"));
    expect(b3.error.message).toContain("relative/path: An absolute path is required");
    const zh: any = await (await app.request("http://nas:8080/admin/api/libraries/import", { method: "POST", headers: { ...headers, "accept-language": "zh-CN" }, body: JSON.stringify({ paths: ["relative/path"] }) })).json();
    expect(zh.error.message).toBe("relative/path：需要绝对路径");
    const page = await app.request("http://nas:8080/admin/", { headers: { host: "nas:8080" } });
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'self' http://nas https://nas http://nas:5666");
    expect(page.headers.get("x-frame-options")).toBe(null);
  });
});
