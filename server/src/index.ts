import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { defaultHome, loadConfig } from "./config";
import { applyPasswordResetFile, createContext, getAccessMode, getServerName, setAdminPassword, SERVER_VERSION } from "./context";
import { createApp } from "./app";
import { lanFallbackUrls, lanIPv4 } from "./lib/lan";
import { failureOf, readCommands, sendEvent } from "./lib/managed";
import { holdFor, isBusy, jobRunning, MediaTraffic } from "./lib/managed-busy";
import { startChangeCleanup } from "./routes/agents";
import { ASR_ARG, runRecognizer } from "./follow/engine";
import { ENGINE_ARG, runEngine } from "./tts/engine";
import { ensureFirewallRule } from "./lib/windows-firewall";

// 「生成有声版」的内置语音：服务端把自己再启动一次，只跑合成，不碰数据库和端口（tts/engine.ts）
const engineArg = process.argv.indexOf(ENGINE_ARG);
if (engineArg > 0) await runEngine(process.argv.slice(engineArg + 1));
const asrArg = process.argv.indexOf(ASR_ARG);
if (asrArg > 0) await runRecognizer(process.argv.slice(asrArg + 1));

// Windows 小程序托管（见 lib/managed.ts）：先等它的第一行，再碰数据和端口
const commands = process.env.TINGVIA_MANAGED === "1" ? readCommands(Bun.stdin.stream()) : null;

const traffic = commands && new MediaTraffic();

// Windows 上双击 exe 运行（不是 bun 直接跑）：启动后自动打开管理后台；启动失败时窗口先别关，让人看到报错
const windowsApp = !commands && process.platform === "win32" && defaultHome() !== ".";

async function start() {
  const config = loadConfig();
  let password: string | undefined;
  if (commands) {
    const { value: first } = await commands.next();
    if (first?.cmd !== "start") process.exit(0);
    password = first.adminPassword;
    if (password) config.adminPassword = password;
  }
  const ctx = await createContext(config);
  if (password) await setAdminPassword(ctx.db, password);
  const app = createApp(ctx);
  // 第一次监听之前先放行防火墙，免得 Windows 自己弹窗（见 windows-firewall.ts）
  if (windowsApp && process.env.TINGVIA_FIREWALL !== "0") await ensureFirewallRule();
  const server = Bun.serve({
    // 不指定 hostname 时 Bun 监听 0.0.0.0（所有网卡），局域网里的设备可以直接连
    port: config.port,
    // 音视频文件可能很大；JSON 接口另有上限（app.ts）
    maxRequestBodySize: 64 * 1024 ** 3,
    idleTimeout: 120,
    fetch: (req, server) => (traffic ? traffic.track(req, () => app.fetch(req, { server }), () => holdFor(ctx.db, req.url)) : app.fetch(req, { server })),
  });
  return { config, ctx, server };
}

let started: Awaited<ReturnType<typeof start>>;
try {
  started = await start();
} catch (err) {
  if (commands) {
    console.error("[tingvia] Failed to start:", err);
    sendEvent(failureOf(err));
    process.exit(1);
  }
  if (!windowsApp) throw err;
  console.error("[tingvia] Failed to start:", err instanceof Error ? err.message : err);
  console.error("[tingvia] If the port is in use, set the PORT environment variable to use another one. Press Enter to close this window");
  for await (const _ of console) break;
  process.exit(1);
}
const { config, ctx, server } = started;

console.log(`[tingvia] ${getServerName(ctx)} (${ctx.serverId}) access=${getAccessMode(ctx)}`);
console.log(`[tingvia] Listening on ${server.url}  admin ${server.url}admin/`);
if (windowsApp) {
  for (const url of lanAddresses(server.port)) console.log(`[tingvia] On your network: ${url}`);
  console.log(`[tingvia] Data directory ${config.dataDir}`);
  console.log("[tingvia] Closing this window stops the server");
  if (process.env.TINGVIA_OPEN_BROWSER !== "0")
    Bun.spawn(["cmd", "/c", "start", "", `http://localhost:${server.port}/admin/`], { stdio: ["ignore", "ignore", "ignore"] });
}

// 启动成功之后，后台任务（扫描、监听）里漏掉的异常只记日志，不让整个服务退出。
// 不能更早注册：端口被占、数据库升级失败这类启动错误要以非 0 退出，NAS / Docker 才会报错或重启
process.on("unhandledRejection", (err) => console.error("[tingvia] Unhandled rejection", err));
process.on("uncaughtException", (err) => console.error("[tingvia] Uncaught exception", err));

// 启动时增量扫描一次媒体库（后台进行，不挡住服务），之后靠监听 + 定时对账
void ctx.libraries.scanAll();
ctx.libraries.start(join(config.dataDir, "pending-libraries"));
// 「生成有声版」：上次没做完的任务从断点继续
ctx.follow.start();
ctx.tts.start();
// Agent 的改动记录留 90 天
startChangeCleanup(ctx);
// 忘记密码：NAS 的「应用设置」/ 升级向导把新密码写进数据目录的 reset-admin-password，运行中也能生效
setInterval(() => void applyPasswordResetFile(ctx.db, config.dataDir), 15_000).unref();

if (commands && traffic) {
  let busy = false;
  let addresses = lanFallbackUrls(config.port);
  sendEvent({ event: "ready", port: config.port, addresses, version: SERVER_VERSION });
  setInterval(() => {
    const now = lanFallbackUrls(config.port);
    if (now.join() !== addresses.join()) sendEvent({ event: "addresses", addresses: (addresses = now) });
    const nowBusy = isBusy({ now: Date.now(), holdUntil: traffic.holdUntil(server.pendingRequests), jobRunning: jobRunning(ctx.db) });
    if (nowBusy !== busy) sendEvent({ event: "busy", busy: (busy = nowBusy) });
  }, 5_000).unref();
  void (async () => {
    for await (const c of commands) {
      if (c.cmd === "stop") break;
      if (c.cmd === "password") sendEvent({ event: "password", ok: await setAdminPassword(ctx.db, c.password) });
    }
    shutdown("Asked to stop");
  })();
}

// 上次被强制结束时没写完的上传（admin.ts writeBody 的 *.uploading）：启动时清掉
void removeStaleUploads(config.mediaDir);

// 优雅退出：docker stop / systemctl stop 发 SIGTERM，Ctrl+C 发 SIGINT。
// 不处理的话 Docker 里的 PID 1 会忽略 SIGTERM，等 10 秒后被 SIGKILL；先停止接新请求、停掉监听和定时扫描
let stopping = false;
function shutdown(why: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[tingvia] ${why}, shutting down`);
  ctx.libraries.stop();
  ctx.follow.stop();
  void ctx.tts.stop();
  // 正在进行的下载 / 播放连接不等：客户端会断点续传
  // SQLite 是 WAL 模式，已提交的事务不怕直接退出
  void server.stop(true).finally(() => process.exit(0));
}
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => shutdown(`Received ${signal}`));

async function removeStaleUploads(dir: string) {
  try {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith(".uploading")) await rm(join(e.parentPath, e.name), { force: true });
    }
  } catch {}
}

/** Windows 窗口里告诉用户手机该连哪个地址 */
function lanAddresses(port: number | undefined) {
  return lanIPv4().map((a) => `http://${a.address}:${port}`);
}
