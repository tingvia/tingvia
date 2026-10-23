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
