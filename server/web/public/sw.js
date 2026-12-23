// 网页收听的 Service Worker：只缓存页面外壳（index.html / index.js / index.css），让装成 PWA 后断网也能打开页面、显示「连不上服务器」。
// 不碰 /api（作品数据、封面、音视频都直接走网络，不缓存媒体），也不碰 /admin。
// 外壳总是先走网络（服务端带 ETag，没变是 304，很快），网络不通、或者等了几秒没响应才用缓存，所以服务端升级后不会卡在旧版本。
const CACHE = "tingvia-web-shell-v1";
const SHELL = ["/", "/index.js", "/index.css"];
/** 网络等这么久还没响应就先用缓存的外壳（出门后家里的地址常常是一直没回音，不是马上报错） */
const TIMEOUT_MS = 3500;
/** 刚超时过：这段时间里其他外壳文件直接用缓存，不用每个再等一遍，也不会新页面配上旧脚本 */
const SLOW_FOR_MS = 10_000;
let slowUntil = 0;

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
  const navigate = req.mode === "navigate";
  const key = navigate ? "/" : SHELL.includes(url.pathname) ? url.pathname : null;
  if (!key) return;

  const cached = () => caches.open(CACHE).then((c) => c.match(key));
  // 超时后不取消：慢慢回来的新版本照样存进缓存，下次打开就是新的。存缓存不挡着响应
  let stored;
  const network = fetch(req).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      stored = caches.open(CACHE).then((c) => c.put(key, copy));
    }
    return res;
  });
  event.waitUntil(network.then(() => stored).catch(() => {}));

  const wait = !navigate && Date.now() < slowUntil ? 0 : TIMEOUT_MS;
  let timer;
  const timeout = new Promise((resolve) => (timer = setTimeout(resolve, wait, null)));
  event.respondWith(
    Promise.race([network.catch(() => null), timeout]).then(async (res) => {
      clearTimeout(timer);
      if (res) {
        if (navigate) slowUntil = 0;
        return res;
      }
      const hit = await cached();
      if (hit) {
        if (navigate) slowUntil = Date.now() + SLOW_FOR_MS;
        return hit;
      }
      // 没有缓存：只能接着等网络
      return network.catch(() => Response.error());
    }),
  );
});
