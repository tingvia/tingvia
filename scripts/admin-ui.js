// 在无头浏览器里把管理后台完整点一遍。由 scripts/admin-ui.sh 调用：
//   node admin-ui.js <服务端地址> <管理员密码> <测试文件目录> <截图目录> <媒体库目录>
// 选择器尽量用 data-testid、表单 name 和无障碍角色（菜单项、按钮文字），不依赖样式类名
const { chromium } = require("playwright-core");
const fs = require("fs");
const path = require("path");
const [base, password, dir, shots, library] = process.argv.slice(2);

// 优先用 playwright-core 自带版本对应的浏览器，没有就找本机缓存里任意一个 headless shell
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
const exe = findBrowser();

(async () => {
  const browser = await chromium.launch({ executablePath: exe });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  const problems = [];
  // 未登录、错误密码产生的 401 / 403 是预期内的，故意让请求失败时的 500 也是，其余控制台错误都算问题
  let failing = false;
  page.on("console", (m) => m.type() === "error" && !/status of 40[13]/.test(m.text()) && !(failing && /status of 500|net::ERR_/.test(m.text())) && problems.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  // 新后台不再用浏览器自带的 alert / confirm / prompt
  page.on("dialog", async (d) => {
    problems.push(`不该出现浏览器弹窗：${d.type()} ${d.message()}`);
    await d.dismiss();
  });
  const step = async (name, fn) => {
    try { await fn(); console.log(`✔ ${name}`); }
    catch (e) { console.log(`✘ ${name}: ${e.message.split("\n")[0]}`); problems.push(name); await page.screenshot({ path: `${shots}/fail-${name}.png` }); }
  };
  const shot = (n) => page.screenshot({ path: `${shots}/admin-${n}.png`, fullPage: true });

  const nav = (name) => page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name });
  const menu = async (scope, item) => {
    await scope.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  const confirmDialog = () => page.click("[data-confirm]");
  const toast = (text, kind = "ok") => page.waitForSelector(`[data-toast=${kind}]:has-text("${text}")`);
  const episodes = page.locator("[data-testid=episode]");
  /** 展开一集（已经展开就不动） */
  const expand = async (ep) => {
    const btn = ep.locator("[data-testid=ep-toggle]");
    if ((await btn.getAttribute("aria-expanded")) !== "true") await btn.click();
  };
  const titles = () => page.$$eval("[data-testid=ep-title]", (els) => els.map((e) => e.textContent).join());
  const waitTitles = (expected) => page.waitForFunction((t) => [...document.querySelectorAll("[data-testid=ep-title]")].map((e) => e.textContent).join() === t, expected);
  const noOverflow = async (name) => {
    const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (o > 0) throw new Error(`${name}横向溢出 ${o}px`);
  };

  await page.goto(`${base}/admin/`);
  await step("错误密码提示", async () => {
    await page.fill("input[name=password]", "wrong-password");
    await page.click("button[type=submit]");
    await page.waitForSelector("[role=alert]:has-text('密码错误')");
  });
  await step("登录", async () => {
    await page.fill("input[name=password]", password);
    await page.click("button[type=submit]");
    await page.getByRole("button", { name: "新建作品" }).waitFor();
  });
  await shot("1-works-empty");

  await step("新建作品", async () => {
    await page.getByRole("button", { name: "新建作品" }).click();
    await page.fill("[data-testid=new-work-form] input[name=title]", "浏览器测试作品");
    await page.fill("[data-testid=new-work-form] input[name=author]", "测试作者");
    await page.selectOption("[data-testid=new-work-form] select[name=kind]", "course");
    await page.click("[data-testid=new-work-form] button[type=submit]");
    await page.waitForSelector("[data-testid=work-form]");
  });
  await step("编辑元数据并保存", async () => {
    await page.fill("[data-testid=work-form] input[name=subtitle]", "副标题");
    await page.fill("[data-testid=work-form] input[name=tags]", "测试，课程, 示例");
    await page.press("[data-testid=work-form] input[name=tags]", "Enter");
    if ((await page.$$("[data-testid=tag]")).length !== 3) throw new Error("标签没有拆成 3 个");
    await page.fill("[data-testid=work-form] textarea[name=description]", "<b>不应被当作 HTML</b>");
    await page.click("[data-testid=save-work]");
    await toast("已保存");
  });
  await step("卷号不是数字时不保存", async () => {
    await page.fill("[data-testid=work-form] input[name=seriesIndex]", ".");
    await page.click("[data-testid=save-work]");
    await toast("卷号要是数字", "error");
    await page.fill("[data-testid=work-form] input[name=seriesIndex]", "");
  });
  await step("上传封面", async () => {
    await page.setInputFiles("[data-testid=cover-file]", `${dir}/cover.png`);
    await page.waitForSelector("img[src*='/cover?']");
  });
  await step("添加一集并上传资源", async () => {
    await page.getByRole("button", { name: "添加一集" }).click();
    await page.fill("[data-testid=new-episode] input[name=title]", "第一集");
    await page.press("[data-testid=new-episode] input[name=title]", "Enter");
    await episodes.first().waitFor();
    await page.getByRole("button", { name: "完成" }).click();
    await episodes.first().locator("[data-testid=episode-file]").setInputFiles(`${dir}/a1.m4a`);
    await episodes.first().locator("[data-testid=asset]").waitFor();
  });
  await step("批量建集", async () => {
    await page.setInputFiles("[data-testid=bulk-file]", [`${dir}/b2.m4a`, `${dir}/b1.m4a`]);
    await page.waitForFunction(() => document.querySelectorAll("[data-testid=episode]").length === 3 && !document.querySelector("[data-testid=bulk-progress]"), null, { timeout: 15000 });
    if ((await titles()) !== "第一集,b1,b2") throw new Error(`顺序不对：${await titles()}`);
  });
  await step("修改资源用途和进度组", async () => {
    const ep = episodes.nth(1);
    await expand(ep);
    await ep.locator("select[name=role]").selectOption("variant");
    await page.waitForFunction(() => document.querySelectorAll("[data-testid=episode]")[1].querySelector("select[name=role]").value === "variant");
    await ep.locator("input[name=timelineGroup]").fill("g1");
    await ep.locator("input[name=timelineGroup]").press("Tab");
    await page.waitForTimeout(400);
    await page.reload();
    await expand(episodes.nth(1));
    const v = await episodes.nth(1).locator("input[name=timelineGroup]").inputValue();
    if (v !== "g1") throw new Error(`进度组没存上：${v}`);
  });
  await step("排序保存失败时退回原来的顺序", async () => {
    failing = true;
    await page.route("**/episodes/reorder", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":{"code":"internal","message":"模拟失败"}}' }));
    await menu(episodes.nth(2), "上移");
    await toast("模拟失败", "error");
    await waitTitles("第一集,b1,b2");
    await page.unroute("**/episodes/reorder");
    failing = false;
  });
  await step("用菜单调整顺序", async () => {
    await menu(episodes.nth(2), "上移");
    await waitTitles("第一集,b2,b1");
  });
  await step("用键盘拖动排序", async () => {
    await episodes.nth(2).getByRole("button", { name: "拖动排序" }).focus();
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(150);
    await page.keyboard.press("Space");
    await waitTitles("第一集,b1,b2");
    await page.reload();
    await waitTitles("第一集,b1,b2");
  });
  await step("重命名一集", async () => {
    await menu(episodes.first(), "重命名");
    await page.fill("[data-testid=rename-input]", "改名后的第一集");
    await page.press("[data-testid=rename-input]", "Enter");
    await page.waitForFunction(() => document.querySelector("[data-testid=ep-title]").textContent === "改名后的第一集");
  });
  await step("删除资源和一集", async () => {
    const ep = episodes.nth(2);
    await expand(ep);
    await ep.locator("[data-testid=delete-asset]").click();
    await confirmDialog();
    await page.waitForFunction(() => document.querySelectorAll("[data-testid=episode]")[2].querySelectorAll("[data-testid=asset]").length === 0);
    await menu(episodes.nth(2), "删除这一集");
    await confirmDialog();
    await page.waitForFunction(() => document.querySelectorAll("[data-testid=episode]").length === 2);
  });
  await step("简介按文本显示（不注入 HTML）", async () => {
    const v = await page.inputValue("[data-testid=work-form] textarea[name=description]");
    if (v !== "<b>不应被当作 HTML</b>") throw new Error(v);
  });
  await shot("2-work-detail");

  await step("作品列表显示封面和集数", async () => {
    await page.getByRole("link", { name: "全部作品" }).click();
    await page.waitForSelector("[data-testid=work-tile] img");
    const meta = await page.textContent("[data-testid=work-meta]");
    if (!meta.includes("2 集")) throw new Error(meta);
  });
  await shot("3-works");

  await step("生成邀请并显示二维码", async () => {
    await nav("设备与邀请").click();
    await page.fill("[data-testid=invite-form] input[name=label]", "家人");
    await page.click("[data-testid=invite-form] button[type=submit]");
    await page.waitForFunction(() => document.querySelector("[data-testid=invite-qr]")?.naturalWidth > 0);
  });
  await shot("4-access");
  await step("撤销邀请", async () => {
    await page.click("[data-testid=revoke]");
    await page.waitForSelector("[data-testid=invites] :text('已撤销')");
    await page.waitForSelector("[data-testid=invite-qr]", { state: "detached" });
  });

  await step("修改服务器名称", async () => {
    await nav("设置").click();
    await page.fill("[data-testid=settings-form] input[name=name]", "浏览器测试服");
    await page.click("[data-testid=save-settings]");
    await page.waitForSelector("[data-testid=server-name]:has-text('浏览器测试服')");
    // 只改了名称：没设置过的对外地址不能被固化成这次打开后台用的地址
    const saved = await page.evaluate(() => fetch("/admin/api/settings", { headers: { "x-tingvia-admin": "1" } }).then((r) => r.json()));
    if (saved.publicUrlSaved !== "") throw new Error(`对外地址被存成了 ${saved.publicUrlSaved}`);
    const placeholder = await page.getAttribute("[data-testid=settings-form] input[name=publicUrl]", "placeholder");
    // 测试用 127.0.0.1 打开后台：电脑有局域网地址时占位文字（和二维码）用它，手机才连得上；没有时才是这次请求的地址
    const hasLan = saved.lanSuggestions.some((u) => /^http:\/\/\d+\./.test(u));
    const ok = hasLan ? saved.lanSuggestions.includes(placeholder) : placeholder === new URL(base).origin;
    if (!ok) throw new Error(`对外地址的占位文字是 ${placeholder}`);
  });
  await step("设置对外地址和局域网地址，二维码带上两个地址", async () => {
    await page.fill("[data-testid=settings-form] input[name=publicUrl]", "https://audio.example.com");
    await page.fill("[data-testid=settings-form] textarea[name=lanUrls]", "http://192.168.1.10:8080");
    await page.click("[data-testid=save-settings]");
    await page.waitForFunction(() => /audio\.example\.com（外网）、http:\/\/192\.168\.1\.10:8080（局域网）/.test(document.querySelector("[data-testid=addresses]").textContent));
  });
  await shot("6b-addresses");
  await step("切到公开模式并显示公开二维码", async () => {
    await page.check("input[name=accessMode][value=public]");
    await page.waitForSelector("[data-testid=public-warn]");
    await page.click("[data-testid=save-settings]");
    await confirmDialog();
    await toast("已保存");
    await nav("设备与邀请").click();
    await page.waitForFunction(() => document.querySelector("[data-testid=public-qr]")?.naturalWidth > 0);
  });
  await shot("5-public");
  await step("切回邀请模式", async () => {
    await nav("设置").click();
    await page.check("input[name=accessMode][value=invite]");
    await page.click("[data-testid=save-settings]");
    await page.waitForSelector("[data-testid=save-bar]", { state: "detached" });
  });
  await shot("6-settings");
  await step("修改密码：旧密码错误被拒绝（在旧密码框按回车，不提交上面的设置）", async () => {
    await page.fill("[data-testid=settings-form] input[name=name]", "不该被保存");
    await page.fill("[data-testid=password-form] input[name=current]", "not-the-password");
    await page.fill("[data-testid=password-form] input[name=next]", "new-password-123");
    await page.press("[data-testid=password-form] input[name=current]", "Enter");
    await toast("当前密码错误", "error");
    await page.waitForSelector("[data-testid=save-bar]");
    await page.getByRole("button", { name: "还原" }).click();
    await page.waitForSelector("[data-testid=save-bar]", { state: "detached" });
  });
  await step("修改密码", async () => {
    await page.fill("[data-testid=password-form] input[name=current]", password);
    await page.fill("[data-testid=password-form] input[name=next]", "new-password-123");
    await page.click("[data-testid=change-password]");
    await toast("密码已修改");
  });
  await step("退出后用新密码登录", async () => {
    await page.getByRole("button", { name: "退出登录" }).first().click();
    await page.fill("input[name=password]", "new-password-123");
    await page.click("button[type=submit]");
    await nav("作品").waitFor();
  });
  await step("删除作品", async () => {
    await nav("作品").click();
    await page.click("[data-testid=work-tile]");
    await page.click("[data-testid=delete-work]");
    await confirmDialog();
    await page.waitForFunction(() => location.hash === "#/works" && document.querySelectorAll("[data-testid=work-tile]").length === 0);
  });

  // ───────────── 失败、重试、防重复提交（用单独一部作品，做完删掉） ─────────────
  const adminApi = (p, method, body) =>
    page.evaluate(([p, method, body]) => fetch(`/admin/api${p}`, { method, headers: { "x-tingvia-admin": "1", "content-type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => (r.status === 204 ? null : r.json())), [p, method, body]);
  /** 点导航并等换页完成：换页动画里地址是稍后才变的，紧接着刷新会回到原来那页 */
  const go = async (link, hash) => {
    await nav(link).click();
    await page.waitForFunction((h) => location.hash === h, hash);
  };
  const refocus = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  const fail500 = (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":{"code":"internal","message":"模拟失败"}}' });
  await step("首次加载失败：每页都显示原因，能重试", async () => {
    failing = true;
    for (const [link, hash, url] of [["媒体库", "#/libraries", "**/admin/api/libraries"], ["设备与邀请", "#/access", "**/admin/api/devices"], ["首页运营", "#/home", "**/admin/api/featured"], ["设置", "#/settings", "**/admin/api/settings"], ["作品", "#/works", "**/admin/api/works"]]) {
      await go(link, hash);
      await page.route(url, fail500);
      await page.reload();
      await page.waitForSelector("[data-testid=load-error]:has-text('模拟失败')");
      await page.unroute(url);
      await page.click("[data-testid=load-error] button");
      await page.waitForSelector("[data-testid=load-error]", { state: "detached" });
    }
    // 会话确认不了：说明原因，不当成没登录
    await page.route("**/admin/api/session", fail500);
    await page.reload();
    await page.waitForSelector("[data-testid=load-error]:has-text('模拟失败')");
    if (await page.$("input[name=password]")) throw new Error("服务端出错却显示了登录页");
    await page.unroute("**/admin/api/session");
    await page.click("[data-testid=load-error] button");
    await nav("作品").waitFor();
    failing = false;
  });
  await step("新建作品连点两次只建一部", async () => {
    await nav("作品").click();
    await page.getByRole("button", { name: "新建作品" }).click();
    await page.fill("[data-testid=new-work-form] input[name=title]", "失败演练");
    await page.$eval("[data-testid=new-work-form]", (f) => {
      const form = f.closest("form") ?? f.querySelector("form") ?? f;
      form.requestSubmit();
      form.requestSubmit();
    });
    await page.waitForSelector("[data-testid=work-form]");
    const list = await adminApi("/works", "GET");
    const n = (list.items ?? list).filter((w) => w.title === "失败演练").length;
    if (n !== 1) throw new Error(`建了 ${n} 部`);
  });
  await step("刷新失败：没保存的修改还在，有提示", async () => {
    await page.fill("[data-testid=work-form] input[name=subtitle]", "没保存的草稿");
    await page.waitForTimeout(5200); // 数据 5 秒内算新鲜，不会重新拉
    failing = true;
    await page.route("**/admin/api/works/*", fail500);
    await refocus();
    await page.waitForSelector("[data-testid=stale-notice]:has-text('模拟失败')");
    const v = await page.inputValue("[data-testid=work-form] input[name=subtitle]");
    if (v !== "没保存的草稿") throw new Error(`草稿变成了「${v}」`);
    await page.unroute("**/admin/api/works/*");
    await page.click("[data-testid=stale-notice] button");
    await page.waitForSelector("[data-testid=stale-notice]", { state: "detached" });
    if ((await page.inputValue("[data-testid=work-form] input[name=subtitle]")) !== "没保存的草稿") throw new Error("重试后草稿没了");
    failing = false;
    await page.click("[data-testid=save-work]");
    await toast("已保存");
  });
  await step("批量上传有一个失败：不留空集，重试后插回原来的位置；上传中关页面会先问", async () => {
    failing = true;
    let asked = false;
    await page.route("**/assets?fileName=b1.m4a", async (r) => {
      // 上传还没完：beforeunload 会拦
      asked = await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
      await r.abort("connectionreset");
    });
    await page.setInputFiles("[data-testid=bulk-file]", [`${dir}/b2.m4a`, `${dir}/a1.m4a`, `${dir}/b1.m4a`]);
    await page.waitForSelector("[data-testid=upload-failed]:has-text('b1.m4a')");
    await page.waitForSelector("[data-testid=bulk-progress]", { state: "detached" });
    await waitTitles("a1,b2");
    if (!asked) throw new Error("上传中关页面没有拦");
    await page.unroute("**/assets?fileName=b1.m4a");
    failing = false;
    await shot("7b-upload-failed");
    await page.click("[data-testid=retry-uploads]");
    await waitTitles("a1,b1,b2");
    await page.waitForSelector("[data-testid=upload-failed]", { state: "detached" });
    if (await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))) throw new Error("传完了还在拦");
    const id = await page.evaluate(() => location.hash.split("/").pop());
    const w = await adminApi(`/works/${id}`, "GET");
    if (w.episodes.some((e) => e.assets.length !== 1)) throw new Error("有空集或重复上传");
  });
  await step("改名：输入法组词时的回车不提交，Esc 不保存，回车只提交一次", async () => {
    const patches = [];
    const onRequest = (r) => r.method() === "PATCH" && patches.push(r.url());
    page.on("request", onRequest);
    const input = page.locator("[data-testid=rename-input]");
    await menu(episodes.first(), "重命名");
    await input.fill("zuci");
    await input.evaluate((el) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })));
    if (!(await input.isVisible())) throw new Error("组词时的回车把名字提交了");
    await input.press("Escape");
    await input.waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    if (patches.length) throw new Error("按 Esc 也保存了");
    await menu(episodes.first(), "重命名");
    await input.fill("新名字");
    await input.press("Enter");
    await waitTitles("新名字,b1,b2");
    await page.waitForTimeout(300);
    page.off("request", onRequest);
    if (patches.length !== 1) throw new Error(`提交了 ${patches.length} 次`);
  });
  await step("退出登录失败：说明原因，仍然登录着", async () => {
    failing = true;
    await page.route("**/admin/api/logout", (r) => r.abort("connectionrefused"));
    await page.getByRole("button", { name: "退出登录" }).first().click();
    await toast("没能退出", "error");
    if (await page.$("input[name=password]")) throw new Error("没退出成功却回到了登录页");
    await page.unroute("**/admin/api/logout");
    failing = false;
    const id = await page.evaluate(() => location.hash.split("/").pop());
    await go("作品", "#/works");
    await adminApi(`/works/${id}`, "DELETE");
    await page.reload();
    await page.getByRole("button", { name: "新建作品" }).waitFor();
  });

  const libraryCard = page.locator("[data-testid=library]");
  const libraryIdle = (re) =>
    page.waitForFunction(
      (src) => {
        const card = document.querySelector("[data-testid=library]");
        return card?.dataset.libraryStatus === "idle" && new RegExp(src).test(card.querySelector("[data-testid=library-stats]").textContent);
      },
      re.source,
      { timeout: 15000 },
    );
  await step("媒体库：用目录选择器添加目录并扫描", async () => {
    await nav("媒体库").click();
    await page.click("[data-testid=new-library]");
    await page.fill("[data-testid=add-library] input[name=path]", path.dirname(library));
    await page.click("[data-testid=browse]");
    await page.click(`[data-testid=picker] [data-dir="${library}"]`);
    await page.waitForFunction((p) => document.querySelector("[data-testid=add-library] input[name=path]").value === p, library);
    await page.click("[data-testid=add-library] button[type=submit]");
    await libraryIdle(/作品1文件2/);
    await page.waitForSelector("[data-testid=skipped-links]:has-text('跳过了 1 个符号链接')");
    if (await page.$("[data-testid=skipped-files]")) throw new Error("没有认不出的文件却显示了");
  });
  await shot("8-libraries");
  await step("媒体库作品：列表有标记，详情只读，改标题后可恢复成扫描结果", async () => {
    await nav("作品").click();
    await page.waitForSelector("[data-testid=library-badge]");
    await page.click("[data-testid=work-tile]");
    await page.waitForSelector("[data-testid=library-note]");
    if (await page.getByRole("button", { name: "添加一集" }).count()) throw new Error("媒体库作品不应能新建集");
    if (await episodes.getByRole("button", { name: "更多操作" }).count()) throw new Error("媒体库作品的集不应有操作菜单");
    if ((await titles()) !== "第一章,第二章") throw new Error(await titles());
    await page.fill("[data-testid=work-form] input[name=title]", "手动改的书名");
    await page.click("[data-testid=save-work]");
    await page.waitForSelector("[data-testid=overrides]:has-text('已手动修改：标题')");
    await shot("9-library-work");
    await page.click("[data-testid=reset-overrides]");
    await page.waitForFunction(() => document.querySelector("[data-testid=work-form] input[name=title]").value === "第一卷 雨夜" && !document.querySelector("[data-testid=reset-overrides]"));
  });
  await step("媒体库作品：隐藏后在媒体库页恢复", async () => {
    await page.click("[data-testid=delete-work]");
    await confirmDialog();
    await page.waitForFunction(() => location.hash === "#/works" && document.querySelectorAll("[data-testid=work-tile]").length === 0);
    await nav("媒体库").click();
    await page.click("[data-testid=unhide]");
    await page.waitForSelector("[data-testid=unhide]", { state: "detached" });
    await nav("作品").click();
    await page.waitForSelector("[data-testid=work-tile]");
  });
  await step("媒体库设置：改名称和作品层级、立即扫描", async () => {
    await nav("媒体库").click();
    await libraryCard.locator("[data-testid=edit-library]").click();
    await page.fill("[data-testid=library-settings] input[name=name]", "我的有声书");
    await page.selectOption("[data-testid=library-settings] select[name=depth]", "2");
    await page.click("[data-testid=library-settings] button[type=submit]");
    await page.waitForSelector("[data-testid=library-name]:has-text('我的有声书')");
    await libraryIdle(/文件夹怎么分作者\/书名\//);
    await libraryCard.locator("[data-testid=edit-library]").click();
    await page.selectOption("[data-testid=library-settings] select[name=depth]", "1");
    await page.click("[data-testid=library-settings] button[type=submit]");
    await libraryIdle(/文件夹怎么分书名\//);
    await libraryCard.locator("[data-testid=scan]").click();
    await libraryIdle(/作品1/);
  });

  const featured = page.locator("[data-testid=featured-item]");
  await step("推荐：添加、排序、编辑推荐语、删除", async () => {
    await nav("首页运营").click();
    for (const blurb of ["从第一章听起", "第二条推荐"]) {
      await page.click("[data-testid=home-add]");
      await page.click("[data-testid=featured-form] [data-testid=work-option]");
      await page.fill("[data-testid=featured-form] input[name=blurb]", blurb);
      await page.click("[data-testid=featured-form] button[type=submit]");
      await page.waitForSelector(`[data-testid=featured-item]:has-text("${blurb}")`);
    }
    await menu(featured.nth(1), "上移");
    await page.waitForFunction(() => document.querySelector("[data-testid=featured-item]").textContent.includes("第二条推荐"));
    await featured.first().locator("[data-testid=edit]").click();
    await page.fill("[data-testid=featured-form] input[name=blurb]", "改过的推荐语");
    await page.fill("[data-testid=featured-form] input[name=endsAt]", "2099-12-31T20:00");
    await page.click("[data-testid=featured-form] button[type=submit]");
    await page.waitForFunction(() => /改过的推荐语/.test(document.querySelector("[data-testid=featured-item]").textContent) && /2099年12月31日/.test(document.querySelector("[data-testid=featured-item]").textContent));
    await shot("11-featured");
    await menu(featured.nth(1), "删除");
    await confirmDialog();
    await page.waitForFunction(() => document.querySelectorAll("[data-testid=featured-item]").length === 1);
  });

  const notices = page.locator("[data-testid=notice-item]");
  await step("公告：发布、链接作品、撤下、重新发布", async () => {
    await page.getByRole("link", { name: /^公告/ }).click();
    await page.click("[data-testid=home-add]");
    await page.fill("[data-testid=notice-form] input[name=title]", "周末维护");
    await page.fill("[data-testid=notice-form] textarea[name=body]", "周六晚上停机一小时。\n已下载的内容不受影响。");
    await page.click("[data-testid=notice-form] button[type=submit]");
    await notices.first().waitFor();
    await page.click("[data-testid=home-add]");
    await page.fill("[data-testid=notice-form] input[name=title]", "上新了");
    await page.click("[data-testid=notice-form] [data-testid=work-option]");
    await page.click("[data-testid=notice-form] button[type=submit]");
    await page.waitForFunction(() => document.querySelectorAll("[data-testid=notice-item]").length === 2 && /链接到/.test(document.body.textContent));
    await notices.nth(1).locator("[data-testid=toggle]").click();
    await page.waitForSelector("[data-testid=notice-item]:has-text('已撤下')");
    await shot("12-notices");
    await notices.nth(1).locator("[data-testid=toggle]").click();
    await page.waitForSelector("[data-testid=notice-item]:has-text('已撤下')", { state: "detached" });
  });

  await step("深色模式", async () => {
    await page.emulateMedia({ colorScheme: "dark" });
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    if (bg !== "rgb(11, 12, 15)") throw new Error(`深色背景不对：${bg}`);
    await shot("13-dark");
    await page.emulateMedia({ colorScheme: "light" });
  });

  await step("手机宽度无横向滚动", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [name, link, wait] of [
      ["作品", "作品", "[data-testid=work-tile]"],
      ["设备与邀请", "设备与邀请", "[data-testid=invite-form]"],
      ["媒体库", "媒体库", "[data-testid=library]"],
      ["首页运营", "首页运营", "[data-testid=notice-item], [data-testid=featured-item]"],
      ["设置", "设置", "[data-testid=settings-form]"],
    ]) {
      await nav(link).click();
      await page.waitForSelector(wait);
      await shot(`7-mobile-${name}`);
      await noOverflow(name);
    }
  });

  // ───────────── 英文 ─────────────
  // 上面都在中文下跑（locale: zh-CN → navigator.languages 是 zh-CN，后台默认跟随浏览器）。
  // 这里在设置里切到 English，检查界面文字都换了、请求头跟着变；用户自己的内容（书名、推荐语、公告等）不算残留中文。
  const userContent = ["失败演练", "浏览器测试服", "我的有声书", "第一卷 雨夜", "第一章", "第二章", "改过的推荐语", "从第一章听起", "第二条推荐", "周末维护", "上新了", "周六晚上停机一小时。", "已下载的内容不受影响。", "家人", library];
  const enNav = (name) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name });
  /** 页面上（文字、aria-label、title、placeholder、alt）去掉用户内容后还剩中文的地方 */
  const leftoverChinese = () =>
    page.evaluate((skip) => {
      const han = /[\p{Script=Han}\u3000-\u303f\uff01-\uff5e]/u;
      const clean = (s) => skip.reduce((acc, u) => acc.split(u).join(""), s);
      const bad = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = n.parentElement;
        const text = n.textContent.trim();
        if (!text || el.closest("[lang='zh-CN']")) continue; // 语言选项「中文」
        if (text.length === 1 && el.closest("[aria-hidden]")) continue; // 书封、标志上的印章字
        if (han.test(clean(text))) bad.push(text);
      }
      for (const el of document.querySelectorAll("[aria-label], [title], [placeholder], img[alt]"))
        for (const a of ["aria-label", "title", "placeholder", "alt"]) {
          const v = el.getAttribute(a);
          if (v && han.test(clean(v))) bad.push(`${a}=${v}`);
        }
      return bad;
    }, userContent);
  const expectEnglish = async (name) => {
    const bad = await leftoverChinese();
    if (bad.length) throw new Error(`${name}还有中文：${bad.slice(0, 5).join(" | ")}`);
  };
  const enPages = [
    ["Titles", "Titles", "[data-testid=work-tile]"],
    ["App Home", "App Home", "[data-testid=featured-item]"],
    ["Libraries", "Libraries", "[data-testid=library]"],
    ["Devices", "Devices & invites", "[data-testid=invite-form]"],
    ["Settings", "Settings", "[data-testid=settings-form]"],
  ];

  await step("英文：设置里切到 English，不刷新就生效", async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await nav("设置").click();
    await page.getByRole("radiogroup", { name: "语言" }).getByRole("radio", { name: "English" }).click();
    await enNav("Titles").waitFor();
    await page.getByRole("heading", { name: "Settings" }).waitFor();
    const lang = await page.evaluate(() => document.documentElement.lang);
    if (lang !== "en") throw new Error(`<html lang> 是 ${lang}`);
    await page.reload();
    await enNav("Titles").waitFor(); // 存在 localStorage 里，刷新后还是英文
  });
  await step("英文：请求头 Accept-Language 是 en", async () => {
    const [req] = await Promise.all([page.waitForRequest((r) => r.url().includes("/admin/api/") && r.resourceType() === "fetch"), page.reload()]);
    const v = req.headers()["accept-language"];
    if (v !== "en") throw new Error(`Accept-Language 是 ${v}`);
  });
  await step("英文：各页面没有残留中文（用户内容除外）", async () => {
    for (const [name, link, wait] of enPages) {
      await enNav(link).click();
      await page.waitForSelector(wait);
      await expectEnglish(name);
      await shot(`14-en-${name.toLowerCase()}`);
    }
    await enNav("App Home").click();
    await page.getByRole("link", { name: /^Announcements/ }).click(); // 首页运营的公告页
    await page.waitForSelector("[data-testid=notice-item]");
    await expectEnglish("Announcements");
    await enNav("Titles").click();
    await page.click("[data-testid=work-tile]");
    await page.waitForSelector("[data-testid=library-note]");
    await episodes.first().waitFor();
    await expectEnglish("作品详情");
    await shot("14-en-work");
    await page.getByRole("button", { name: "Hide title…" }).click(); // 确认弹窗也是英文
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).waitFor();
    await expectEnglish("确认弹窗");
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  });
  await step("英文：西文书名的生成书封改为横排", async () => {
    await enNav("Titles").click();
    await page.getByRole("button", { name: "New title" }).click();
    await page.fill("[data-testid=new-work-form] input[name=title]", "The Wind in the Willows");
    await page.click("[data-testid=new-work-form] button[type=submit]");
    await page.waitForSelector("[data-testid=work-form]");
    await page.getByRole("link", { name: "All titles" }).click();
    const tile = page.locator("[data-testid=work-tile]", { hasText: "The Wind in the Willows" });
    const mode = await tile.locator("span.font-serif").first().evaluate((el) => getComputedStyle(el).writingMode);
    if (mode !== "horizontal-tb") throw new Error(`西文书名是 ${mode}`);
    await shot("14-en-latin-cover");
    await tile.click();
    await page.click("[data-testid=delete-work]");
    await confirmDialog();
    await page.waitForFunction(() => location.hash === "#/works");
  });
  await step("英文：五个页面手机宽度无横向滚动", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [name, link, wait] of enPages) {
      await enNav(link).click();
      await page.waitForSelector(wait);
      await shot(`15-en-mobile-${name.toLowerCase()}`);
      await noOverflow(name);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });
  await step("英文：浏览器是英文时默认英文，登录密码错误的报错也是英文", async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-US" });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => problems.push(`pageerror(en): ${e.message}`));
    p.on("console", (m) => m.type() === "error" && !/status of 40[13]/.test(m.text()) && problems.push(`console(en): ${m.text()}`));
    await p.goto(`${base}/admin/`);
    await p.getByRole("button", { name: "Sign in" }).waitFor();
    if ((await p.evaluate(() => document.documentElement.lang)) !== "en") throw new Error("<html lang> 不是 en");
    await p.fill("input[name=password]", "wrong-password");
    await p.click("button[type=submit]");
    const msg = await p.locator("[role=alert]").textContent();
    await p.screenshot({ path: `${shots}/16-en-login-error.png` });
    await ctx.close();
    if (/[\p{Script=Han}]/u.test(msg)) throw new Error(`服务端报错不是英文：${msg}`);
  });

  console.log(problems.length ? `问题：\n${problems.join("\n")}` : "无控制台错误");
  await browser.close();
  process.exit(problems.length ? 1 : 0);
})();
