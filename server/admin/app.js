"use strict";

// ───────────── 工具 ─────────────

const $ = (sel, root = document) => root.querySelector(sel);
const view = $("#view");

const escapeHtml = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** 模板字符串：插值默认转义；用 raw() 包裹的片段原样插入 */
const RAW = Symbol("raw");
const raw = (s) => ({ [RAW]: s });
function html(strings, ...values) {
  return strings.reduce((out, s, i) => {
    if (i === 0) return s;
    const v = values[i - 1];
    const piece = Array.isArray(v) ? v.map((x) => (x?.[RAW] ?? escapeHtml(x))).join("") : v?.[RAW] ?? escapeHtml(v);
    return out + piece + s;
  }, "");
}

async function api(path, { method = "GET", body, raw: rawBody, headers = {} } = {}) {
  const init = { method, headers: { "X-Tingvia-Admin": "1", ...headers } };
  if (rawBody !== undefined) init.body = rawBody;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers["Content-Type"] = "application/json";
  }
  const res = await fetch(`/admin/api${path}`, init);
  if (res.status === 401 && path !== "/login") {
    showLogin();
    throw new Error("请先登录");
  }
  if (res.status === 204) return null;
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data?.error?.message ?? `请求失败 (${res.status})`);
  return data;
}

/** 带进度的上传（fetch 不支持上传进度） */
function upload(path, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/admin/api${path}`);
    xhr.setRequestHeader("X-Tingvia-Admin", "1");
    if (file.type) xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      const data = JSON.parse(xhr.responseText || "null");
      xhr.status < 300 ? resolve(data) : reject(new Error(data?.error?.message ?? `上传失败 (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("网络错误"));
    xhr.send(file);
  });
}

const fmtSize = (n) => (n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);
const fmtDur = (s) => {
  if (s == null) return "";
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString() : "—");
const KIND_LABEL = { audiobook: "有声书", series: "剧集", course: "课程", ebook: "电子书", mixed: "混合" };
const ROLE_LABEL = { primary: "主资源", variant: "同内容变体", attachment: "附件" };
const TYPE_ICON = { audio: "🎧", video: "🎬", pdf: "📄", epub: "📖", image: "🖼", other: "📎" };
const coverUrl = (w) => (w.coverUrl ? `/admin/api/works/${w.id}/cover?v=${encodeURIComponent(w.updatedAt)}` : null);

function toast(msg) {
  alert(msg);
}

// ───────────── 登录 ─────────────

function showLogin() {
  $("#shell").hidden = true;
  $("#login").hidden = false;
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#login-error").textContent = "";
  try {
    await api("/login", { method: "POST", body: { password: e.target.password.value } });
    e.target.reset();
    boot();
  } catch (err) {
    $("#login-error").textContent = err.message;
  }
});

$("#logout").addEventListener("click", async () => {
  await api("/logout", { method: "POST" }).catch(() => {});
  showLogin();
});

// ───────────── 路由 ─────────────

const routes = [
  [/^#\/works$/, renderWorks],
  [/^#\/works\/([^/]+)$/, renderWork],
  [/^#\/libraries$/, renderLibraries],
  [/^#\/access$/, renderAccess],
  [/^#\/settings$/, renderSettings],
];

async function route() {
  clearTimeout(libraryPoll);
  const hash = location.hash || "#/works";
  for (const a of document.querySelectorAll("header nav a")) a.classList.toggle("active", hash.startsWith(a.getAttribute("href")));
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      try {
        await fn(...m.slice(1));
      } catch (err) {
        view.innerHTML = html`<p class="error">${err.message}</p>`;
      }
      return;
    }
  }
  location.hash = "#/works";
}
window.addEventListener("hashchange", route);

async function boot() {
  try {
    const s = await api("/settings");
    $("#server-name").textContent = s.name;
    $("#login").hidden = true;
    $("#shell").hidden = false;
    route();
  } catch {
    showLogin();
  }
}

// ───────────── 作品列表 ─────────────

async function renderWorks() {
  const { items } = await api("/works");
  view.innerHTML = html`
    <div class="row between" style="margin-bottom:16px">
      <h2 style="margin:0">作品</h2>
      <button id="new-work">新建作品</button>
    </div>
    <form id="new-work-form" class="card stack" hidden>
      <div class="grid2">
        <label>标题<input name="title" required></label>
        <label>作者<input name="author"></label>
        <label>类型<select name="kind">${Object.entries(KIND_LABEL).map(([k, v]) => raw(html`<option value="${k}">${v}</option>`))}</select></label>
      </div>
      <div class="row"><button type="submit">创建</button><button type="button" class="ghost" id="cancel-new">取消</button></div>
    </form>
    ${items.length === 0 ? raw(`<p class="muted">还没有作品。点「新建作品」上传，或者在「媒体库」里添加 NAS 上已有的文件夹。</p>`) : ""}
    <div class="works">
      ${items.map((w) =>
        raw(html`
          <a class="work-tile" href="#/works/${w.id}">
            <div class="cover" style="${coverUrl(w) ? `background-image:url('${coverUrl(w)}')` : ""}">${coverUrl(w) ? "" : "♪"}</div>
            <div class="title">${w.title}</div>
            <div class="meta">${[w.author, KIND_LABEL[w.kind], `${w.episodeCount} 集`].filter(Boolean).join(" · ")}</div>
            ${w.origin === "library" ? raw(`<span class="badge">媒体库</span>`) : ""}
          </a>`),
      )}
    </div>`;

  const form = $("#new-work-form");
  $("#new-work").onclick = () => { form.hidden = false; form.title.focus(); };
  $("#cancel-new").onclick = () => { form.hidden = true; };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const w = await api("/works", { method: "POST", body: { title: form.title.value, author: form.author.value || null, kind: form.kind.value } }).catch((err) => toast(err.message));
    if (w) location.hash = `#/works/${w.id}`;
  };
}

// ───────────── 作品详情 ─────────────

const OVERRIDE_LABEL = { title: "标题", author: "作者", kind: "类型", series: "系列", cover: "封面" };

async function renderWork(id) {
  const w = await api(`/works/${id}`);
  const cover = coverUrl(w);
  const lib = w.origin === "library";
  const libName = lib ? (await api("/libraries")).items.find((l) => l.id === w.libraryId)?.name ?? "媒体库" : null;
  view.innerHTML = html`
    <p><a href="#/works">← 全部作品</a></p>
    ${lib
      ? raw(html`<div class="card note">
          <strong>来自媒体库「${libName}」</strong> <code>${w.libraryPath}</code>
          <p class="muted" style="margin:4px 0 0">集和资源由文件夹决定，要增删请直接修改媒体目录里的文件，Tingvia 会自动重新扫描。这里可以改标题、作者、简介等信息，改过的不会被扫描覆盖。</p>
          ${w.overrides.length
            ? raw(html`<p style="margin:8px 0 0">已手动修改：${w.overrides.map((k) => OVERRIDE_LABEL[k] ?? k).join("、")} <button class="ghost small" id="reset-overrides">恢复成扫描结果</button></p>`)
            : ""}
        </div>`)
      : ""}
    <div class="card work-head">
      <div>
        <div class="cover" id="cover" style="${cover ? `background-image:url('${cover}')` : ""}">${cover ? "" : "♪"}</div>
        <p style="margin:8px 0 0"><button class="ghost small" id="pick-cover">更换封面</button></p>
        <input type="file" id="cover-file" accept="image/jpeg,image/png,image/webp" hidden>
      </div>
      <form id="work-form" class="stack">
        <div class="grid2">
          <label>标题<input name="title" value="${w.title}" required></label>
          <label>副标题<input name="subtitle" value="${w.subtitle ?? ""}"></label>
          <label>作者<input name="author" value="${w.author ?? ""}"></label>
          <label>演播 / 讲者<input name="narrator" value="${w.narrator ?? ""}"></label>
          <label>类型<select name="kind">${Object.entries(KIND_LABEL).map(([k, v]) => raw(html`<option value="${k}" ${raw(k === w.kind ? "selected" : "")}>${v}</option>`))}</select></label>
          <label>标签（逗号分隔）<input name="tags" value="${w.tags.join(", ")}"></label>
          <label>系列<input name="seriesName" value="${w.seriesName ?? ""}"></label>
          <label>卷号<input name="seriesIndex" type="number" step="any" value="${w.seriesIndex ?? ""}"></label>
        </div>
        <label>简介<textarea name="description">${w.description ?? ""}</textarea></label>
        <div class="row between">
          <button type="submit">保存</button>
          <button type="button" class="danger" id="delete-work">${lib ? "隐藏作品" : "删除作品"}</button>
        </div>
      </form>
    </div>

    <div class="card ${lib ? "readonly" : ""}">
      <div class="row between" style="margin-bottom:8px">
        <h3 style="margin:0">集（${w.episodes.length}）</h3>
        <form id="new-episode" class="row" style="flex:1;max-width:420px" ${raw(lib ? "hidden" : "")}>
          <input name="title" placeholder="新一集的标题" required style="flex:1;width:auto">
          <button type="submit">添加</button>
        </form>
      </div>
      <p class="muted" style="font-size:13px;margin:0 0 8px" ${raw(lib ? "hidden" : "")}>
        每集可以挂多个资源。同一「时间轴组」的音视频共用播放进度（比如视频和它的音频版）；PDF、EPUB 等附件不参与播放。
        也可以把多个文件拖进下面的「批量建集」区域，每个文件会自动建成一集。
      </p>
      <div class="drop" id="bulk-drop" ${raw(lib ? "hidden" : "")}>批量建集：拖入文件，或点击选择（每个文件一集）</div>
      <input type="file" id="bulk-file" multiple hidden>
      <div id="bulk-progress"></div>
      <div id="episodes">
        ${w.episodes.map((e, i) => raw(lib ? libraryEpisodeHtml(e, i) : episodeHtml(e, i, w.episodes.length)))}
      </div>
    </div>`;

  // 封面
  $("#pick-cover").onclick = () => $("#cover-file").click();
  $("#cover-file").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    await upload(`/works/${id}/cover`, f).catch((err) => toast(err.message));
    renderWork(id);
  };

  // 元数据
  $("#work-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const v = (name) => f[name].value.trim() || null;
    await api(`/works/${id}`, {
      method: "PATCH",
      body: {
        title: f.title.value, subtitle: v("subtitle"), author: v("author"), narrator: v("narrator"),
        description: v("description"), kind: f.kind.value,
        tags: f.tags.value.split(/[,，]/).map((t) => t.trim()).filter(Boolean),
        seriesName: v("seriesName"), seriesIndex: f.seriesIndex.value.trim() === "" ? null : Number(f.seriesIndex.value),
      },
    }).then(() => toast("已保存"), (err) => toast(err.message));
  };
  $("#delete-work").onclick = async () => {
    const question = lib
      ? `隐藏「${w.title}」？App 里将看不到它，媒体目录里的文件不会被删除。之后可以在「媒体库」页恢复。`
      : `确定删除「${w.title}」及其全部文件？此操作不可撤销。`;
    if (!confirm(question)) return;
    await api(`/works/${id}`, { method: "DELETE" });
    location.hash = "#/works";
  };
  if ($("#reset-overrides")) {
    $("#reset-overrides").onclick = async () => {
      await api(`/works/${id}/reset-overrides`, { method: "POST" }).catch((err) => toast(err.message));
      renderWork(id);
    };
  }
  if (lib) return;

  // 新建集
  $("#new-episode").onsubmit = async (e) => {
    e.preventDefault();
    await api(`/works/${id}/episodes`, { method: "POST", body: { title: e.target.title.value } }).catch((err) => toast(err.message));
    renderWork(id);
  };

  // 批量建集
  const bulkDrop = $("#bulk-drop");
  const bulk = async (files) => {
    const list = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const box = $("#bulk-progress");
    for (const [i, f] of list.entries()) {
      box.innerHTML = html`<p class="muted">(${i + 1}/${list.length}) ${f.name}</p><progress max="1" value="0"></progress>`;
      const title = f.name.replace(/\.[^.]+$/, "");
      const created = await api(`/works/${id}/episodes`, { method: "POST", body: { title } });
      const ep = created.episodes.at(-1);
      await upload(`/episodes/${ep.id}/assets?fileName=${encodeURIComponent(f.name)}`, f, (p) => { $("progress", box).value = p; })
        .catch((err) => toast(`${f.name}: ${err.message}`));
    }
    renderWork(id);
  };
  bindDrop(bulkDrop, $("#bulk-file"), bulk);

  // 每集操作
  for (const el of document.querySelectorAll(".episode")) {
    const epId = el.dataset.id;
    bindDrop($(".drop", el), $("input[type=file]", el), async (files) => {
      const box = $(".ep-progress", el);
      for (const f of files) {
        box.innerHTML = html`<p class="muted">${f.name}</p><progress max="1" value="0"></progress>`;
        await upload(`/episodes/${epId}/assets?fileName=${encodeURIComponent(f.name)}`, f, (p) => { $("progress", box).value = p; })
          .catch((err) => toast(`${f.name}: ${err.message}`));
      }
      renderWork(id);
    });
    el.addEventListener("click", async (e) => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === "rename") {
        const title = prompt("新标题", $(".ep-title", el).textContent);
        if (title) await api(`/episodes/${epId}`, { method: "PATCH", body: { title } });
      } else if (act === "delete-ep") {
        if (!confirm("删除这一集及其全部资源？")) return;
        await api(`/episodes/${epId}`, { method: "DELETE" });
      } else if (act === "up" || act === "down") {
        const ids = w.episodes.map((x) => x.id);
        const i = ids.indexOf(epId);
        const j = act === "up" ? i - 1 : i + 1;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        await api(`/works/${id}/episodes/reorder`, { method: "POST", body: { ids } });
      } else if (act === "delete-asset") {
        if (!confirm("删除这个资源文件？")) return;
        await api(`/assets/${btn.dataset.asset}`, { method: "DELETE" });
      } else return;
      renderWork(id);
    });
    el.addEventListener("change", async (e) => {
      const t = e.target;
      if (!t.dataset.asset) return;
      const body = t.name === "role" ? { role: t.value } : { timelineGroup: t.value.trim() || null };
      await api(`/assets/${t.dataset.asset}`, { method: "PATCH", body }).catch((err) => toast(err.message));
      renderWork(id);
    });
  }
}

function episodeHtml(e, i, total) {
  return html`
    <div class="episode" data-id="${e.id}">
      <div class="row between">
        <div><span class="muted">#${i + 1}</span> <strong class="ep-title">${e.title}</strong> <span class="muted">${fmtDur(e.duration)}</span></div>
        <div class="row">
          <button class="ghost small" data-act="up" ${raw(i === 0 ? "disabled" : "")}>↑</button>
          <button class="ghost small" data-act="down" ${raw(i === total - 1 ? "disabled" : "")}>↓</button>
          <button class="ghost small" data-act="rename">重命名</button>
          <button class="danger small" data-act="delete-ep">删除</button>
        </div>
      </div>
      ${e.assets.map((a) =>
        raw(html`
          <div class="asset">
            <div>${TYPE_ICON[a.mediaType] ?? "📎"} ${a.title ?? a.fileName} <span class="muted">${fmtSize(a.fileSize)}${a.duration ? ` · ${fmtDur(a.duration)}` : ""}${a.chapters ? ` · ${a.chapters.length} 章` : ""}</span></div>
            <select name="role" data-asset="${a.id}">
              ${Object.entries(ROLE_LABEL).map(([k, v]) => raw(html`<option value="${k}" ${raw(k === a.role ? "selected" : "")}>${v}</option>`))}
            </select>
            <input name="timelineGroup" data-asset="${a.id}" value="${a.timelineGroup ?? ""}" placeholder="时间轴组" title="同组的音视频共用播放进度">
            <button class="danger small" data-act="delete-asset" data-asset="${a.id}">删除</button>
          </div>`),
      )}
      <div class="drop" style="margin-top:8px">拖入文件添加到这一集（视频、音频、PDF、EPUB…）</div>
      <input type="file" multiple hidden>
      <div class="ep-progress"></div>
    </div>`;
}

/** 媒体库作品的集：只读，显示文件路径 */
function libraryEpisodeHtml(e, i) {
  return html`
    <div class="episode" data-id="${e.id}">
      <div><span class="muted">#${i + 1}</span> <strong class="ep-title">${e.title}</strong> <span class="muted">${fmtDur(e.duration)}</span></div>
      ${e.assets.map((a) =>
        raw(html`
          <div class="asset readonly">
            <div>${TYPE_ICON[a.mediaType] ?? "📎"} ${a.fileName} <span class="muted">${fmtSize(a.fileSize)}${a.duration ? ` · ${fmtDur(a.duration)}` : ""}${a.chapters ? ` · ${a.chapters.length} 章` : ""}</span></div>
            <span class="badge">${ROLE_LABEL[a.role]}</span>
          </div>`),
      )}
    </div>`;
}

function bindDrop(zone, input, onFiles) {
  zone.onclick = () => input.click();
  input.onchange = () => input.files.length && onFiles(input.files);
  zone.ondragover = (e) => { e.preventDefault(); zone.classList.add("over"); };
  zone.ondragleave = () => zone.classList.remove("over");
  zone.ondrop = (e) => { e.preventDefault(); zone.classList.remove("over"); e.dataTransfer.files.length && onFiles(e.dataTransfer.files); };
}

// ───────────── 媒体库 ─────────────

const LIB_STATUS = { idle: "正常", scanning: "扫描中", offline: "离线", held: "待确认", error: "出错" };
let libraryPoll;

function libraryStatus(l) {
  if (l.status === "scanning") {
    const p = l.progress;
    return p && p.phase === "metadata" && p.total ? `扫描中：读取元数据 ${p.done}/${p.total}` : "扫描中：遍历目录";
  }
  return LIB_STATUS[l.status];
}

function libraryHtml(l) {
  const s = l.lastScan;
  return html`
    <div class="card library" data-id="${l.id}">
      <div class="row between">
        <div>
          <h3 style="margin:0">${l.name} <span class="badge ${l.status === "idle" ? "ok" : l.status === "scanning" ? "" : "warn"}">${libraryStatus(l)}</span>
            ${l.enabled ? "" : raw(`<span class="badge">已停用</span>`)}</h3>
          <code>${l.path}</code>
        </div>
        <div class="row">
          <button class="small" data-act="scan" ${raw(l.status === "scanning" ? "disabled" : "")}>立即扫描</button>
          <button class="ghost small" data-act="edit">设置</button>
        </div>
      </div>
      ${l.statusMessage ? raw(html`<p class="${l.status === "idle" ? "muted" : "warn"}" style="margin:8px 0 0">${l.statusMessage}</p>`) : ""}
      ${l.status === "held" ? raw(`<p style="margin:8px 0 0"><button class="danger small" data-act="confirm">确认删除这些文件对应的作品和集</button></p>`) : ""}
      <p class="muted" style="margin:8px 0 0;font-size:13px">
        ${l.works} 部作品 · ${l.files} 个文件 · 作品层级 ${l.depth}
        ${l.lastScanAt ? ` · 上次扫描 ${fmtTime(l.lastScanAt)}` : ""}
        ${s ? `（新增 ${s.added}、移动 ${s.moved}、修改 ${s.modified}、删除 ${s.removed}，${(s.ms / 1000).toFixed(1)} 秒）` : ""}
        <br>${l.watch ? (l.watch.ok ? "监听文件变化中" : l.watch.error) : "未监听文件变化，只靠定时扫描"}
        ${l.fromEnv ? " · 来自环境变量 TINGVIA_LIBRARIES" : ""}
      </p>
      <form class="stack lib-edit" hidden style="margin-top:12px">
        <div class="grid2">
          <label>名称<input name="name" value="${l.name}" required></label>
          <label>作品层级<select name="depth">${[1, 2, 3].map((d) => raw(html`<option value="${d}" ${raw(d === l.depth ? "selected" : "")}>${DEPTH_LABEL[d]}</option>`))}</select></label>
        </div>
        <label class="mode-option"><input type="checkbox" name="enabled" ${raw(l.enabled ? "checked" : "")}><span>启用（停用后不再扫描和监听，已有作品保留）</span></label>
        <div class="row between">
          <div class="row"><button type="submit" class="small">保存</button><button type="button" class="ghost small" data-act="reprobe">重新读取元数据</button></div>
          ${l.fromEnv ? "" : raw(`<button type="button" class="danger small" data-act="remove">删除媒体库</button>`)}
        </div>
      </form>
    </div>`;
}

const DEPTH_LABEL = { 1: "1：每个文件夹是一部作品", 2: "2：作者 / 书名", 3: "3：分类 / 作者 / 书名" };

async function renderLibraries() {
  const [{ items }, { items: hidden }] = await Promise.all([api("/libraries"), api("/works?hidden=1")]);
  const keep = { open: view.querySelector("#add-library")?.hidden === false };
  view.innerHTML = html`
    <div class="row between" style="margin-bottom:16px">
      <h2 style="margin:0">媒体库</h2>
      <button id="new-library">添加目录</button>
    </div>
    <p class="muted" style="margin-top:0">
      把 NAS 上已有的文件夹直接变成作品：每个文件夹是一部作品，文件按自然排序成集，同名的视频和音频合并为一集，同名 PDF / EPUB 是附件，
      <code>cover.jpg</code> 是封面（和 App 的「本机导入」规则一样）。只读，不会在媒体目录里写任何文件；文件改名、移动后进度不丢。
    </p>
    <form class="card stack" id="add-library" ${raw(keep.open ? "" : "hidden")}>
      <label>目录（服务器上的路径；Docker 里是容器内的路径，如 /media）
        <div class="row"><input name="path" required placeholder="/volume1/有声书" style="flex:1;width:auto"><button type="button" class="ghost" id="browse">浏览…</button></div>
      </label>
      <div id="picker" class="picker" hidden></div>
      <div class="grid2">
        <label>名称（留空用文件夹名）<input name="name"></label>
        <label>作品层级<select name="depth">${[1, 2, 3].map((d) => raw(html`<option value="${d}">${DEPTH_LABEL[d]}</option>`))}</select></label>
      </div>
      <div class="row"><button type="submit">添加并扫描</button><button type="button" class="ghost" id="cancel-library">取消</button></div>
    </form>
    ${items.length === 0 ? raw(`<p class="muted">还没有媒体库。</p>`) : ""}
    <div id="libraries">${items.map((l) => raw(libraryHtml(l)))}</div>
    ${hidden.length
      ? raw(html`<div class="card">
          <h3>隐藏的作品</h3>
          <div class="table-wrap"><table>
            ${hidden.map((w) => raw(html`<tr><td>${w.title}</td><td><code>${w.libraryPath ?? ""}</code></td><td><button class="ghost small" data-unhide="${w.id}">恢复</button></td></tr>`))}
          </table></div>
        </div>`)
      : ""}`;

  const form = $("#add-library");
  $("#new-library").onclick = () => { form.hidden = false; form.path.focus(); };
  $("#cancel-library").onclick = () => { form.hidden = true; };
  const picker = $("#picker");
  const browse = async (path) => {
    const r = await api(`/fs?path=${encodeURIComponent(path)}`).catch((err) => toast(err.message));
    if (!r) return;
    form.path.value = r.path;
    picker.hidden = false;
    picker.innerHTML = html`
      <div class="row between"><code>${r.path}</code><button type="button" class="ghost small" data-pick-close>选这个目录</button></div>
      <ul>
        ${r.parent ? raw(html`<li><a href="#" data-dir="${r.parent}">↑ 上一级</a></li>`) : ""}
        ${r.dirs.map((d) => raw(html`<li><a href="#" data-dir="${d.path}">📁 ${d.name}</a></li>`))}
        ${r.dirs.length === 0 ? raw(`<li class="muted">没有子目录</li>`) : ""}
      </ul>`;
  };
  $("#browse").onclick = () => browse(form.path.value || "/");
  picker.onclick = (e) => {
    const a = e.target.closest("[data-dir]");
    if (a) { e.preventDefault(); browse(a.dataset.dir); }
    if (e.target.closest("[data-pick-close]")) picker.hidden = true;
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const ok = await api("/libraries", { method: "POST", body: { path: form.path.value, name: form.name.value || undefined, depth: Number(form.depth.value) } })
      .catch((err) => toast(err.message));
    if (ok) { form.hidden = true; renderLibraries(); }
  };

  for (const el of document.querySelectorAll(".library")) {
    const libId = el.dataset.id;
    const edit = $(".lib-edit", el);
    el.addEventListener("click", async (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (!act) return;
      if (act === "edit") { edit.hidden = !edit.hidden; return; }
      if (act === "scan") await api(`/libraries/${libId}/scan`, { method: "POST", body: {} });
      else if (act === "reprobe") await api(`/libraries/${libId}/scan`, { method: "POST", body: { reprobe: true } });
      else if (act === "confirm") {
        if (!confirm("这些文件对应的集和作品会从 App 里消失（文件本来就已经不在了）。确定？")) return;
        await api(`/libraries/${libId}/scan`, { method: "POST", body: { confirmDeletions: true } });
      } else if (act === "remove") {
        if (!confirm("删除这个媒体库？它的作品会从 App 里消失（媒体目录里的文件不受影响）。以后再添加回来会是新作品，App 里的进度接不上。")) return;
        await api(`/libraries/${libId}`, { method: "DELETE" }).catch((err) => toast(err.message));
      } else return;
      renderLibraries();
    });
    edit.onsubmit = async (e) => {
      e.preventDefault();
      await api(`/libraries/${libId}`, { method: "PATCH", body: { name: edit.name.value, depth: Number(edit.depth.value), enabled: edit.enabled.checked } })
        .then(() => toast("已保存"), (err) => toast(err.message));
      renderLibraries();
    };
  }
  view.onclick = async (e) => {
    const id = e.target.dataset?.unhide;
    if (!id) return;
    await api(`/works/${id}/unhide`, { method: "POST" }).catch((err) => toast(err.message));
    renderLibraries();
  };

  // 有媒体库在扫描时每秒刷新一次（编辑表单打开时不刷新，免得冲掉输入）
  if (items.some((l) => l.status === "scanning")) {
    libraryPoll = setTimeout(() => {
      if (location.hash === "#/libraries" && [...document.querySelectorAll(".lib-edit")].every((f) => f.hidden) && form.hidden) renderLibraries();
    }, 1000);
  }
}

// ───────────── 设备与邀请 ─────────────

const INVITE_STATUS = { active: "有效", expired: "已过期", used_up: "已用完", revoked: "已撤销" };

async function renderAccess() {
  const [settings, { items: invites }, { items: devices }] = await Promise.all([api("/settings"), api("/invites"), api("/devices")]);
  const isPublic = settings.accessMode === "public";
  const isPrivate = settings.accessMode === "private";

  view.innerHTML = html`
    <h2>设备与邀请</h2>
    ${isPublic
      ? raw(html`
        <div class="card row" style="align-items:flex-start">
          <div class="qr" id="public-qr"></div>
          <div class="stack" style="flex:1;min-width:220px">
            <h3>公开模式</h3>
            <p class="muted">任何人扫这个码或输入地址就能添加这个服务器，不需要邀请码。</p>
            <code>${settings.publicUrl}</code>
          </div>
        </div>`)
      : ""}
    <form class="card stack" id="invite-form">
      <h3>生成邀请</h3>
      <p class="muted" style="margin:0">
        ${isPrivate ? "当前为私密模式：每个邀请只能用一次，默认 24 小时内有效。" : "在 App 里扫码或输入邀请码即可加入，不用逐个确认设备。"}
      </p>
      <div class="grid2">
        <label>备注<input name="label" placeholder="如：家人"></label>
        ${isPrivate ? "" : raw(`<label>可用次数（留空不限）<input name="maxUses" type="number" min="1" value="5"></label>`)}
        <label>有效期（小时，留空永久）<input name="hours" type="number" min="1" value="${isPrivate ? 24 : 168}"></label>
      </div>
      <div><button type="submit">生成</button></div>
    </form>
    <div id="new-invite"></div>

    <div class="card">
      <h3>邀请</h3>
      <div class="table-wrap"><table>
        <tr><th>邀请码</th><th>备注</th><th>使用</th><th>到期</th><th>状态</th><th></th></tr>
        ${invites.map((i) =>
          raw(html`<tr>
            <td><code>${i.code}</code></td><td>${i.label ?? ""}</td>
            <td>${i.uses}${i.maxUses ? ` / ${i.maxUses}` : ""}</td><td>${fmtTime(i.expiresAt)}</td>
            <td><span class="badge ${i.status === "active" ? "ok" : ""}">${INVITE_STATUS[i.status]}</span></td>
            <td>${i.status === "active" ? raw(html`<button class="ghost small" data-qr="${i.id}">二维码</button> <button class="danger small" data-revoke="${i.id}">撤销</button>`) : ""}</td>
          </tr>`),
        )}
      </table></div>
      ${invites.length === 0 ? raw(`<p class="muted">还没有邀请。</p>`) : ""}
    </div>

    <div class="card">
      <h3>已加入的设备</h3>
      <div class="table-wrap"><table>
        <tr><th>名称</th><th>加入时间</th><th>最近活动</th><th></th></tr>
        ${devices.map((d) =>
          raw(html`<tr>
            <td>${d.name}</td><td>${fmtTime(d.createdAt)}</td><td>${fmtTime(d.lastSeenAt)}</td>
            <td>${d.revokedAt ? raw(`<span class="badge">已移除</span>`) : raw(html`<button class="danger small" data-remove="${d.id}">移除</button>`)}</td>
          </tr>`),
        )}
      </table></div>
      ${devices.length === 0 ? raw(`<p class="muted">还没有设备加入。</p>`) : ""}
    </div>`;

  if (isPublic) $("#public-qr").innerHTML = await api("/public-qr.svg");

  const showQr = async (inv) => {
    const svg = await api(`/invites/${inv.id}/qr.svg`);
    $("#new-invite").innerHTML = html`
      <div class="card row" style="align-items:flex-start">
        <div class="qr">${raw(svg)}</div>
        <div class="stack" style="flex:1;min-width:220px">
          <h3>邀请码 <code style="font-size:18px">${inv.code}</code></h3>
          <p class="muted">用 Tingvia App 扫码；或在 App 里手动输入服务器地址和邀请码。</p>
          <code>${inv.joinUrl}</code>
        </div>
      </div>`;
    $("#new-invite").scrollIntoView({ behavior: "smooth" });
  };

  $("#invite-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const num = (el) => (el && el.value !== "" ? Number(el.value) : null);
    const inv = await api("/invites", { method: "POST", body: { label: f.label.value || undefined, maxUses: num(f.maxUses), expiresInHours: num(f.hours) } }).catch((err) => toast(err.message));
    if (!inv) return;
    await renderAccess();
    showQr(inv);
  };

  view.onclick = async (e) => {
    const t = e.target;
    if (t.dataset.qr) showQr(invites.find((i) => i.id === t.dataset.qr));
    else if (t.dataset.revoke) {
      await api(`/invites/${t.dataset.revoke}`, { method: "DELETE" });
      renderAccess();
    } else if (t.dataset.remove) {
      if (!confirm("移除后这台设备将无法再访问，需要重新邀请。确定？")) return;
      await api(`/devices/${t.dataset.remove}`, { method: "DELETE" });
      renderAccess();
    }
  };
}

// ───────────── 设置 ─────────────

const MODES = [
  ["invite", "邀请（推荐）", "邀请码可多次使用，可设次数和有效期。适合家人朋友共用。"],
  ["private", "私密", "每个邀请码只能用一次。适合只给自己用。"],
  ["public", "公开", "不需要邀请，知道地址的人都能浏览和播放（只读）。"],
];

async function renderSettings() {
  const s = await api("/settings");
  view.onclick = null;
  view.innerHTML = html`
    <h2>设置</h2>
    <form class="card stack" id="settings-form">
      <label>服务器名称（显示在 App 里）<input name="name" value="${s.name}" required></label>
      <label>对外地址（用于生成二维码）
        <input name="publicUrl" value="${s.publicUrl}" ${raw(s.publicUrlLocked ? "disabled" : "")} placeholder="https://audio.example.com">
      </label>
      ${s.publicUrlLocked ? raw(`<p class="muted" style="margin:0;font-size:13px">已由环境变量 TINGVIA_PUBLIC_URL 指定。</p>`) : ""}
      <label>局域网地址（每行一个；App 在家时优先用它，离家后自动换成对外地址）
        <textarea name="lanUrls" rows="2" ${raw(s.lanUrlsLocked ? "disabled" : "")} placeholder="http://192.168.1.10:8080">${s.lanUrls.join("\n")}</textarea>
      </label>
      ${s.lanUrlsLocked
        ? raw(`<p class="muted" style="margin:0;font-size:13px">已由环境变量 TINGVIA_LAN_URL 指定。</p>`)
        : s.lanSuggestions.length
          ? raw(html`<p class="muted" style="margin:0;font-size:13px">建议（点一下加入）：${s.lanSuggestions.map((u) => raw(html`<button type="button" class="ghost small" data-lan="${u}">${u}</button> `))}<br>用 Docker 的 bridge 网络时，这里看到的是容器内的地址，请填 NAS 自己的局域网 IP。</p>`)
          : ""}
      <p class="muted" style="margin:0;font-size:13px" id="addresses">二维码里的地址：${s.addresses.map((a) => `${a.url}（${a.scope === "lan" ? "局域网" : "外网"}）`).join("、")}</p>
      <div class="stack">
        <label>访问模式</label>
        ${MODES.map(([k, title, desc]) =>
          raw(html`<label class="mode-option">
            <input type="radio" name="accessMode" value="${k}" ${raw(k === s.accessMode ? "checked" : "")}>
            <span><strong style="color:var(--text)">${title}</strong><br>${desc}</span>
          </label>`),
        )}
        <p class="warn" id="public-warn" ${raw(s.accessMode === "public" ? "" : "hidden")}>
          公开模式下，任何能访问这个地址的人都可以播放和下载全部内容，可能消耗你的带宽，也可能涉及版权问题。
        </p>
      </div>
      <label class="mode-option" id="pairing-option" ${raw(s.accessMode === "public" ? "hidden" : "")}>
        <input type="checkbox" name="devicePairing" ${raw(s.devicePairing ? "checked" : "")}>
        <span><strong style="color:var(--text)">允许已加入的设备为新设备配对</strong><br>比如在 iPhone 上给家里的 Apple TV 生成一次性加入码（10 分钟有效），不用来后台生成邀请。新设备会单独出现在设备列表里。</span>
      </label>
      <div><button type="submit">保存</button></div>
    </form>

    <form class="card stack" id="password-form">
      <h3>修改管理员密码</h3>
      <div class="grid2">
        <label>当前密码<input type="password" name="current" required autocomplete="current-password"></label>
        <label>新密码（至少 8 位）<input type="password" name="next" minlength="8" required autocomplete="new-password"></label>
      </div>
      <div><button type="submit">修改</button></div>
    </form>

    <p class="muted" style="font-size:13px">服务器 ID：<code>${s.serverId}</code></p>`;

  const form = $("#settings-form");
  form.onchange = () => {
    $("#public-warn").hidden = form.accessMode.value !== "public";
    $("#pairing-option").hidden = form.accessMode.value === "public";
  };
  form.onclick = (e) => {
    const u = e.target.dataset?.lan;
    if (!u) return;
    const lines = form.lanUrls.value.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!lines.includes(u)) form.lanUrls.value = [...lines, u].join("\n");
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (form.accessMode.value === "public" && s.accessMode !== "public" && !confirm("确定切换到公开模式？")) return;
    const body = { name: form.name.value, accessMode: form.accessMode.value };
    // 没动过就不发：没设置过时按访问模式取默认（private 默认不允许）
    if (form.devicePairing.checked !== s.devicePairing) body.devicePairing = form.devicePairing.checked;
    if (!s.publicUrlLocked) body.publicUrl = form.publicUrl.value;
    if (!s.lanUrlsLocked) body.lanUrls = form.lanUrls.value.split("\n").map((l) => l.trim()).filter(Boolean);
    const next = await api("/settings", { method: "PATCH", body }).catch((err) => toast(err.message));
    if (next) {
      $("#server-name").textContent = next.name;
      s.devicePairing = next.devicePairing;
      form.devicePairing.checked = next.devicePairing;
      $("#addresses").textContent = `二维码里的地址：${next.addresses.map((a) => `${a.url}（${a.scope === "lan" ? "局域网" : "外网"}）`).join("、")}`;
      toast("已保存");
    }
  };
  $("#password-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    await api("/password", { method: "POST", body: { current: f.current.value, next: f.next.value } })
      .then(() => { f.reset(); toast("密码已修改，其他已登录的浏览器会被退出"); }, (err) => toast(err.message));
  };
}

boot();
