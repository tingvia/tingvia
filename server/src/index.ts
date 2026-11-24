import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "./config";
import { createContext, getAccessMode, getServerName } from "./context";
import { createApp } from "./app";

const config = loadConfig();
const ctx = await createContext(config);
const app = createApp(ctx);

const server = Bun.serve({
  port: config.port,
  // 音视频文件可能很大；JSON 接口另有上限（app.ts）
  maxRequestBodySize: 64 * 1024 ** 3,
  idleTimeout: 120,
  fetch: (req, server) => app.fetch(req, { server }),
});

console.log(`[tingvia] ${getServerName(ctx)} (${ctx.serverId}) 模式=${getAccessMode(ctx)}`);
console.log(`[tingvia] 监听 ${server.url}  管理后台 ${server.url}admin/`);

// 启动成功之后，后台任务（扫描、监听）里漏掉的异常只记日志，不让整个服务退出。
// 不能更早注册：端口被占、数据库升级失败这类启动错误要以非 0 退出，NAS / Docker 才会报错或重启
process.on("unhandledRejection", (err) => console.error("[tingvia] 未处理的异常", err));
process.on("uncaughtException", (err) => console.error("[tingvia] 未捕获的异常", err));

// 启动时增量扫描一次媒体库（后台进行，不挡住服务），之后靠监听 + 定时对账
void ctx.libraries.scanAll();
ctx.libraries.start();

// 上次被强制结束时没写完的上传（admin.ts writeBody 的 *.uploading）：启动时清掉
void removeStaleUploads(config.mediaDir);

// 优雅退出：docker stop / systemctl stop 发 SIGTERM，Ctrl+C 发 SIGINT。
// 不处理的话 Docker 里的 PID 1 会忽略 SIGTERM，等 10 秒后被 SIGKILL；先停止接新请求、停掉监听和定时扫描
let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    console.log(`[tingvia] 收到 ${signal}，正在退出`);
    ctx.libraries.stop();
    // 正在进行的下载 / 播放连接不等：客户端会断点续传
    // SQLite 是 WAL 模式，已提交的事务不怕直接退出
    void server.stop(true).finally(() => process.exit(0));
  });
}

async function removeStaleUploads(dir: string) {
  try {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith(".uploading")) await rm(join(e.parentPath, e.name), { force: true });
    }
  } catch {}
}
