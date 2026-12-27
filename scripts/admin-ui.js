// 在无头浏览器里把管理后台完整点一遍。由 scripts/admin-ui.sh 调用：
//   node admin-ui.js <服务端地址> <管理员密码> <测试文件目录> <截图目录> <媒体库目录>
// 选择器尽量用 data-testid、表单 name 和无障碍角色（菜单项、按钮文字），不依赖样式类名
const { chromium } = require("playwright-core");
const fs = require("fs");
const path = require("path");
const [base, password, dir, shots, library, followDir] = process.argv.slice(2);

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
  // 未登录、错误密码产生的 401 / 403 是预期内的，故意让请求失败时的 500、合成来源 Key 不对时的 502 也是，其余控制台错误都算问题
  let failing = false;
  page.on("console", (m) => m.type() === "error" && !/status of 40[13]/.test(m.text()) && !(failing && /status of (50[02]|422)|net::ERR_/.test(m.text())) && problems.push(`console: ${m.text()}`));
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
  /** 点「编辑资料」打开表单（已经打开就不动） */
  const editMeta = async () => {
    await page.locator("[data-testid=edit-work], [data-testid=work-form]").first().waitFor();
    if (await page.locator("[data-testid=edit-work]").count()) await page.click("[data-testid=edit-work]");
    await page.waitForSelector("[data-testid=work-form]");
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
    await page.waitForSelector("[data-testid=work-header]");
  });
  await step("编辑元数据并保存", async () => {
    await editMeta();
    await page.fill("[data-testid=work-form] input[name=subtitle]", "副标题");
    await page.fill("[data-testid=work-form] input[name=tags]", "测试，课程, 示例");
    await page.press("[data-testid=work-form] input[name=tags]", "Enter");
    if ((await page.$$("[data-testid=tag]")).length !== 3) throw new Error("标签没有拆成 3 个");
    await page.fill("[data-testid=work-form] textarea[name=description]", "<b>不应被当作 HTML</b>");
    await page.click("[data-testid=save-work]");
    await toast("已保存");
    // 存好就收起表单，显示新的资料
    await page.waitForSelector("[data-testid=work-header]:has-text('副标题')");
  });
  await step("卷号不是数字时不保存", async () => {
    await editMeta();
    await page.fill("[data-testid=work-form] input[name=seriesIndex]", ".");
    await page.click("[data-testid=save-work]");
    await toast("卷号要是数字", "error");
    await page.click("[data-testid=cancel-edit]");
    await page.waitForSelector("[data-testid=work-header]");
  });
  await step("上传封面", async () => {
    await editMeta();
    await page.setInputFiles("[data-testid=cover-file]", `${dir}/cover.png`);
    await page.waitForSelector("img[src*='/cover?']");
    await page.click("[data-testid=cancel-edit]");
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
    await page.waitForSelector("[data-testid=work-header] p:text-is('<b>不应被当作 HTML</b>')");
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
  await step("出门在外的说明：从邀请卡片点过来自动展开，填 http 的外网地址会提醒", async () => {
    await nav("设备与邀请").click();
    await page.getByRole("button", { name: "生成邀请" }).click();
    await page.locator("[data-testid=home-only] a").click();
    const help = page.locator("[data-testid=away-help][open]");
    await help.waitFor();
    if (!(await help.innerText()).includes(`tailscale serve --bg ${new URL(base).port}`)) throw new Error("命令里的端口不对");
    await page.fill("[data-testid=settings-form] input[name=publicUrl]", "http://100.101.102.103:8080");
    await page.click("[data-testid=save-settings]");
    await page.waitForSelector("[data-testid=http-warn]");
  });
  await shot("6a-away");
  await step("设置对外地址和局域网地址，二维码带上两个地址", async () => {
    await page.fill("[data-testid=settings-form] input[name=publicUrl]", "https://audio.example.com");
    await page.fill("[data-testid=settings-form] textarea[name=lanUrls]", "http://192.168.1.10:8080");
    await page.click("[data-testid=save-settings]");
    await page.waitForFunction(() => /audio\.example\.com（外网）、http:\/\/192\.168\.1\.10:8080（局域网）/.test(document.querySelector("[data-testid=addresses]").textContent));
    if (await page.locator("[data-testid=http-warn]").count()) throw new Error("https 地址不该再提醒");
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
  // ───────────── 生成有声版（假的 OpenAI 兼容服务，见 admin-ui.sh） ─────────────
  const ttsUrl = process.env.TTS_URL;
  await step("朗读：没加来源也能用这台服务器自己的声音", async () => {
    await nav("设置").click();
    await page.locator("[data-testid=tts-builtin]:has-text('这台服务器')").waitFor();
  });
  await step("设置里的有声版：先推荐添加电脑；填地址和 Key 收在「高级」里，Key 不对时测试连接说清楚原因", async () => {
    await nav("设置").click();
    await page.getByRole("heading", { name: "有声版" }).waitFor();
    if (await page.locator("[data-testid=add-tts-source]").isVisible()) throw new Error("填地址和 Key 没有收起来");
    await page.click("[data-testid=settings-add-computer]");
    await page.waitForSelector("[data-testid=add-computer]");
    await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "computer-name");
    await page.locator("[data-testid=add-computer]").getByRole("button", { name: "取消" }).click();
    await page.waitForFunction(() => location.hash === "#/tts" && !document.querySelector("[data-testid=add-computer]"));
    await nav("设置").click();
    await page.locator("[data-testid=tts-advanced] summary").click();
    await shot("16-tts-settings");
    await page.click("[data-testid=add-tts-source]");
    const form = page.locator("[data-testid=tts-source-form]");
    // 默认是「自己的 Mac」，带运行说明；换成 OpenAI 兼容 API
    await form.locator("[data-testid=worker-help]").waitFor();
    await shot("16-tts-worker");
    await form.getByRole("radio", { name: "OpenAI 兼容 API" }).click();
    await form.locator("input[name=name]").fill("本地测试");
    await form.locator("input[name=baseUrl]").fill(ttsUrl);
    await form.locator("input[name=apiKey]").fill("sk-wrong");
    failing = true;
    await page.click("[data-testid=test-tts-source]");
    await page.waitForSelector("[data-testid=tts-test-result][role=alert]:has-text('Key 不对或没有权限')");
    failing = false;
    await form.locator("input[name=apiKey]").fill("sk-admin-ui");
    await page.click("[data-testid=test-tts-source]");
    await page.waitForSelector("[data-testid=tts-test-result]:has-text('连接正常，有 2 个声音')");
    await form.locator("select[name=voice]").selectOption("bass");
    await shot("17-tts-source");
    await page.click("[data-testid=save-tts-source]");
    await page.waitForSelector("[data-testid=tts-source-name]:has-text('本地测试')");
    // 弹窗里的保存不能连带提交设置页的大表单
    if (await page.locator("[data-testid=save-bar]").count()) throw new Error("出现了设置的保存条");
  });
  const parts = (name) => page.locator(`[data-testid=part-${name}]`);
  const rowsOf = (name) => page.locator("[data-testid=document]").filter({ hasText: name });
  await step("文档：上传的电子书和附件不当成一集，能换位置、恢复自动判断", async () => {
    await nav("作品").click();
    await page.click("[data-testid=work-tile]");
    await page.setInputFiles("[data-testid=bulk-file]", [`${dir}/book.epub`, `${dir}/handout.pdf`]);
    await parts("ebook").filter({ hasText: "book.epub" }).waitFor();
    await parts("attachments").filter({ hasText: "handout.pdf" }).waitFor();
    if ((await episodes.count()) !== 2) throw new Error(`目录里有 ${await episodes.count()} 集`);
    // 有自己的录音：不提供转有声书
    await parts("sound").filter({ hasText: "不用转" }).waitFor();
    if (await page.locator("[data-testid=convert-work]").count()) throw new Error("有自己的录音还能转");
    await page.click("[data-testid=manage-documents]");
    await rowsOf("handout.pdf").locator("[data-testid=move-document]").click();
    await rowsOf("handout.pdf").locator("input[value=episode]").check();
    await rowsOf("handout.pdf").locator("select[name=episode]").selectOption({ index: 1 });
    await page.click("[data-testid=save-place]");
    await page.waitForSelector("[data-testid=document][data-place=episode]:has-text('handout.pdf')");
    await rowsOf("handout.pdf").locator("[data-testid=move-document]").click();
    await rowsOf("handout.pdf").locator("input[value=book]").check();
    await page.click("[data-testid=save-place]");
    await page.waitForSelector("[data-testid=document][data-place=book]:has-text('handout.pdf')");
    await page.waitForSelector("[data-testid=document][data-place=work]:has-text('book.epub')");
    await shot("18-documents");
    await page.click("[data-testid=reset-documents]");
    await page.waitForSelector("[data-testid=document][data-place=book]:has-text('book.epub')");
    await rowsOf("handout.pdf").locator("[data-testid=delete-document]").click();
    await confirmDialog();
    await rowsOf("handout.pdf").waitFor({ state: "detached" });
    await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
    // 删掉附件不留空的一集
    if ((await episodes.count()) !== 2) throw new Error(`目录里有 ${await episodes.count()} 集`);
  });
  await step("选书来转：只有电子书的作品能选，试听，开始", async () => {
    await nav("作品").click();
    await page.getByRole("button", { name: "新建作品" }).click();
    await page.fill("[data-testid=new-work-form] input[name=title]", "转书测试");
    await page.click("[data-testid=new-work-form] button[type=submit]");
    await page.waitForSelector("[data-testid=work-header]");
    await page.setInputFiles("[data-testid=bulk-file]", `${dir}/book.epub`);
    await page.locator("[data-testid=convert-work]").waitFor();
    if ((await page.locator("[data-testid=chapter]").count()) !== 3) throw new Error("目录不是书里的 3 章");
    await nav("有声版").click();
    await page.click("[data-testid=convert-new]");
    await page.locator("[data-testid=book-option]").first().waitFor();
    if ((await page.locator("[data-testid=book-option]").count()) !== 1) throw new Error("能选的书不止一本");
    // 文字读不出来：只说原因，不让人接着选声音；网络不好是另一回事，能重试
    failing = true;
    for (const [code, text] of [["encrypted", "有加密"], ["no_text", "整本都是图片"], ["unreadable", "文件打不开，可能不完整"]]) {
      await page.route("**/tts/estimate/*", (r) => r.fulfill({ status: 422, json: { error: { code, message: "读不了这个 EPUB：not a zip file" } } }));
      await page.click("[data-testid=book-option]");
      await page.locator("[data-testid=cannot-convert]").filter({ hasText: text }).waitFor();
      if (await page.locator("[data-testid=source-option], [data-testid=start-convert]").count()) throw new Error("读不了的书还能选谁来转");
      if (/not a zip/.test(await page.locator("main").textContent())) throw new Error("把内部报错给人看了");
      await shot(`18-cannot-convert-${code}`);
      await page.getByRole("link", { name: "换一本" }).click();
      await page.locator("[data-testid=book-option]").waitFor();
      await page.unroute("**/tts/estimate/*");
      await page.reload(); // 估算的结果会留一分钟
      await page.locator("[data-testid=book-option]").waitFor();
    }
    await page.route("**/tts/estimate/*", (r) => r.abort());
    await page.click("[data-testid=book-option]");
    await page.locator("[data-testid=load-error]").filter({ hasText: "连不上服务器" }).waitFor();
    await page.unroute("**/tts/estimate/*");
    await page.locator("[data-testid=load-error]").getByRole("button", { name: "重试" }).click();
    failing = false;
    await page.waitForSelector("[data-testid=estimate]:has-text('3 章')");
    if (await page.locator("[data-testid=foreign-language]").count()) throw new Error("中文书也提醒不是中英文");
    // 这台服务器：没下载模型时说明第一次要下载、不能试听；不真的下（400 MB）
    await page.locator("[data-testid=source-option][data-source-id=builtin]").click();
    await page.locator("[data-testid=builtin-help]").waitFor();
    if (await page.locator("[data-testid=sample-voice]").count()) throw new Error("没下载模型时不该能试听");
    await page.locator("[data-testid=source-option]", { hasText: "本地测试" }).click();
    await page.locator("[data-testid=voice-option][data-voice=bass] input:checked").waitFor({ state: "attached" }); // 来源的默认声音
    await page.locator("[data-testid=voice-option][data-voice=alto] [data-testid=sample-voice]").click();
    await page.waitForSelector("[data-testid=voice-option][data-voice=alto] [data-listening=playing]");
    await shot("18-convert");
    const [req] = await Promise.all([page.waitForRequest((r) => r.url().endsWith("/tts/jobs") && r.method() === "POST"), page.click("[data-testid=start-convert]")]);
    if (req.postDataJSON().voiceName !== "Bass") throw new Error(`voiceName 是 ${req.postDataJSON().voiceName}`);
    await toast("开始转了");
  });
  const jobCard = page.locator("[data-testid=tts-job]").first();
  await step("有声版：按章的进度、暂停、继续；转好后能试听，作品页注明 AI 合成", async () => {
    await page.waitForSelector("[data-testid=tts-job][data-job-status=running] [data-testid=chapter-bar]");
    await jobCard.locator("[data-testid=toggle-chapters]").click();
    if ((await jobCard.locator("[data-testid=job-chapters] li").count()) !== 3) throw new Error("没有列出 3 章");
    await shot("19-tts-running");
    await jobCard.locator("[data-testid=pause-job]").click();
    await page.waitForSelector("[data-testid=tts-job][data-job-status=paused]");
    await jobCard.locator("[data-testid=resume-job]").click();
    await page.waitForSelector("[data-testid=tts-job][data-job-status=done]", { timeout: 90000 });
    await jobCard.locator("[data-testid=listen-job]").click();
    await page.waitForSelector("[data-testid=listen-job][data-listening=playing]");
    await shot("20-tts-done");
    await jobCard.getByRole("link", { name: "转书测试" }).click();
    await parts("sound").filter({ hasText: "AI 合成 · 3 章" }).filter({ hasText: "本地测试 · Bass" }).waitFor();
    await page.locator("[data-testid=chapter][data-state=ready] [data-testid=listen-chapter]").first().click();
    await page.waitForSelector("[data-testid=listen-chapter][data-listening=playing]");
    // 转成了有声书的电子书不能换
    await page.click("[data-testid=choose-ebook]");
    await page.waitForSelector("[data-testid=document][data-place=book]:has-text('已经转成有声书')");
    if (await page.locator("[data-testid=move-document]").count()) throw new Error("转好的电子书还能换");
    await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
    await shot("21-work-generated");
  });
  await step("重新转后取消：说清后果，以前那份还在；删除有声书", async () => {
    await page.click("[data-testid=convert-work]");
    await page.locator("[data-testid=start-convert]:not([disabled])").click();
    await toast("开始转了");
    await page.locator("[data-testid=tts-job][data-job-status=running], [data-testid=tts-job][data-job-status=queued]").locator("[data-testid=cancel-job]").click();
    await page.getByRole("alertdialog").filter({ hasText: "以前转好的那份有声书不受影响" }).waitFor();
    await confirmDialog();
    // 取消了的不留在列表里
    await page.locator("[data-testid=tts-job][data-job-status=running], [data-testid=tts-job][data-job-status=queued]").waitFor({ state: "detached" });
    if (await page.locator("[data-testid=tts-job][data-job-status=cancelled]").count()) throw new Error("取消了的还列着");
    await page.locator("[data-testid=tts-job][data-job-status=done]").getByRole("link", { name: "转书测试" }).click();
    await page.click("[data-testid=delete-audiobook]");
    await page.getByRole("alertdialog").filter({ hasText: "转好的 3 章都会删掉" }).waitFor();
    await confirmDialog();
    await parts("sound").filter({ hasText: "还没有声音" }).waitFor();
    if (await page.locator("[data-testid=chapter][data-state=ready]").count()) throw new Error("还有转好的章");
    await page.click("[data-testid=delete-work]");
    await confirmDialog();
    await page.waitForFunction(() => location.hash === "#/works");
  });

  // ───────────── 帮忙转的电脑（假电脑：真的走 /api/worker/v1 领句子、交声音） ─────────────
  const tone = (seconds) => {
    const n = Math.round(seconds * 24000), b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8);
    b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
    b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(i / 20)), 44 + i * 2);
    return b;
  };
  const fakeComputer = (token, delay) => {
    const call = (path, method, body, type = "application/json") => fetch(`${base}/api/worker/v1${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": type }, body });
    let on = true;
    const done = (async () => {
      await call("/hello", "POST", JSON.stringify({ program: "fake", version: "1", model: "fake-tts", voices: [{ id: "lan", name: "Lan", language: "zh", gender: "female" }, { id: "ryan", name: "Ryan", language: "en", gender: "male" }] }));
      while (on) {
        const r = await call("/next", "POST", JSON.stringify({ max: 1, wait: 1 }));
        if (r.status === 204) continue;
        if (!r.ok) return;
        for (const x of (await r.json()).sentences) {
          await new Promise((f) => setTimeout(f, delay));
          await call(`/sentences/${x.id}`, "PUT", tone(Math.max(0.5, x.text.length * 0.2)), "audio/wav");
        }
      }
    })().catch(() => {});
    return () => ((on = false), done);
  };
  const addComputer = async (name) => {
    await page.click("[data-testid=open-add-computer]");
    await page.fill("input[name=computer-name]", name);
    if (!(await page.locator("[data-testid=computer-command]").textContent()).includes("点按钮后生成")) throw new Error("生成前没有占位");
    await page.click("[data-testid=generate-computer]");
    await page.waitForSelector("[data-testid=computer-token-warning]:has-text('关掉就看不到了')");
    return /tvc_[\w-]+/.exec(await page.locator("[data-testid=computer-command]").textContent())[0];
  };
  const row = (name) => page.locator("[data-testid=computer]", { hasText: name });
  let stopFirst;
  await step("添加一台电脑：命令只给一次，连上后马上看得到；能改名", async () => {
    await nav("有声版").click();
    // 手机上按钮在最下面、表单在最上面：点了要看得见，光标在名称里
    await page.setViewportSize({ width: 390, height: 600 });
    await page.click("[data-testid=open-add-computer]");
    await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "computer-name");
    if (!(await page.locator("input[name=computer-name]").evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }))) throw new Error("表单在屏幕外面");
    await shot("30-add-computer-mobile");
    await page.locator("[data-testid=add-computer]").getByRole("button", { name: "取消" }).click();
    await page.setViewportSize({ width: 1280, height: 900 });
    const token = await addComputer("Old Mac");
    await row("Old Mac").filter({ hasText: "还没连过" }).waitFor();
    await page.waitForSelector("[data-testid=computer-status]:has-text('还没连上')");
    await shot("30-add-computer");
    const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]));
    if (kept.includes("tvc_")) throw new Error("密钥存进了浏览器");
    stopFirst = fakeComputer(token, 250);
    await page.waitForSelector("[data-testid=computer-status]:has-text('已经连上了')");
    await page.click("[data-testid=finish-computer]");
    if ((await page.content()).includes("tvc_")) throw new Error("关掉后还看得到密钥");
    await row("Old Mac").locator("[data-testid=rename-computer]").click();
    await page.fill("input[name=new-computer-name]", "Study Mac");
    await page.click("[data-testid=save-computer-name]");
    await row("Study Mac").filter({ hasText: "随时可用" }).filter({ hasText: "2 个声音" }).waitFor();
  });
  await step("选电脑来转；断开后请人换一台，换之前说清要删几章", async () => {
    await nav("作品").click();
    await page.click("text=新建作品");
    await page.fill("[data-testid=new-work-form] input[name=title]", "转书测试");
    await page.click("[data-testid=new-work-form] button[type=submit]");
    await page.waitForSelector("[data-testid=work-header]");
    await page.setInputFiles("[data-testid=bulk-file]", `${dir}/book.epub`);
    await page.click("[data-testid=convert-work]");
    // 在线的电脑默认选上，声音是会念中文的那个
    await page.locator("[data-testid=source-option]", { hasText: "Study Mac" }).locator("input:checked").waitFor();
    await page.locator("[data-testid=voice-option][data-voice=lan] input:checked").waitFor({ state: "attached" });
    await page.locator("[data-testid=voice-option][data-voice=lan] [data-testid=sample-voice]").click();
    await page.waitForSelector("[data-testid=voice-option][data-voice=lan] [data-listening=playing]");
    await shot("31-convert-computer");
    await page.click("[data-testid=start-convert]:not([disabled])");
    await toast("开始转了");
    await row("Study Mac").filter({ hasText: "在转《转书测试》" }).waitFor();
    await page.waitForSelector("[data-testid=tts-job][data-job-status=running] [data-testid=job-status]:has-text('1 / 3 章')", { timeout: 90000 });
    await row("Study Mac").locator("[data-testid=disconnect-computer]").click();
    await page.getByRole("alertdialog").filter({ hasText: "没转完的 1 本会停在这里" }).waitFor();
    await confirmDialog();
    await jobCard.locator("[data-testid=job-offline]").filter({ hasText: "「Study Mac」已经断开了" }).waitFor();
    if (await jobCard.locator("[data-testid=resume-job], [data-testid=pause-job]").count()) throw new Error("断开了还能继续或暂停");
    if (await row("Study Mac").count()) throw new Error("断开了还列着");
    await shot("32-computer-gone");
    // 作品页也请人换一台，不写「在等电脑」
    await jobCard.getByRole("link", { name: "转书测试" }).click();
    await page.waitForSelector("[data-testid=conversion]:has-text('要换一台')");
    await page.locator("[data-testid=replace-conversion]").waitFor();
    await shot("32b-work-computer-gone");
    await nav("有声版").click();
    await stopFirst();
  });
  await step("谁先空出来谁转：不选声音，连上来的电脑接着转完", async () => {
    const token = await addComputer("Mini");
    await page.click("[data-testid=finish-computer]");
    await jobCard.locator("[data-testid=restart-job]").click();
    if (!(await page.locator("[data-testid=source-option]", { hasText: "Mini" }).locator("input").isDisabled())) throw new Error("没连过的电脑不该能选");
    await page.locator("[data-testid=source-option][data-source-id=any]").click();
    await page.waitForSelector("[data-testid=any-voice]");
    if (await page.locator("[data-testid=voice-option]").count()) throw new Error("不该能选声音");
    // 只有停下的那次转好的 1 章，没有完整的一份：别说「现在的有声书先留着」
    if (/先留着/.test(await page.locator("[data-testid=convert-form]").textContent())) throw new Error("没有以前的有声书，却说会留着");
    await shot("33-convert-any");
    const [req] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith("/tts/jobs") && r.method() === "POST"),
      (async () => {
        await page.click("[data-testid=start-convert]:not([disabled])");
        await page.getByRole("alertdialog").filter({ hasText: "已经转好的 1 章会删掉" }).waitFor();
        if (/以前完整转好/.test(await page.getByRole("alertdialog").textContent())) throw new Error("没有以前的有声书，却说不受影响");
        await confirmDialog();
      })(),
    ]);
    const body = req.postDataJSON();
    if (body.sourceId !== "any" || body.replace !== true || "voice" in body) throw new Error(JSON.stringify(body));
    await page.waitForSelector("[data-testid=tts-job][data-job-status=queued] [data-testid=job-note]:has-text('等哪台电脑先空出来')");
    const stop = fakeComputer(token, 5);
    await page.waitForSelector("[data-testid=tts-job][data-job-status=done] [data-testid=job-note]:has-text('Mini · Lan')", { timeout: 90000 });
    await stop();
    await row("Mini").locator("[data-testid=disconnect-computer]").click();
    await confirmDialog();
    await row("Mini").waitFor({ state: "detached" });
    await page.locator("[data-testid=tts-job][data-job-status=done]").filter({ hasText: "Mini" }).getByRole("link", { name: "转书测试" }).click();
    await page.click("[data-testid=delete-work]");
    await confirmDialog();
    await page.waitForFunction(() => location.hash === "#/works");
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
    page.evaluate(([p, method, body]) => fetch(`/admin/api${p}`, { method, headers: { "x-tingvia-admin": "1", "content-type": "application/json" }, body: body && JSON.stringify(body) }).then(async (r) => {
      if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`);
      return r.status === 204 ? null : r.json();
    }), [p, method, body]);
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
    await page.waitForSelector("[data-testid=work-header]");
    const list = await adminApi("/works", "GET");
    const n = (list.items ?? list).filter((w) => w.title === "失败演练").length;
    if (n !== 1) throw new Error(`建了 ${n} 部`);
  });
  await step("刷新失败：没保存的修改还在，有提示", async () => {
    await editMeta();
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
    await page.waitForSelector("[data-testid=work-header]");
    if (await page.getByRole("button", { name: "添加一集" }).count()) throw new Error("媒体库作品不应能新建集");
    if (await episodes.getByRole("button", { name: "更多操作" }).count()) throw new Error("媒体库作品的集不应有操作菜单");
    if ((await titles()) !== "第一章,第二章") throw new Error(await titles());
    await editMeta();
    await page.fill("[data-testid=work-form] input[name=title]", "手动改的书名");
    await page.click("[data-testid=save-work]");
    await page.waitForSelector("[data-testid=work-header]:has-text('手动改的书名')");
    await editMeta();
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
  // ───────────── Agent ─────────────

  /** 像 Agent 那样调 MCP 工具 */
  const mcp = async (token, name, args) => {
    const version = "2026-07-28";
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": version, "mcp-method": "tools/call", "mcp-name": name, authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} } } }),
    });
    if (res.status !== 200) return { status: res.status };
    const { result, error } = await res.json();
    if (error || result.isError) throw new Error(`${name}: ${JSON.stringify(error ?? result.content)}`);
    return JSON.parse(result.content[0].text);
  };
  let agentToken = "";
  await step("Agent：先选权限再生成命令，密钥只显示一次，连上后有提示", async () => {
    await nav("Agent").click();
    await page.waitForSelector("[data-testid=snippet]:has-text('点按钮后生成')");
    if (!(await page.locator("input[name=permission-view]").isDisabled())) throw new Error("查看应该总是允许");
    if (!(await page.locator("input[name=permission-organize]").isChecked()) || (await page.locator("input[name=permission-convert]").isChecked())) throw new Error("默认权限不对");
    const card = page.locator("[data-testid=connect-agent]");
    await card.getByRole("radio", { name: "Claude 桌面版" }).click();
    await page.waitForSelector("[data-testid=snippet]:has-text('mcpServers')");
    await card.getByRole("radio", { name: "Codex" }).click();
    await page.waitForSelector("[data-testid=snippet]:has-text('[mcp_servers.tingvia]')");
    await card.getByRole("radio", { name: "Claude Code" }).click();
    await page.fill("input[name=agent-name]", "测试的电脑");
    const [res] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/admin/api/agents") && r.request().method() === "POST"), page.click("[data-testid=generate-snippet]")]);
    const created = await res.json();
    agentToken = created.token;
    if (created.agent.permissions.join() !== "organize") throw new Error(`权限是 ${created.agent.permissions}`);
    await page.waitForSelector("[data-testid=token-warning]:has-text('关掉就看不到了')");
    const shown = await page.textContent("[data-testid=snippet]");
    if (shown !== created.connect[0].snippets.find((s) => s.client === "claude-code").text) throw new Error(`显示的命令和服务端给的不一样：${shown}`);
    const stored = await page.evaluate(() => location.href + JSON.stringify(localStorage) + JSON.stringify(sessionStorage));
    if (stored.includes(agentToken)) throw new Error("密钥存进了浏览器或网址");
    await shot("22-agent-created");
    await mcp(agentToken, "library_overview", {});
    await page.waitForSelector("[data-testid=connect-status]:has-text('已经连上了')");
    await page.click("[data-testid=finish-connect]");
    await page.waitForSelector("[data-testid=token-warning]", { state: "detached" });
    if ((await page.content()).includes(agentToken)) throw new Error("关掉以后页面上还有密钥");
  });
  const EVIL = "<img src=x onerror=window.__hit=1>整理书名";
  let audioId = "";
  let ebookId = "";
  await step("Agent：改动记录按纯文本显示，后来自己改过的撤销时保留", async () => {
    // 两部作品：媒体库里的有声书，和一部只有电子书的
    await nav("作品").click();
    await page.getByRole("button", { name: "新建作品" }).click();
    await page.fill("[data-testid=new-work-form] input[name=title]", "配对用的电子书");
    await page.click("[data-testid=new-work-form] button[type=submit]");
    await page.waitForSelector("[data-testid=work-header]");
    ebookId = await page.evaluate(() => location.hash.split("/").pop());
    await page.setInputFiles("[data-testid=bulk-file]", `${dir}/book.epub`);
    await parts("ebook").filter({ hasText: "book.epub" }).waitFor();
    const { works } = await mcp(agentToken, "search_works", {});
    audioId = works.find((w) => w.title === "第一卷 雨夜").id ?? works.find((w) => w.title === "第一卷 雨夜").work_id;
    const { batch_id } = await mcp(agentToken, "start_batch", { title: EVIL, note: "补上作者" });
    await mcp(agentToken, "update_works", { batch_id, updates: [{ work_id: audioId, title: "雨夜", author: "佚名" }, { work_id: ebookId, author: "佚名" }] });
    // 自己又改了书名
    await page.goto(`${base}/admin/#/works/${audioId}`);
    await editMeta();
    await page.fill("[data-testid=work-form] input[name=title]", "雨夜（自己改的）");
    await page.click("[data-testid=save-work]");
    await page.waitForSelector("[data-testid=work-header]:has-text('自己改的')");
    await nav("Agent").click();
    await page.click("[data-testid=open-changes]");
    await page.locator("[data-testid=batch-detail] h2", { hasText: EVIL }).waitFor();
    if (await page.evaluate(() => window.__hit)) throw new Error("标题被当成 HTML 执行了");
    await page.waitForSelector("[data-testid=change][data-state=kept]:has-text('你又改成：雨夜（自己改的）')");
    await page.waitForSelector("[data-testid=kept-note]:has-text('其中 1 部你后来自己又改过')");
    await shot("23-changes");
    await page.click("[data-testid=undo-batch]");
    await confirmDialog();
    await toast("撤销了 2 部，1 部有保留");
    await page.waitForSelector("[data-testid=batch-detail] [data-testid=batch-status]:has-text('撤销了一部分')");
    if ((await page.locator("[data-testid=change][data-state=undone]").count()) !== 2) throw new Error("应该撤销 2 处");
    if (await page.locator("[data-testid=undo-batch]").count()) throw new Error("没有能撤的了，按钮还在");
    await page.goto(`${base}/admin/#/works/${audioId}`);
    await page.waitForSelector("[data-testid=work-header]:has-text('自己改的')");
    if ((await page.textContent("[data-testid=work-header]")).includes("佚名")) throw new Error("作者没有撤销");
  });
  await step("Agent：配好的电子书两边都看得出来，能取消配对", async () => {
    const { batch_id } = await mcp(agentToken, "start_batch", { title: "配对" });
    await mcp(agentToken, "pair_ebook", { batch_id, work_id: audioId, ebook_work_id: ebookId });
    await page.goto(`${base}/admin/#/works/${ebookId}`);
    await page.reload();
    await page.waitForSelector("[data-testid=paired-into]:has-text('自己改的')");
    if (await page.locator("[data-testid=convert-work]").count()) throw new Error("配走的电子书还能转");
    await page.locator("[data-testid=paired-into]").getByRole("button", { name: "去看那一部" }).click();
    await parts("ebook").filter({ hasText: "从《配对用的电子书》配过来的" }).waitFor();
    await shot("24-paired");
    await page.click("[data-testid=unpair-ebook]");
    await confirmDialog();
    await parts("ebook").filter({ hasText: "没有电子书" }).waitFor();
    await page.goto(`${base}/admin/#/works/${ebookId}`);
    await page.locator("[data-testid=convert-work]").waitFor();
    if (await page.locator("[data-testid=paired-into]").count()) throw new Error("取消后还显示配对");
  });
  const openWork = async (id) => {
    await page.goto(`${base}/admin/#/works/${id}`);
    await page.reload();
    await page.waitForSelector("[data-testid=work-header]");
  };
  const openBatch = async (id) => {
    await page.goto(`${base}/admin/#/agents/changes/${id}`);
    await page.reload();
    await page.waitForSelector("[data-testid=batch-detail]");
  };
  await step("手动配对：选书能搜索，说清后果；有好几份文档时要选一份", async () => {
    const many = (await adminApi("/works", "POST", { title: "两份文档", kind: "ebook" })).id;
    await openWork(many);
    await page.setInputFiles("[data-testid=bulk-file]", [`${dir}/handout.pdf`, `${dir}/notes.pdf`]);
    await page.waitForFunction(() => /handout/.test(document.body.textContent) && /notes/.test(document.body.textContent));
    await openWork(audioId);
    await page.click("[data-testid=pair-ebook]");
    await page.waitForSelector("[data-testid=pair-note]:has-text('随时能取消配对')");
    if (!(await page.locator("[data-testid=save-pair]").isDisabled())) throw new Error("没选书就能配");
    await page.fill("[data-testid=work-search]", "两份");
    await page.waitForFunction(() => document.querySelectorAll("[data-testid=work-option]").length === 1);
    await page.click("[data-testid=work-option]");
    await page.waitForSelector("select[name=pair-document]");
    if (!(await page.locator("[data-testid=save-pair]").isDisabled())) throw new Error("没选哪一份就能配");
    await page.selectOption("select[name=pair-document]", { index: 1 });
    if (await page.locator("[data-testid=save-pair]").isDisabled()) throw new Error("选好了还不能配");
    await page.getByRole("button", { name: "换一部" }).click();
    await page.fill("[data-testid=work-search]", "配对用");
    await page.click("[data-testid=work-option]");
    await shot("25-pair");
    await page.click("[data-testid=save-pair]");
    await toast("已配好");
    await parts("ebook").filter({ hasText: "从《配对用的电子书》配过来的" }).waitFor();
    if (await page.locator("[data-testid=pair-ebook]").count()) throw new Error("配好了还能再配");
    await adminApi(`/works/${many}`, "DELETE");
  });
  await step("配对没有生效：有一边不在了，两边都说明", async () => {
    await adminApi(`/works/${audioId}`, "DELETE");
    await openWork(ebookId);
    await page.waitForSelector("[data-testid=paired-into]:has-text('配对没有生效')");
    if (await page.locator("[data-testid=paired-into]").getByRole("button", { name: "去看那一部" }).count()) throw new Error("那部已经不在，还能点过去");
    await shot("26-pair-inactive");
    await adminApi(`/works/${audioId}/unhide`, "POST");
    await openWork(ebookId);
    await page.waitForSelector("[data-testid=paired-into]:has-text('已经配给')");
    // 反过来：电子书那部被删掉
    const gone = (await adminApi("/works", "POST", { title: "会删掉的电子书", kind: "ebook" })).id;
    await openWork(gone);
    await page.setInputFiles("[data-testid=bulk-file]", `${dir}/book.epub`);
    await parts("ebook").filter({ hasText: "book.epub" }).waitFor();
    await adminApi(`/works/${audioId}/paired-ebook`, "DELETE");
    await adminApi(`/works/${audioId}/paired-ebook`, "PUT", { ebookWorkId: gone });
    await adminApi(`/works/${gone}`, "DELETE");
    await openWork(audioId);
    await parts("ebook").filter({ hasText: "配对没有生效" }).filter({ hasText: "那份电子书已经不在" }).waitFor();
    if (await parts("ebook").getByRole("link").count()) throw new Error("电子书已经删了，书名还能点");
    await shot("27-pair-inactive-audio");
    await page.click("[data-testid=unpair-ebook]");
    await confirmDialog();
    await page.waitForSelector("[data-testid=pair-ebook]");
  });
  await step("撤销时有改不回去的：说明几部没改回去", async () => {
    // Agent 取消了配对，之后那本电子书没了：撤销没法再配回去
    await adminApi(`/works/${audioId}/paired-ebook`, "PUT", { ebookWorkId: ebookId });
    const { batch_id } = await mcp(agentToken, "start_batch", { title: "拆开配对" });
    await mcp(agentToken, "unpair_ebook", { batch_id, work_id: audioId });
    await adminApi(`/works/${ebookId}`, "DELETE");
    await openBatch(batch_id);
    await page.click("[data-testid=undo-batch]");
    await confirmDialog();
    await page.waitForSelector("[data-testid=undo-failed]:has-text('有 1 部没能改回去')");
    await shot("28-undo-failed");
  });
  await step("改动记录翻页：一批改了很多部、有很多批", async () => {
    const ids = [];
    for (let i = 0; i < 53; i++) ids.push((await adminApi("/works", "POST", { title: `翻页 ${i}`, kind: "audiobook" })).id);
    const { batch_id } = await mcp(agentToken, "start_batch", { title: "很多部" });
    await mcp(agentToken, "update_works", { batch_id, updates: ids.map((work_id) => ({ work_id, author: "佚名" })) });
    for (let i = 0; i < 52; i++) {
      const b = await mcp(agentToken, "start_batch", { title: `第 ${i} 批` });
      await mcp(agentToken, "update_works", { batch_id: b.batch_id, updates: [{ work_id: ids[0], narrator: `演播 ${i}` }] });
    }
    const rows = (testid, n) => page.waitForFunction(([t, c]) => document.querySelectorAll(`[data-testid=${t}]`).length === c, [testid, n]);
    await openBatch(batch_id);
    await rows("change", 50);
    await page.click("[data-testid=more-works]:has-text('再看 3 部')");
    await rows("change", 53);
    await page.waitForSelector("[data-testid=more-works]", { state: "detached" });
    const total = await page.evaluate(async () => {
      let n = 0;
      for (let cursor = ""; cursor != null; ) {
        const r = await (await fetch(`/admin/api/agents/batches${cursor && `?cursor=${cursor}`}`)).json();
        n += r.items.length;
        cursor = r.nextCursor;
      }
      return n;
    });
    await rows("batch", 50);
    await page.getByRole("button", { name: "看更早的" }).click();
    await rows("batch", total);
    // 翻过页以后撤销：数目对得上
    await page.click("[data-testid=undo-batch]:has-text('撤销这 53 部')");
    await confirmDialog();
    await toast("撤销了 53 部");
    await page.waitForSelector("[data-testid=batch-detail] [data-testid=batch-status]:has-text('已撤销')");
    for (const id of ids) await adminApi(`/works/${id}`, "DELETE");
  });
  await step("Agent：服务器有好几个地址时能选从哪里连", async () => {
    const before = await adminApi("/settings", "GET");
    await adminApi("/settings", "PATCH", { publicUrl: "https://books.example.com", lanUrls: ["http://192.168.7.7:8080"] });
    await page.goto(`${base}/admin/#/agents`);
    await page.reload();
    await page.waitForSelector("select[name=agent-url]");
    await page.waitForSelector("[data-testid=snippet]:has-text('http://192.168.7.7:8080/mcp')");
    const value = await page.locator("select[name=agent-url] option", { hasText: "外网" }).getAttribute("value");
    await page.selectOption("select[name=agent-url]", value);
    await page.waitForSelector("[data-testid=snippet]:has-text('https://books.example.com/mcp')");
    await shot("29-agent-addresses");
    await adminApi("/settings", "PATCH", { publicUrl: before.publicUrl, lanUrls: before.lanUrls });
    // 恢复原样，不影响后面的步骤
    await openWork(audioId);
    await editMeta();
    await page.click("[data-testid=reset-overrides]");
    await page.waitForSelector("[data-testid=work-form] input[value='第一卷 雨夜']");
  });
  // ───────────── 文字跟着录音走（假听写 scripts/fake-asr.ts） ─────────────
  const flag = (name, on) => (on ? fs.writeFileSync(path.join(followDir, name), "") : fs.rmSync(path.join(followDir, name), { force: true }));
  const follow = page.locator("[data-testid=follow]");
  const followIs = (status) => page.waitForSelector(`[data-testid=follow][data-follow-status=${status}]`, { timeout: 60000 });
  const noJargon = async () => {
    const hit = /对齐|识别|时间轴|转写|align|recogni|timeline|transcri/i.exec(await page.locator("main").innerText());
    if (hit) throw new Error(`界面里出现了「${hit[0]}」`);
  };
  let followLibrary, lighthouse, tide, script;
  await step("文字跟着录音走：说明、开始、按录音时长的进度、暂停和继续", async () => {
    followLibrary = (await adminApi("/libraries", "POST", { path: path.join(followDir, "lib"), name: "跟读", depth: 1 })).id;
    let works = [];
    for (let i = 0; i < 100 && works.length < 3; i++) {
      await page.waitForTimeout(300);
      works = (await adminApi("/works", "GET")).items.filter((w) => ["灯塔", "潮汐", "讲稿"].includes(w.title));
    }
    [lighthouse, tide, script] = ["灯塔", "潮汐", "讲稿"].map((x) => works.find((w) => w.title === x).id);
    // 时长要读完文件才有
    for (let i = 0; i < 100 && (await adminApi(`/works/${lighthouse}/follow`, "GET")).total < 36000; i++) await page.waitForTimeout(300);
    await openWork(lighthouse);
    await followIs("none");
    const note = await page.locator("[data-testid=follow-note]").innerText();
    for (const x of ["不会传出去", "370 MB", "130 MB", "一个多小时"]) if (!note.includes(x)) throw new Error(`说明里没有「${x}」`);
    await noJargon();
    await shot("34-follow-start");
    flag("hold", true);
    await page.click("[data-testid=follow-start]");
    await followIs("running");
    await page.waitForSelector("[data-testid=follow-progress]:has-text('已处理 1 小时 / 共 10 小时')", { timeout: 60000 });
    await page.waitForSelector("[data-testid=follow-progress]:has-text('还要')", { timeout: 60000 });
    await page.click("[data-testid=follow-toggle]");
    await page.locator("[data-testid=follow-file][data-state=running]", { hasText: "别的书" }).waitFor();
    await noJargon();
    await shot("35-follow-running");
    await page.click("[data-testid=follow-pause]");
    await followIs("paused");
    await shot("36-follow-paused");
    await page.click("[data-testid=follow-resume]");
    await followIs("running");
    await page.waitForSelector("[data-testid=follow-progress]:has-text('已处理 1 小时')");
  });
  await step("有声版：这台服务器在忙「文字跟着录音走」时，说明转书为什么在等", async () => {
    // 排在后面的另一部，和一本用这台服务器转的书
    await openWork(tide);
    await followIs("none");
    await page.click("[data-testid=follow-start]");
    await followIs("queued");
    await follow.filter({ hasText: "一次只做一件事" }).waitFor();
    await shot("37-follow-queued");
    const book = (await adminApi("/works", "POST", { title: "转书测试", kind: "ebook" })).id;
    await openWork(book);
    await page.setInputFiles("[data-testid=bulk-file]", `${dir}/book.epub`);
    await page.locator("[data-testid=convert-work]").waitFor();
    const { assetId } = (await adminApi(`/works/${book}`, "GET")).ebook;
    const voice = (await adminApi("/tts/sources/builtin/voices", "GET")).items[0].id;
    const job = await adminApi("/tts/jobs", "POST", { assetId, sourceId: "builtin", voice });
    await page.goto(`${base}/admin/#/tts`);
    await page.reload();
    const queue = page.locator("[data-testid=follow-queue]");
    await queue.filter({ hasText: "要等排在前面的做完才开始转" }).filter({ hasText: "灯塔" }).filter({ hasText: "潮汐" }).waitFor();
    await page.locator("[data-testid=tts-job][data-job-status=queued]").filter({ hasText: "要先等《灯塔》的「文字跟着录音走」做完" }).waitFor();
    await page.locator("[data-testid=worker][data-source-id=builtin]").filter({ hasText: "在忙别的" }).waitFor();
    await noJargon();
    await shot("38-tts-waits-for-follow");
    await adminApi(`/tts/jobs/${job.id}/cancel`, "POST");
    await adminApi(`/works/${book}`, "DELETE");
    // 取消排着的那部：问一声，录音和电子书不动
    await openWork(tide);
    await followIs("queued");
    await page.click("[data-testid=follow-remove]");
    await page.getByRole("alertdialog").filter({ hasText: "录音和电子书都不动" }).waitFor();
    await confirmDialog();
    await followIs("none");
  });
  await step("文字跟着录音走：做完了，有对不上、出错的就说清楚；再试一次；全对上", async () => {
    flag("hold", false);
    await openWork(lighthouse);
    await followIs("done");
    await page.waitForSelector("[data-testid=follow-result]:has-text('对上了 100%')");
    await page.waitForSelector("[data-testid=follow-problems]:has-text('1 个录音没有启用，1 个录音出了错')");
    await page.locator("[data-testid=follow-file][data-state=mismatch]", { hasText: "别的书" }).filter({ hasText: "这个录音和电子书对不上，没有启用" }).waitFor();
    await page.locator("[data-testid=follow-file][data-state=error]", { hasText: "坏掉的" }).filter({ hasText: "这个录音文件打不开，可能已经损坏" }).waitFor();
    if ((await page.locator("[data-testid=follow-file][data-state=done]").count()) !== 3) throw new Error("对上的不是 3 个");
    await noJargon();
    await shot("39-follow-partial");
    flag("fixed", true);
    await page.click("[data-testid=follow-retry]");
    await page.waitForSelector("[data-testid=follow-problems]:not(:has-text('出了错'))", { timeout: 60000 });
    await followIs("done");
    if (await page.locator("[data-testid=follow-retry]").count()) throw new Error("没有出错的还能再试");
    await openWork(tide);
    await followIs("none");
    await page.click("[data-testid=follow-start]");
    await followIs("done");
    await page.waitForSelector("[data-testid=follow-result]:has-text('对上了 100%')");
    if (await page.locator("[data-testid=follow-problems], [data-testid=follow-files]").count()) throw new Error("全对上了还列问题");
    await shot("40-follow-done");
    await page.click("[data-testid=follow-remove]");
    await page.getByRole("alertdialog").filter({ hasText: "录音和电子书都不动" }).waitFor();
    await shot("41-follow-delete");
    await confirmDialog();
    await followIs("none");
  });
  await step("文字跟着录音走：不能做的说原因；下载中、整个停下来；没电子书的引导去配一本", async () => {
    await openWork(script);
    if (!(await adminApi(`/works/${script}`, "GET")).ebook) {
      await page.click("[data-testid=choose-ebook]");
      await page.locator("[data-testid=move-document]").first().click();
      await page.locator("input[type=radio][value=book]").check();
      await page.getByRole("dialog").getByRole("button", { name: "保存" }).click();
    }
    await page.waitForSelector("[data-testid=follow-reason]:has-text('电子书不是 EPUB')");
    if (await follow.getByRole("button").count()) throw new Error("不能做却有按钮");
    await shot("42-follow-not-epub");
    // 下载中、停下来：真的要下几百 MB、弄坏环境才有，用假的回答
    const real = await adminApi(`/works/${tide}/follow`, "GET");
    let fake;
    const mock = (r) => r.fulfill({ json: { ...real, ...fake } });
    await page.route(`**/admin/api/works/${tide}/follow`, mock);
    fake = { status: "downloading" };
    await openWork(tide);
    await followIs("downloading");
    await follow.filter({ hasText: "正在下载语音模型" }).waitFor();
    await shot("43-follow-downloading");
    fake = { status: "error", message: "下载模型失败：连接超时" };
    await openWork(tide);
    await page.waitForSelector("[data-testid=follow-error]:has-text('下载模型失败')");
    await page.locator("[data-testid=follow-retry]").waitFor();
    await shot("44-follow-error");
    fake = { available: false, reason: "unsupported", message: "内存不够：「文字跟着录音走」要求至少 2 GB 内存", files: [] };
    await openWork(tide);
    await page.waitForSelector("[data-testid=follow-reason]:has-text('至少 2 GB 内存')");
    await page.unroute(`**/admin/api/works/${tide}/follow`, mock);
    // 没有电子书：先引导去配，配好就出现
    await openWork(audioId);
    await page.waitForSelector("[data-testid=follow-hint]");
    if (await follow.count()) throw new Error("没有电子书却有入口");
    const spare = (await adminApi("/works", "POST", { title: "配对用的电子书", kind: "ebook" })).id;
    await openWork(spare);
    await page.setInputFiles("[data-testid=bulk-file]", `${dir}/book.epub`);
    await parts("ebook").filter({ hasText: "book.epub" }).waitFor();
    await openWork(audioId);
    await page.click("[data-testid=pair-ebook]");
    await page.fill("[data-testid=work-search]", "配对用");
    await page.click("[data-testid=work-option]");
    await page.click("[data-testid=save-pair]");
    await followIs("none");
    await page.locator("[data-testid=follow-start]").waitFor();
    await adminApi(`/works/${audioId}/paired-ebook`, "DELETE");
    await adminApi(`/works/${spare}`, "DELETE");
    await adminApi(`/libraries/${followLibrary}`, "DELETE");
    // 上面是绕过页面删的：重新加载，后面的步骤才看不到它们
    await page.reload();
  });

  await step("Agent：断开后密钥马上失效，改动记录还在", async () => {
    await nav("Agent").click();
    await page.locator("[data-testid=agent]", { hasText: "测试的电脑" }).locator("[data-testid=disconnect-agent]").click();
    await confirmDialog();
    await page.locator("[data-testid=agent]", { hasText: "测试的电脑" }).waitFor({ state: "detached" });
    const after = await mcp(agentToken, "library_overview", {});
    if (after.status !== 401) throw new Error(`断开后还能用：${JSON.stringify(after)}`);
    await page.click("[data-testid=open-changes]");
    await page.waitForFunction(() => document.querySelectorAll("[data-testid=batch]").length > 2);
  });

  await step("公告：发布、链接作品、撤下、重新发布", async () => {
    await nav("首页运营").click();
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

  await step("不是中文、英文的书：提醒念出来可能不对，照样能转；桌面、手机宽度，中英文", async () => {
    await nav("作品").click();
    await page.getByRole("button", { name: "新建作品" }).click();
    await page.fill("[data-testid=new-work-form] input[name=title]", "Le Phare");
    await page.click("[data-testid=new-work-form] button[type=submit]");
    await page.waitForSelector("[data-testid=work-header]");
    await page.setInputFiles("[data-testid=bulk-file]", `${dir}/french.epub`);
    await page.locator("[data-testid=convert-work]").click();
    await page.locator("[data-testid=foreign-language]").waitFor();
    const { href } = await page.evaluate(() => ({ href: location.href }));
    const storageState = await page.context().storageState();
    for (const [locale, text] of [["zh-CN", "这本书看着不是中文或英文，念出来可能不对"], ["en-US", "This book doesn't look like Chinese or English"]])
      for (const width of [1280, 390]) {
        const ctx = await browser.newContext({ viewport: { width, height: 844 }, locale, storageState, reducedMotion: "reduce" });
        const p = await ctx.newPage();
        await p.goto(href);
        await p.locator("[data-testid=foreign-language]").filter({ hasText: text }).waitFor();
        await p.locator("[data-testid=start-convert]:not([disabled])").waitFor();
        await p.screenshot({ path: `${shots}/admin-19-foreign-${locale}-${width}.png`, fullPage: true });
        const wide = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
        await ctx.close();
        if (wide) throw new Error(`${locale} ${width} 横向溢出`);
      }
    await page.goBack();
    await page.click("[data-testid=delete-work]");
    await confirmDialog();
    await page.waitForFunction(() => location.hash === "#/works");
  });

  await step("手机宽度无横向滚动", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [name, link, wait] of [
      ["作品", "作品", "[data-testid=work-tile]"],
      ["设备与邀请", "设备与邀请", "[data-testid=invite-form]"],
      ["媒体库", "媒体库", "[data-testid=library]"],
      ["首页运营", "首页运营", "[data-testid=notice-item], [data-testid=featured-item]"],
      ["有声版", "有声版", "[data-testid=tts-job]"],
      ["Agent", "Agent", "[data-testid=connect-agent]"],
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
  const userContent = ["失败演练", "浏览器测试服", "浏览器测试作品", "本地测试", "转书测试", "我的有声书", "测试的电脑", "<img src=x onerror=window.__hit=1>整理书名", "补上作者", "配对用的电子书", "雨夜（自己改的）", "佚名", "第一卷 雨夜", "第一章 · 潮汐", "第二章 · 守夜", "第三章 · 归来", "第一章", "第二章", "改过的推荐语", "从第一章听起", "第二条推荐", "周末维护", "上新了", "周六晚上停机一小时。", "已下载的内容不受影响。", "家人", library];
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
    ["Audiobooks", "Audiobooks", "[data-testid=tts-job]"],
    ["Agents", "Agents", "[data-testid=connect-agent]"],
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
    await page.waitForSelector("[data-testid=work-header]");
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
    await page.waitForSelector("[data-testid=work-header]");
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
  await step("英文：各页面手机宽度无横向滚动", async () => {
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
