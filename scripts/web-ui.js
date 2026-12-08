// 在无头浏览器里把网页收听点一遍。由 scripts/web-ui.sh 调用：
//   node web-ui.js <服务端地址> <邀请码> <截图目录>
// 选择器尽量用无障碍角色和按钮文字，不依赖样式类名
const { chromium } = require("playwright-core");
const fs = require("fs");
const path = require("path");
const [base, code, shots] = process.argv.slice(2);

function findBrowser() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = path.join(process.env.HOME, "Library/Caches/ms-playwright");
  for (const d of fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse() : []) {
    for (const rel of ["chrome-headless-shell-mac-arm64/chrome-headless-shell", "chrome-headless-shell-linux64/chrome-headless-shell"]) {
      const p = path.join(cache, d, rel);
      if (fs.existsSync(p)) return p;
    }
  }
  return undefined;
}

(async () => {
  const browser = await chromium.launch({ executablePath: findBrowser(), args: ["--autoplay-policy=no-user-gesture-required"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
  const page = await context.newPage();
  const problems = [];
  // 没加入时 /auth/me 的 401、错误邀请码的 403 是预期内的；模拟断网的步骤里请求失败、503 也是
  let offline = false;
  page.on("console", (m) => m.type() === "error" && !/status of 40[13]/.test(m.text()) && !(offline && /net::ERR_|status of 503/.test(m.text())) && problems.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  const step = async (name, fn) => {
    try { await fn(); console.log(`✔ ${name}`); }
    catch (e) { console.log(`✘ ${name}: ${e.message.split("\n")[0]}`); problems.push(name); await page.screenshot({ path: `${shots}/fail-${name}.png` }); }
  };
  const shot = (n) => page.screenshot({ path: `${shots}/web-${n}.png`, fullPage: true });
  const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
  const media = () => page.evaluate(() => { const v = document.querySelector("video"); return { t: v.currentTime, paused: v.paused, rate: v.playbackRate, src: v.getAttribute("src") }; });
  const nav = (name) => page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name });

  await step("没加入时打开首页跳到加入页，默认显示扫码登录，可以切到邀请码", async () => {
    await page.goto(base + "/");
    await page.waitForURL(/\/join$/);
    await page.getByRole("img", { name: "登录二维码" }).waitFor();
    await shot("join-scan");
    await page.getByRole("radio", { name: "邀请码" }).click();
    await page.getByRole("textbox", { name: "邀请码" }).waitFor();
    await shot("join");
  });

  await step("扫码登录：App 确认后浏览器自动进入，拿到自己的设备", async () => {
    // 另开一个浏览器，免得影响后面用邀请码加入的步骤；App 那一侧用 Bearer 令牌直接调接口
    const other = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
    try {
      const p2 = await other.newPage();
      const started = p2.waitForResponse((r) => r.url().endsWith("/api/v1/auth/web-login") && r.request().method() === "POST");
      await p2.goto(base + "/join");
      const { id } = await (await started).json();
      await p2.getByRole("img", { name: "登录二维码" }).waitFor();
      const app = await fetch(`${base}/api/v1/auth/join`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, deviceName: "web-ui 手机" }) }).then((r) => r.json());
      const bearer = { authorization: `Bearer ${app.token}`, "content-type": "application/json" };
      const seen = await fetch(`${base}/api/v1/auth/web-login/${id}`, { headers: bearer }).then((r) => r.json());
      expect(seen.browser && /Chrome/.test(seen.browser), `App 看到的浏览器：${JSON.stringify(seen)}`);
      const ok = await fetch(`${base}/api/v1/auth/web-login/${id}`, { method: "POST", headers: bearer, body: JSON.stringify({ approve: true }) });
      expect(ok.status === 204, `确认：${ok.status}`);
      await p2.waitForURL(base + "/", { timeout: 10000 });
      const me = await p2.evaluate(() => fetch("/api/v1/auth/me").then((r) => r.json()));
      expect(/^浏览器/.test(me.device.name) && me.device.id !== app.deviceId, `设备：${JSON.stringify(me.device)}`);
      await fetch(`${base}/api/v1/auth/leave`, { method: "POST", headers: bearer });
    } finally {
      await other.close();
    }
  });

  await step("错误的邀请码有提示", async () => {
    await page.getByRole("textbox", { name: "邀请码" }).fill("NOPE-NOPE-NOPE");
    await page.getByRole("button", { name: "加入" }).click();
    await page.getByRole("alert").waitFor();
  });

  await step("打开带邀请码的链接直接加入，令牌只在 HttpOnly Cookie 里", async () => {
    await page.goto(`${base}/join?code=${code}`);
    await page.waitForURL(base + "/");
    const cookies = await context.cookies();
    const c = cookies.find((x) => x.name === "tingvia_web");
    expect(c && c.httpOnly && c.sameSite === "Lax" && c.path === "/api/v1", `Cookie 不对：${JSON.stringify(c)}`);
    expect(await page.evaluate(() => document.cookie) === "", "页面脚本读到了 Cookie");
    const me = await page.evaluate(() => fetch("/api/v1/auth/me").then((r) => r.json()));
    expect(/^浏览器/.test(me.device.name), `设备名：${me.device.name}`);
  });

  await step("首页：最近更新", async () => {
    await page.getByRole("heading", { name: "最近更新" }).waitFor();
    await page.getByText("雨夜的灯塔").first().waitFor();
    await shot("home");
  });

  await step("作品列表：筛选、搜索", async () => {
    await nav("作品").click();
    await page.getByText("共 4 部").waitFor();
    await page.getByRole("radio", { name: "课程" }).click();
    expect((await page.locator("main a[href^='/works/']").count()) === 1, "按类型筛选后不是 1 部");
    await page.getByRole("radio", { name: "全部" }).click();
    await page.getByRole("searchbox").fill("灯塔");
    await page.waitForURL(/q=/);
    await page.waitForFunction(() => document.querySelectorAll("main a[href^='/works/']").length === 1);
    await shot("works");
  });

  await step("作品详情、播放、迷你播放条", async () => {
    // 换页动画：点卡片时根元素标上「进下一层」，书封作为共享元素飞到详情页（无头 Chromium 支持视图过渡）
    await page.evaluate(() => {
      window.__motion = [];
      new MutationObserver(() => {
        const m = document.documentElement.dataset.motion;
        if (m) window.__motion.push({ kind: m, hero: document.querySelector("[data-cover-hero] .book")?.style.viewTransitionName ?? "" });
      }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
      // 新画面里的书封名字在 DOM 换好后才设上：过渡结束前再记一次
      document.addEventListener("click", () => setTimeout(() => window.__motion.push({ kind: "late", hero: document.querySelector("[data-cover-hero] .book")?.style.viewTransitionName ?? "" }), 120), { once: true, capture: true });
    });
    await page.locator("main a[href^='/works/']").first().click();
    await page.waitForFunction(() => !document.documentElement.dataset.motion && window.__motion.length >= 2);
    const motion = await page.evaluate(() => window.__motion);
    expect(motion[0]?.kind === "forward", `换页方向不对：${JSON.stringify(motion)}`);
    expect(motion.some((m) => m.hero === "work-cover"), `书封没有作为共享元素：${JSON.stringify(motion)}`);
    await page.getByRole("heading", { name: "雨夜的灯塔" }).waitFor();
    await page.getByRole("button", { name: "播放" }).click();
    await page.waitForFunction(() => document.querySelector("video").currentTime > 1, null, { timeout: 8000 });
    await page.getByRole("button", { name: "停止播放" }).waitFor();
    await shot("work-playing");
  });

  await step("键盘：空格暂停、→ 前进、] 调倍速", async () => {
    await page.locator("main h1").click();
    const before = (await media()).t;
    await page.keyboard.press("ArrowRight");
    expect((await media()).t - before > 25, "→ 没有前进 30 秒");
    await page.keyboard.press("Space");
    await page.waitForFunction(() => document.querySelector("video").paused);
    await page.keyboard.press("]");
    expect((await media()).rate === 1.25, "] 没有调到 1.25×");
    await page.keyboard.press("[");
  });

  await step("播放页：展开、选集切换、睡眠定时", async () => {
    await page.getByRole("button", { name: "展开播放页" }).first().click();
    const dialog = page.getByRole("dialog", { name: "播放页" });
    await dialog.getByRole("button", { name: /第二章 守夜人/ }).click();
    await page.waitForFunction(() => document.querySelector("video").currentTime > 0.5, null, { timeout: 8000 });
    await dialog.getByTitle("睡眠定时").click();
    await dialog.getByRole("menuitemradio", { name: "15 分钟后停止" }).click();
    await dialog.getByText("还剩 15 分钟").waitFor({ state: "attached" });
    await dialog.getByTitle("倍速").click();
    await dialog.getByRole("menuitemradio", { name: "1.5×" }).click();
    expect((await media()).rate === 1.5, "倍速菜单没有调到 1.5×");
    await dialog.getByTitle("倍速").click();
    await dialog.getByRole("menuitemradio", { name: "1×", exact: true }).click();
    await shot("player");
    await dialog.getByRole("button", { name: "收起" }).click();
  });

  await step("刷新后播放条和继续收听都还在（本地进度）", async () => {
    await page.keyboard.press("Space");
    await page.waitForTimeout(300);
    await page.goto(base + "/");
    await page.getByRole("heading", { name: "继续收听" }).waitFor();
    await page.getByRole("button", { name: "展开播放页" }).first().waitFor();
    const m = await media();
    expect(m.src && m.paused, "刷新后播放条没恢复，或者自己开始放了");
  });

  await step("播放时连不上服务器：提示重试（不是「格式不支持」），进度不丢，重试后从原来的位置接着放", async () => {
    // 先放几秒再暂停（暂停时存进度），记下位置
    await page.evaluate(() => document.querySelector("video").play());
    await page.waitForFunction(() => document.querySelector("video").currentTime > 2, null, { timeout: 8000 });
    await page.evaluate(() => document.querySelector("video").pause());
    await page.waitForTimeout(300);
    const before = (await media()).t;
    offline = true;
    await page.route("**/api/v1/assets/*/stream", (r) => r.abort("connectionrefused"));
    await page.goto(base + "/");
    await page.getByText("连不上服务器，请检查网络").first().waitFor();
    expect(!(await page.getByText("浏览器放不了这个格式，请在 App 中播放").count()), "断网被当成了格式不支持");
    // 元数据没读到时关页面：进度不能被写成 0
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const saved = await page.evaluate(() => new Promise((resolve) => {
      const req = indexedDB.open("tingvia-web");
      req.onsuccess = () => {
        const all = req.result.transaction("progress", "readonly").objectStore("progress").getAll();
        all.onsuccess = () => resolve(all.result.sort((a, b) => b.updatedAt - a.updatedAt)[0]?.position ?? -1);
      };
    }));
    expect(Math.abs(saved - before) < 1, `断网时关页面存下的位置是 ${saved}，原来是 ${before}`);
    await page.unroute("**/api/v1/assets/*/stream");
    await page.getByRole("button", { name: "重试" }).first().click();
    await page.waitForFunction((t) => { const v = document.querySelector("video"); return !v.paused && v.currentTime >= t - 0.5; }, before, { timeout: 8000 });
    await page.keyboard.press("Space");
    await page.waitForFunction(() => document.querySelector("video").paused);
    offline = false;
  });

  await step("拉不到数据：作品列表、启动时显示连不上和重试，不一直转圈、不跳加入页", async () => {
    offline = true;
    await page.route("**/api/v1/works?*", (r) => r.abort("connectionrefused"));
    await page.goto(base + "/works");
    await page.getByRole("alert").getByText("连不上服务器，请检查网络").waitFor();
    await page.unroute("**/api/v1/works?*");
    await page.getByRole("alert").getByRole("button", { name: "重试" }).click();
    await page.getByText("共 4 部").waitFor();
    await page.route("**/api/v1/auth/me", (r) => r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "服务暂时不可用" } }) }));
    await page.goto(base + "/");
    await page.getByRole("alert").getByText("服务暂时不可用").waitFor();
    expect(!/\/join/.test(page.url()), `跳到了 ${page.url()}`);
    await page.unroute("**/api/v1/auth/me");
    await page.getByRole("alert").getByRole("button", { name: "重试" }).click();
    await page.getByRole("heading", { name: "最近更新" }).waitFor();
    offline = false;
  });

  await step("视频：点播放就打开视频页，开播后自动全屏", async () => {
    await nav("作品").click();
    await page.locator("main").getByRole("link", { name: /示例剧集/ }).first().click();
    await page.getByRole("heading", { name: "示例剧集" }).waitFor();
    await page.locator("main").getByRole("button", { name: "播放" }).first().click();
    const dialog = page.getByRole("dialog", { name: "播放页" });
    await dialog.waitFor();
    await page.waitForFunction(() => document.querySelector("video").currentTime > 0.5, null, { timeout: 8000 });
    expect(await page.evaluate(() => !document.querySelector("video").controls), "用了浏览器自带的视频控件");
    // 开播 2.5 秒后自动全屏：浏览器全屏或退回影院模式
    await page.waitForSelector("[data-screen=native], [data-screen=theater]", { timeout: 8000 });
    await shot("video-fullscreen");
  });

  await step("视频：画面上横着拖进度，越往上越精细", async () => {
    const box = () => page.evaluate(() => { const r = document.querySelector("[data-screen]").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, vh: innerHeight }; });
    const b = await box();
    const drag = async (fromY, toY, dx, check) => {
      const t0 = (await media()).t;
      const x = b.x + b.w * 0.2;
      await page.mouse.move(x, fromY);
      await page.mouse.down();
      await page.mouse.move(x + 12, fromY, { steps: 2 });
      if (toY !== fromY) await page.mouse.move(x + 12, toY, { steps: 6 });
      await page.mouse.move(x + 12 + dx, toY, { steps: 10 });
      // 拖动提示框不写档位名（只有四格），按 data-scrub-tier 认档位：0 快速 … 3 精细
      await page.locator(`[data-scrub-tier="${check}"]`).waitFor();
      if (check === 3) await shot("video-scrub");
      await page.mouse.up();
      await page.waitForTimeout(300);
      return (await media()).t - t0;
    };
    // 靠近底部：快速，整宽 = 整段 300 秒；200 像素 ≈ 300 × 212 / 宽度
    const fast = await drag(b.vh * 0.85, b.vh * 0.85, 200, 0);
    const expectFast = (300 * 212) / b.w;
    expect(Math.abs(fast - expectFast) < 6, `快速拖动前进了 ${fast.toFixed(1)} 秒，应约 ${expectFast.toFixed(1)}`);
    // 往上移到顶部：精细，每像素 0.05 秒（下限），竖着移动不改变进度
    const fine = await drag(b.vh * 0.85, b.vh * 0.1, 200, 3);
    expect(fine > 0 && fine < 14, `精细拖动前进了 ${fine.toFixed(1)} 秒，应约 10.6`);
  });

  await step("视频：双击右半边快进，按钮退出全屏，F 键再进", async () => {
    const b = await page.evaluate(() => { const r = document.querySelector("[data-screen]").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    const t0 = (await media()).t;
    await page.mouse.dblclick(b.x + b.w * 0.85, b.y + b.h * 0.4);
    await page.getByText("前进 30 秒").first().waitFor();
    await page.waitForTimeout(400);
    const d = (await media()).t - t0;
    expect(d > 25 && d < 40, `双击右边前进了 ${d.toFixed(1)} 秒`);
    await page.mouse.move(b.x + b.w * 0.5, b.y + b.h * 0.3);
    await page.getByRole("button", { name: "退出全屏" }).first().click();
    await page.waitForSelector("[data-screen=off]");
    await shot("video-inline");
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("f");
    await page.waitForSelector("[data-screen=native], [data-screen=theater]");
    await page.keyboard.press("f");
    await page.waitForSelector("[data-screen=off]");
    await page.getByRole("dialog", { name: "播放页" }).getByRole("button", { name: "停止播放" }).click();
  });

  await step("浏览器放不了的格式：提示去 App、给下载链接", async () => {
    await nav("作品").click();
    await page.locator("main").getByRole("link", { name: /示例课程/ }).first().click();
    await page.getByText("浏览器放不了这个格式，请在 App 中播放").waitFor();
    await page.locator("main li").getByRole("link", { name: "下载" }).waitFor();
  });

  await step("Markdown 讲义：排版，原始 HTML 不执行", async () => {
    await page.getByRole("link", { name: /notes\.md/ }).click();
    await page.getByRole("heading", { name: "第一课讲义" }).waitFor();
    expect(await page.evaluate(() => window.__pwned !== true && !document.querySelector("article script")), "Markdown 里的 <script> 被当成了标签");
    await shot("read-markdown");
    await page.goBack();
  });

  await step("PDF 讲义：同源 iframe 打开", async () => {
    await page.getByRole("link", { name: /handout\.pdf/ }).click();
    const src = await page.locator("iframe").getAttribute("src");
    expect(/^\/api\/v1\/assets\/[^/]+\/stream$/.test(src), `iframe 地址：${src}`);
    const res = await page.evaluate((u) => fetch(u).then((r) => ({ status: r.status, type: r.headers.get("content-type") })), src);
    expect(res.status === 200 && res.type.startsWith("application/pdf"), JSON.stringify(res));
  });

  await step("电子书章节点标题直接进阅读页", async () => {
    await nav("作品").click();
    await page.locator("main").getByRole("link", { name: /Field Notes/ }).first().click();
    await page.getByRole("link", { name: "Chapter one" }).click();
    await page.getByRole("heading", { name: "第一课讲义" }).waitFor();
  });

  await step("切换到 English", async () => {
    await page.getByRole("radio", { name: "English" }).click();
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Titles" }).waitFor();
    await page.getByRole("link", { name: "Home" }).click();
    await page.getByRole("heading", { name: "Continue listening" }).waitFor();
    await shot("home-en");
    await page.getByRole("radio", { name: "中文" }).click();
  });

  await step("PWA：manifest、Service Worker 文件", async () => {
    const r = await page.evaluate(async () => {
      const m = await fetch("/manifest.webmanifest");
      const s = await fetch("/sw.js");
      return { m: m.headers.get("content-type"), name: (await m.json()).name, s: s.headers.get("content-type") };
    });
    expect(r.m.startsWith("application/manifest+json") && r.name === "Tingvia" && r.s.startsWith("text/javascript"), JSON.stringify(r));
  });

  await step("深色、手机宽度", async () => {
    const p = await context.newPage();
    await p.emulateMedia({ colorScheme: "dark" });
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(base + "/");
    await p.getByText("雨夜的灯塔").first().waitFor();
    await p.screenshot({ path: `${shots}/web-home-dark-mobile.png`, fullPage: true });
    await p.close();
  });

  await step("退出：回到加入页，旧 Cookie 失效", async () => {
    await page.getByRole("button", { name: "退出" }).click();
    await page.waitForURL(/\/join/);
    const status = await page.evaluate(() => fetch("/api/v1/works").then((r) => r.status));
    expect(status === 401, `退出后 /works 返回 ${status}`);
  });

  await browser.close();
  if (problems.length) {
    console.log(`\n${problems.length} 个问题：\n` + problems.join("\n"));
    process.exit(1);
  }
  console.log("\n全部通过");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
