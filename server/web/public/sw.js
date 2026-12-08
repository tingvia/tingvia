// 网页收听的 Service Worker：只缓存页面外壳（index.html / index.js / index.css），让装成 PWA 后断网也能打开页面、显示「连不上服务器」。
// 不碰 /api（作品数据、封面、音视频都直接走网络，不缓存媒体），也不碰 /admin。
// 外壳总是先走网络（服务端带 ETag，没变是 304，很快），网络不通才用缓存，所以服务端升级后不会卡在旧版本。
const CACHE = "tingvia-web-shell-v1";
const SHELL = ["/", "/index.js", "/index.css"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/admin")) return;
  // 页面地址（/works/xxx 等）都是同一个 index.html
  const key = req.mode === "navigate" ? "/" : SHELL.includes(url.pathname) ? url.pathname : null;
  if (!key) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(key, copy));
        }
        return res;
      })
      .catch(() => caches.match(key).then((hit) => hit ?? Response.error())),
  );
});
