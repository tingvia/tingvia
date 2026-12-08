// 假的飞牛（只给 scripts/fnos-e2e.sh 用）：
//   - 开放 API 的 Unix Socket：POST /api/v1/trimapp，校验 Bearer 令牌，trim.file.getSharedAccessibleFolders 返回已授权目录
//   - 飞牛桌面页面（:5666）：iframe 嵌入 Tingvia 后台（同一主机名、另一个端口，和真飞牛的 iframe 入口一样），
//     按 @trimjs/web-app 的 penpal 协议当宿主：收到 syn 回 synAck，收到 pickSharedFile 调用就弹一个假的选择框，
//     选好后给 tingvia 用户加读权限（chmod，代替真飞牛写 ACL），记进已授权目录，再把路径回给 SDK
// 以 root 运行（要改媒体目录权限）。
import { chmodSync } from "node:fs";

const SOCKET = process.env.FAKE_SOCKET ?? "/run/trim/api.sock";
const TOKEN = process.env.FAKE_TOKEN ?? "test-token";
const APP_PORT = process.env.APP_PORT ?? "8080";
const granted: string[] = [];
const calls: { req: string; auth: string | null; appName: string }[] = [];

Bun.serve({
  unix: SOCKET,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method !== "POST" || url.pathname !== "/api/v1/trimapp") return new Response("not found", { status: 404 });
    const body = (await req.json()) as { reqId?: string; req: string; appName: string };
    calls.push({ req: body.req, auth: req.headers.get("authorization"), appName: body.appName });
    if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ reqId: body.reqId, code: 401, msg: "invalid token", data: null });
    if (body.req === "trim.file.getSharedAccessibleFolders") return Response.json({ reqId: body.reqId, code: 0, msg: "", data: { paths: granted } });
    return Response.json({ reqId: body.reqId, code: 404, msg: "unknown req", data: null });
  },
});
chmodSync(SOCKET, 0o666);

const page = (nonAdmin: boolean) => `<!doctype html><meta charset="utf-8"><title>假飞牛桌面</title>
<style>body{margin:0;font:14px sans-serif}iframe{width:1200px;height:860px;border:0}#picker{display:none;position:fixed;inset:40px auto auto 40px;background:#fff;border:2px solid #333;padding:16px;z-index:9}</style>
<div id="picker"><p id="picker-title"></p><button data-path="/vol1/1000/私密">私密</button> <button data-path="/vol1/1000/课程">课程</button> <button id="cancel">取消</button></div>
<iframe id="app"></iframe>
<script>
const frame = document.getElementById("app");
const appOrigin = "http://" + location.hostname + ":${APP_PORT}";
const NON_ADMIN = ${nonAdmin};
window.hostLog = [];
window.addEventListener("message", (e) => {
  if (e.origin !== appOrigin || !e.data || !e.data.penpal) return;
  const m = e.data;
  window.hostLog.push(m.penpal + (m.methodName ? ":" + m.methodName : ""));
  if (m.penpal === "syn") frame.contentWindow.postMessage({ penpal: "synAck", id: "fake-host", appName: "tingvia", methodNames: ["pickSharedFile"] }, appOrigin);
  if (m.penpal === "call" && m.methodName === "pickSharedFile") {
    const reply = (v) => frame.contentWindow.postMessage({ penpal: "reply", id: m.id, resolution: "fulfilled", returnValue: v }, appOrigin);
    if (NON_ADMIN) return reply({ code: 1, msg: "仅管理员可进行此操作", data: [] });
    const picker = document.getElementById("picker");
    document.getElementById("picker-title").textContent = (m.args[0] && m.args[0].title) || "";
    picker.style.display = "block";
    picker.onclick = async (ev) => {
      const b = ev.target.closest("button"); if (!b) return;
      picker.style.display = "none";
      if (b.id === "cancel") return reply({ code: -1, msg: "Cancelled", data: [] });
      await fetch("/grant", { method: "POST", body: b.dataset.path });
      reply({ code: 0, msg: "", data: [b.dataset.path] });
    };
  }
});
frame.src = appOrigin + "/admin/";
</script>`;

Bun.serve({
  port: 5666,
  hostname: "0.0.0.0",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/") return new Response(page(url.searchParams.has("nonadmin")), { headers: { "content-type": "text/html; charset=utf-8" } });
    if (url.pathname === "/grant" && req.method === "POST") {
      const path = await req.text();
      chmodSync(path, 0o755);
      if (!granted.includes(path)) granted.push(path);
      return new Response("ok");
    }
    if (url.pathname === "/calls") return Response.json(calls);
    return new Response("not found", { status: 404 });
  },
});
console.log("fake fnOS ready");
