// scripts/fnos-e2e.sh 的浏览器部分：在假飞牛桌面（http://nas:5666）的 iframe 里操作 Tingvia 后台
const { chromium } = require("playwright-core");
const DESK = "http://nas:5666";
const APP = "http://nas:8080";
const PASSWORD = process.env.PASSWORD;
const problems = [];
let failed = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`✔ ${name}`);
  } catch (e) {
    failed++;
    console.log(`✘ ${name}: ${e.message.split("\n")[0]}`);
  }
}
const expect = (ok, msg) => {
  if (!ok) throw new Error(msg);
};

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  const app = page.frameLocator("#app");
  const libs = () => app.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "媒体库" }).click();
  const openPicker = async (f) => {
    await f.locator("[data-testid=new-library]").click();
    await f.locator("[data-testid=browse]").click();
    await f.locator("[data-testid=picker]").waitFor();
  };

  await step("后台允许同一主机的飞牛桌面嵌入（CSP frame-ancestors，没有 X-Frame-Options）", async () => {
    const r = await page.request.get(`${APP}/admin/`);
    const csp = r.headers()["content-security-policy"] ?? "";
    expect(csp.includes("frame-ancestors 'self' http://nas https://nas http://nas:5666") && !csp.includes(":*"), csp);
    expect(!r.headers()["x-frame-options"], "还有 X-Frame-Options");
  });

  await page.goto(DESK);
  await step("在飞牛桌面的 iframe 里登录", async () => {
    await app.locator("input[name=password]").fill(PASSWORD);
    await app.locator("button[type=submit]").click();
    await app.getByRole("button", { name: "新建作品" }).waitFor();
  });

  await step("SDK 连上宿主（penpal 握手）、浏览时列出授权目录和「选择文件夹授权…」", async () => {
    await libs();
    await openPicker(app);
    await app.locator('[data-dir="/vol1/1000/有声书"][data-readable="1"]').waitFor();
    await app.locator("[data-testid=fnos-pick]").waitFor({ timeout: 8000 });
    const log = await page.evaluate(() => window.hostLog);
    expect(log.includes("syn") && log.includes("ack"), JSON.stringify(log));
  });

  await step("飞牛选择框里选「私密」→ 授权并直接加成媒体库", async () => {
    await app.locator("[data-testid=fnos-pick]").click();
    await page.locator("#picker").waitFor();
    expect((await page.locator("#picker-title").textContent()) === "选择给 Tingvia 读取的文件夹", "选择框标题");
    await page.locator('#picker button[data-path="/vol1/1000/私密"]').click();
    await app.locator("[data-testid=add-library]").waitFor({ state: "detached" });
    await app.locator("[data-testid=library]", { hasText: "私密" }).waitFor();
  });

  await step("后端经 Unix Socket 调开放 API：带令牌和 appName", async () => {
    const calls = await (await page.request.get(`${DESK}/calls`)).json();
    const c = calls.find((x) => x.req === "trim.file.getSharedAccessibleFolders");
    expect(c && c.auth === "Bearer test-token" && c.appName === "tingvia", JSON.stringify(calls));
  });

  await step("再浏览时新授权的目录出现在列表里、可读", async () => {
    await openPicker(app);
    await app.locator('[data-dir="/vol1/1000/私密"][data-readable="1"]').waitFor();
  });

  await step("在选择框里取消：对话框还在，没有报错", async () => {
    await app.locator("[data-testid=fnos-pick]").click();
    await page.locator("#cancel").click();
    await page.waitForTimeout(500);
    await app.locator("[data-testid=add-library]").waitFor();
    expect((await app.getByText("Cancelled").count()) === 0, "出现了 Cancelled");
  });

  await step("不是管理员：显示飞牛返回的「仅管理员可进行此操作」", async () => {
    await page.goto(`${DESK}/?nonadmin`);
    await app.getByRole("button", { name: "新建作品" }).waitFor();
    await libs();
    await openPicker(app);
    await app.locator("[data-testid=fnos-pick]").click();
    await app.getByText("仅管理员可进行此操作").waitFor();
  });

  await step("单独的浏览器标签页：没有选择按钮，提示到飞牛桌面里打开", async () => {
    await page.goto(`${APP}/admin/`);
    await page.getByRole("button", { name: "新建作品" }).waitFor();
    await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "媒体库" }).click();
    await openPicker(page);
    await page.locator("[data-testid=grant-help]").click();
    await page.getByText("在飞牛桌面里打开 Tingvia").waitFor();
    expect((await page.locator("[data-testid=fnos-pick]").count()) === 0, "独立页面不该有选择按钮");
  });

  if (problems.length) {
    failed++;
    console.log(`✘ 页面错误：\n${problems.join("\n")}`);
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
