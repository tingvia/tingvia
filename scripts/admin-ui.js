// 在无头浏览器里把管理后台完整点一遍。由 scripts/admin-ui.sh 调用：
//   node admin-ui.js <服务端地址> <管理员密码> <测试文件目录> <截图目录>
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
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const problems = [];
  // 未登录、错误密码产生的 401 / 403 是预期内的，其余控制台错误都算问题
  page.on("console", (m) => m.type() === "error" && !/status of 40[13]/.test(m.text()) && problems.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  const dialogs = [];
  page.on("dialog", async (d) => {
    dialogs.push(`${d.type()}: ${d.message()}`);
    d.type() === "prompt" ? await d.accept("改名后的第一集") : await d.accept();
  });
  const step = async (name, fn) => {
    try { await fn(); console.log(`✔ ${name}`); }
    catch (e) { console.log(`✘ ${name}: ${e.message.split("\n")[0]}`); problems.push(name); await page.screenshot({ path: `${shots}/fail-${name}.png` }); }
  };
  const shot = (n) => page.screenshot({ path: `${shots}/admin-${n}.png`, fullPage: true });

  await page.goto(`${base}/admin/`);
  await step("错误密码提示", async () => {
    await page.fill("input[name=password]", "wrong-password");
    await page.click("#login-form button");
    await page.waitForFunction(() => document.querySelector("#login-error").textContent.length > 0);
  });
  await step("登录", async () => {
    await page.fill("input[name=password]", password);
    await page.click("#login-form button");
    await page.waitForSelector("#shell:not([hidden])");
    await page.waitForSelector("#new-work");
  });
  await shot("1-works-empty");

  await step("新建作品", async () => {
    await page.click("#new-work");
    await page.fill("#new-work-form input[name=title]", "浏览器测试作品");
    await page.fill("#new-work-form input[name=author]", "测试作者");
    await page.selectOption("#new-work-form select[name=kind]", "course");
    await page.click("#new-work-form button[type=submit]");
    await page.waitForSelector("#work-form");
  });
  await step("编辑元数据并保存", async () => {
    await page.fill("#work-form input[name=subtitle]", "副标题");
    await page.fill("#work-form input[name=tags]", "测试，课程, 示例");
    await page.fill("#work-form textarea[name=description]", "<b>不应被当作 HTML</b>");
    await page.click("#work-form button[type=submit]");
    await page.waitForFunction(() => true);
    await page.waitForTimeout(300);
    if (!dialogs.some((d) => d.includes("已保存"))) throw new Error("没有保存提示");
  });
  await step("上传封面", async () => {
    await page.setInputFiles("#cover-file", `${dir}/cover.png`);
    await page.waitForFunction(() => document.querySelector("#cover").style.backgroundImage.includes("cover"));
  });
  await step("添加一集并上传资源", async () => {
    await page.fill("#new-episode input[name=title]", "第一集");
    await page.click("#new-episode button");
    await page.waitForSelector(".episode");
    await page.setInputFiles(".episode input[type=file]", `${dir}/a1.m4a`);
    await page.waitForSelector(".episode .asset");
  });
  await step("批量建集", async () => {
    await page.setInputFiles("#bulk-file", [`${dir}/b2.m4a`, `${dir}/b1.m4a`]);
    await page.waitForFunction(() => document.querySelectorAll(".episode").length === 3, null, { timeout: 15000 });
    const titles = await page.$$eval(".ep-title", (els) => els.map((e) => e.textContent));
    if (titles.join() !== "第一集,b1,b2") throw new Error(`顺序不对：${titles}`);
  });
  await step("修改资源角色和时间轴组", async () => {
    await page.selectOption(".episode >> nth=1 >> select[name=role]", "variant");
    await page.waitForTimeout(300);
    await page.fill(".episode >> nth=1 >> input[name=timelineGroup]", "g1");
    await page.press(".episode >> nth=1 >> input[name=timelineGroup]", "Tab");
    await page.waitForFunction(() => document.querySelectorAll(".episode")[1].querySelector("input[name=timelineGroup]").value === "g1");
  });
  await step("调整顺序", async () => {
    await page.click(".episode >> nth=2 >> button[data-act=up]");
    await page.waitForFunction(() => [...document.querySelectorAll(".ep-title")].map((e) => e.textContent).join() === "第一集,b2,b1");
  });
  await step("重命名一集", async () => {
    await page.click(".episode >> nth=0 >> button[data-act=rename]");
    await page.waitForFunction(() => document.querySelector(".ep-title").textContent === "改名后的第一集");
  });
  await step("删除资源和一集", async () => {
    await page.click(".episode >> nth=2 >> button[data-act=delete-asset]");
    await page.waitForFunction(() => document.querySelectorAll(".episode")[2].querySelectorAll(".asset").length === 0);
    await page.click(".episode >> nth=2 >> button[data-act=delete-ep]");
    await page.waitForFunction(() => document.querySelectorAll(".episode").length === 2);
  });
  await step("简介按文本显示（不注入 HTML）", async () => {
    const v = await page.$eval("#work-form textarea", (t) => t.value);
    if (v !== "<b>不应被当作 HTML</b>") throw new Error(v);
  });
  await shot("2-work-detail");

  await step("作品列表显示封面和集数", async () => {
    await page.click("text=← 全部作品");
    await page.waitForSelector(".work-tile");
    const meta = await page.textContent(".work-tile .meta");
    if (!meta.includes("2 集")) throw new Error(meta);
  });
  await shot("3-works");

  await step("生成邀请并显示二维码", async () => {
    await page.click("header a[href='#/access']");
    await page.waitForSelector("#invite-form");
    await page.fill("#invite-form input[name=label]", "家人");
    await page.click("#invite-form button");
    await page.waitForSelector("#new-invite .qr svg");
  });
  await shot("4-access");
  await step("撤销邀请", async () => {
    await page.click("button[data-revoke]");
    await page.waitForFunction(() => document.body.textContent.includes("已撤销"));
  });

  await step("修改服务器名称", async () => {
    await page.click("header a[href='#/settings']");
    await page.waitForSelector("#settings-form");
    await page.fill("#settings-form input[name=name]", "浏览器测试服");
    await page.click("#settings-form button[type=submit]");
    await page.waitForFunction(() => document.querySelector("#server-name").textContent === "浏览器测试服");
  });
  await step("设置对外地址和局域网地址，二维码带上两个地址", async () => {
    await page.fill("#settings-form input[name=publicUrl]", "https://audio.example.com");
    await page.fill("#settings-form textarea[name=lanUrls]", "http://192.168.1.10:8080");
    await page.click("#settings-form button[type=submit]");
    await page.waitForFunction(() => /audio\.example\.com（外网）、http:\/\/192\.168\.1\.10:8080（局域网）/.test(document.querySelector("#addresses").textContent));
  });
  await shot("6b-addresses");
  await step("切到公开模式并显示公开二维码", async () => {
    await page.check("input[name=accessMode][value=public]");
    if (await page.isHidden("#public-warn")) throw new Error("没有显示公开模式警告");
    await page.click("#settings-form button[type=submit]");
    await page.waitForTimeout(300);
    await page.click("header a[href='#/access']");
    await page.waitForSelector("#public-qr svg");
  });
  await shot("5-public");
  await step("切回邀请模式", async () => {
    await page.click("header a[href='#/settings']");
    await page.check("input[name=accessMode][value=invite]");
    await page.click("#settings-form button[type=submit]");
    await page.waitForTimeout(300);
  });
  await shot("6-settings");
  await step("修改密码：旧密码错误被拒绝", async () => {
    const n = dialogs.length;
    await page.fill("#password-form input[name=current]", "not-the-password");
    await page.fill("#password-form input[name=next]", "new-password-123");
    await page.click("#password-form button");
    await page.waitForFunction((n) => true, n);
    await page.waitForTimeout(300);
    if (dialogs.length === n || dialogs.at(-1).includes("已修改")) throw new Error(dialogs.at(-1));
  });
  await step("修改密码", async () => {
    await page.fill("#password-form input[name=current]", password);
    await page.fill("#password-form input[name=next]", "new-password-123");
    await page.click("#password-form button");
    await page.waitForTimeout(300);
    if (!dialogs.at(-1).includes("已修改")) throw new Error(dialogs.at(-1));
  });
  await step("退出后用新密码登录", async () => {
    await page.click("#logout");
    await page.waitForSelector("#login:not([hidden])");
    await page.fill("input[name=password]", "new-password-123");
    await page.click("#login-form button");
    await page.waitForSelector("#shell:not([hidden])");
  });
  await step("删除作品", async () => {
    await page.click("header a[href='#/works']");
    await page.click(".work-tile");
    await page.click("#delete-work");
    await page.waitForFunction(() => location.hash === "#/works" && document.querySelectorAll(".work-tile").length === 0);
  });
  await step("媒体库：用目录选择器添加目录并扫描", async () => {
    await page.click("header a[href='#/libraries']");
    await page.waitForSelector("#new-library");
    await page.click("#new-library");
    await page.fill("#add-library input[name=path]", require("path").dirname(library));
    await page.click("#browse");
    await page.click(`#picker [data-dir="${library}"]`);
    await page.waitForFunction((p) => document.querySelector("#add-library input[name=path]").value === p, library);
    await page.click("#picker [data-pick-close]");
    await page.click("#add-library button[type=submit]");
    await page.waitForFunction(() => {
      const card = document.querySelector(".library");
      return card && /1 部作品 · 2 个文件/.test(card.textContent) && /正常/.test(card.querySelector("h3").textContent);
    }, null, { timeout: 15000 });
  });
  await shot("8-libraries");
  await step("媒体库作品：列表有标记，详情只读，改标题后可恢复成扫描结果", async () => {
    await page.click("header a[href='#/works']");
    await page.waitForSelector(".work-tile .badge");
    await page.click(".work-tile");
    await page.waitForSelector(".note");
    if (await page.isVisible("#new-episode")) throw new Error("媒体库作品不应能新建集");
    if ((await page.$$(".episode button")).length > 0) throw new Error("媒体库作品的集不应有操作按钮");
    const titles = await page.$$eval(".ep-title", (els) => els.map((e) => e.textContent));
    if (titles.join() !== "第一章,第二章") throw new Error(titles.join());
    await page.fill("#work-form input[name=title]", "手动改的书名");
    await page.click("#work-form button[type=submit]");
    await page.waitForTimeout(300);
    await page.click("text=← 全部作品");
    await page.click(".work-tile");
    await page.waitForSelector("#reset-overrides");
    const note = await page.textContent(".note");
    if (!/已手动修改：标题\s*恢复成扫描结果/.test(note)) throw new Error(note);
    await shot("9-library-work");
    await page.click("#reset-overrides");
    await page.waitForFunction(() => document.querySelector("#work-form input[name=title]").value === "第一卷 雨夜" && !document.querySelector("#reset-overrides"));
  });
  await step("媒体库作品：隐藏后在媒体库页恢复", async () => {
    await page.click("#delete-work");
    await page.waitForFunction(() => location.hash === "#/works" && document.querySelectorAll(".work-tile").length === 0);
    await page.click("header a[href='#/libraries']");
    await page.click("[data-unhide]");
    await page.waitForFunction(() => !document.querySelector("[data-unhide]"));
    await page.click("header a[href='#/works']");
    await page.waitForSelector(".work-tile");
  });
  await step("媒体库设置：改名称和作品层级、立即扫描", async () => {
    await page.click("header a[href='#/libraries']");
    await page.click(".library [data-act=edit]");
    await page.fill(".lib-edit input[name=name]", "我的有声书");
    await page.selectOption(".lib-edit select[name=depth]", "2");
    await page.click(".lib-edit button[type=submit]");
    await page.waitForFunction(() => /我的有声书/.test(document.querySelector(".library h3").textContent) && /作品层级 2/.test(document.querySelector(".library").textContent), null, { timeout: 15000 });
    await page.selectOption(".lib-edit select[name=depth]", "1").catch(() => {});
    await page.click(".library [data-act=edit]");
    await page.selectOption(".lib-edit select[name=depth]", "1");
    await page.click(".lib-edit button[type=submit]");
    await page.waitForFunction(() => /作品层级 1/.test(document.querySelector(".library").textContent));
    await page.click(".library [data-act=scan]");
    await page.waitForFunction(() => /正常/.test(document.querySelector(".library h3").textContent) && /1 部作品/.test(document.querySelector(".library").textContent), null, { timeout: 15000 });
  });

  await step("手机宽度无横向滚动", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click("header a[href='#/access']");
    await page.waitForSelector("#invite-form");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    await shot("7-mobile");
    if (overflow > 0) throw new Error(`横向溢出 ${overflow}px`);
    await page.click("header a[href='#/libraries']");
    await page.waitForSelector(".library");
    const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    await shot("10-libraries-mobile");
    if (overflow2 > 0) throw new Error(`媒体库页横向溢出 ${overflow2}px`);
  });

  console.log("\ndialogs:", dialogs.join(" | "));
  console.log(problems.length ? `问题：\n${problems.join("\n")}` : "无控制台错误");
  await browser.close();
  process.exit(problems.length ? 1 : 0);
})();
