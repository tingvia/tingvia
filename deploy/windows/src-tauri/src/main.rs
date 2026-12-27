// Tingvia Server 的 Windows 小程序：托盘 + 一个小窗口，隐藏运行 tingvia-server.exe。
//
// 服务端常年开着，所以窗口关掉就整个销毁（连同 WebView2 的进程），只剩这个进程和服务端；
// 从托盘或再次双击图标时重新建窗口。状态、日志、子进程都在 Rust 这边（server.rs），不靠页面活着。
//
// 安全边界：页面是本地的，只能调用下面登记的命令。文件夹由系统选择框选、网址在这里拼，页面传不进路径、网址或命令行。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod job;
mod log;
mod network;
mod power;
mod server;
mod settings;

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::NewWindowResponse,
    AppHandle, Emitter, Manager, RunEvent, State, Theme, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use server::{Server, Status, STOP_TIMEOUT};
use settings::{add_folder, easily_cleaned, find_data, password_ok, readable};

const MAIN: &str = "main";
const TRAY: &str = "tray";
/// 开机自动启动时带上：只进托盘，不开窗口
const BACKGROUND_ARG: &str = "--background";

/// 向导里选了一半的东西：放在这边，窗口关了重开也还在
#[derive(Default)]
struct Draft {
    folders: Vec<PathBuf>,
    old_data: Option<PathBuf>,
    /// 以前设置过、现在重走一遍：开机自启照原来的，不替他打开
    again: bool,
}

#[derive(Default)]
struct Ui {
    draft: Mutex<Draft>,
    /// 第一次关窗口：先在窗口里说明「还在运行」，点了「知道了」再关
    closing: Mutex<bool>,
    /// 同时只建一个窗口
    opening: Mutex<()>,
}

type Srv<'a> = State<'a, Arc<Server>>;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    lang: &'static str,
    version: String,
    /// 有值 = 还在向导里
    setup: Option<Setup>,
    status: Status,
    port: u16,
    addresses: Vec<String>,
    autostart: bool,
    network_declined: bool,
    /// 数据在「下载」这类容易被清理的位置：它的路径
    data_at_risk: Option<PathBuf>,
    /// 还没提醒过
    data_hint: bool,
    closing: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Setup {
    folders: Vec<PathBuf>,
    old_data: Option<PathBuf>,
    /// 以前的数据在容易被清理的位置
    old_data_at_risk: bool,
    /// 「开机自动启动」一开始勾不勾
    autostart: bool,
}

/// 数据是不是放在容易被顺手清掉的位置
fn at_risk(app: &AppHandle, dir: &Path) -> bool {
    let p = app.path();
    let known: Vec<_> = [p.download_dir(), p.desktop_dir(), p.temp_dir()].into_iter().flatten().collect();
    easily_cleaned(dir, &known)
}

fn zh() -> bool {
    std::env::var("TINGVIA_LANG").ok().or_else(sys_locale::get_locale).is_some_and(|l| l.to_lowercase().starts_with("zh"))
}

fn tr(zh_text: &'static str, en: &'static str) -> &'static str {
    if zh() { zh_text } else { en }
}

fn snapshot(app: &AppHandle) -> Snapshot {
    let (srv, ui) = (app.state::<Arc<Server>>(), app.state::<Ui>());
    let autostart = app.autolaunch().is_enabled().unwrap_or(false);
    let closing = *ui.closing.lock().unwrap();
    let i = srv.lock();
    let setup = i.settings.data_dir.is_none().then(|| {
        let d = ui.draft.lock().unwrap();
        Setup {
            folders: d.folders.clone(),
            old_data_at_risk: d.old_data.as_ref().is_some_and(|p| at_risk(app, p)),
            old_data: d.old_data.clone(),
            autostart: autostart || !d.again,
        }
    });
    Snapshot {
        lang: tr("zh-CN", "en"),
        version: if i.version.is_empty() { app.package_info().version.to_string() } else { i.version.clone() },
        setup,
        status: i.status.clone(),
        port: i.settings.port,
        addresses: i.addresses.clone(),
        autostart,
        network_declined: i.settings.network_declined,
        data_at_risk: i.settings.data_dir.clone().filter(|p| at_risk(app, p)),
        data_hint: !i.settings.data_hint_shown,
        closing,
    }
}

/// 状态变了：告诉窗口（没开就没人听），更新托盘提示
fn push(app: &AppHandle) {
    let s = snapshot(app);
    let what = match s.status {
        Status::Running => tr("运行中", "Running"),
        Status::Starting { .. } => tr("正在启动", "Starting"),
        Status::Stopping => tr("正在停止", "Stopping"),
        Status::Stopped => tr("已停止", "Stopped"),
        Status::Failed { .. } => tr("没能启动", "Not running"),
    };
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.set_tooltip(Some(format!("Tingvia Server · {what}")));
    }
    let _ = app.emit_to(MAIN, "state", s);
}

// ───────────── 页面能调用的命令 ─────────────

#[tauri::command]
fn get_state(app: AppHandle) -> Snapshot {
    snapshot(&app)
}

/// 页面画好了再显示窗口，不闪白
#[tauri::command]
fn ready(window: tauri::WebviewWindow) {
    let _ = window.show();
    let _ = window.set_focus();
}

#[tauri::command]
fn minimize(window: tauri::WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn close(window: tauri::WebviewWindow) {
    let _ = window.close();
}

/// 看过「关掉窗口后还在运行」的说明，真的关掉
#[tauri::command]
fn acknowledge_close(window: tauri::WebviewWindow, srv: Srv, ui: State<Ui>) {
    *ui.closing.lock().unwrap() = false;
    srv.save(|s| s.close_hint_shown = true);
    let _ = window.destroy();
}

/// 看过「数据在这里，别删」
#[tauri::command]
fn acknowledge_data(srv: Srv) {
    srv.save(|s| s.data_hint_shown = true);
}

#[tauri::command(async)]
fn add_folders(window: tauri::WebviewWindow, app: AppHandle, srv: Srv, ui: State<Ui>) -> Result<(), &'static str> {
    let picked = app.dialog().file().set_parent(&window).set_title(tr("选择放有声书、课程的文件夹", "Choose the folders with your audiobooks and courses")).blocking_pick_folders();
    let mut result = Ok(());
    {
        let mut d = ui.draft.lock().unwrap();
        for p in picked.unwrap_or_default().into_iter().filter_map(|p| p.into_path().ok()) {
            result = result.and(add_folder(&mut d.folders, p, &srv.home));
        }
    }
    push(&app);
    result
}

#[tauri::command]
fn remove_folder(app: AppHandle, ui: State<Ui>, index: usize) {
    {
        let mut d = ui.draft.lock().unwrap();
        if index < d.folders.len() {
            d.folders.remove(index);
        }
    }
    push(&app);
}

#[tauri::command(async)]
fn pick_old_data(window: tauri::WebviewWindow, app: AppHandle, ui: State<Ui>) -> Result<(), &'static str> {
    let title = tr("选择以前的 data 文件夹，或放着旧程序的文件夹", "Choose the old data folder, or the folder with the old program");
    let Some(p) = app.dialog().file().set_parent(&window).set_title(title).blocking_pick_folder().and_then(|p| p.into_path().ok()) else {
        return Ok(());
    };
    let data = find_data(&p).ok_or("no_data")?;
    ui.draft.lock().unwrap().old_data = Some(data);
    push(&app);
    Ok(())
}

#[tauri::command]
fn forget_old_data(app: AppHandle, ui: State<Ui>) {
    ui.draft.lock().unwrap().old_data = None;
    push(&app);
}

/// 向导最后一步。接着用以前的数据时不要密码（原来的还管用），也不加文件夹
#[tauri::command]
fn finish_setup(app: AppHandle, srv: Srv, ui: State<Ui>, password: Option<String>, autostart: bool) -> Result<(), &'static str> {
    let draft = ui.draft.lock().unwrap();
    if let Some(dir) = draft.old_data.clone() {
        drop(draft);
        srv.save(|s| {
            s.data_dir = Some(dir);
            // 向导里刚说过
            s.data_hint_shown = true;
        });
    } else {
        let password = password.filter(|p| password_ok(p)).ok_or("weak_password")?;
        // 选完之后硬盘拔了之类：服务端加不上，也只会写进日志
        if !draft.folders.iter().all(|p| readable(p)) {
            return Err("unreadable");
        }
        let dir = srv.home.join("data");
        let list: String = draft.folders.iter().map(|p| format!("{}\n", p.display())).collect();
        drop(draft);
        // 服务端启动时读这个文件，把里面的文件夹加成媒体库
        fs::create_dir_all(&dir).and_then(|_| if list.is_empty() { Ok(()) } else { fs::write(dir.join("pending-libraries"), list) }).map_err(|e| {
            srv.log.line(&format!("[app] Couldn't create {}: {e}", dir.display()));
            "write_failed"
        })?;
        let mut i = srv.lock();
        i.password = Some(password);
        i.settings.data_dir = Some(dir);
    }
    let a = app.autolaunch();
    if a.is_enabled().unwrap_or(false) != autostart {
        if let Err(e) = if autostart { a.enable() } else { a.disable() } {
            srv.log.line(&format!("[app] Couldn't change start with Windows: {e}"));
        }
    }
    srv.start();
    Ok(())
}

/// 数据文件夹找不回来了：重新走向导
#[tauri::command]
fn restart_setup(srv: Srv, ui: State<Ui>) {
    *ui.draft.lock().unwrap() = Draft { again: true, ..Draft::default() };
    srv.lock().status = Status::Stopped;
    srv.save(|s| s.data_dir = None);
}

#[tauri::command]
fn start(srv: Srv) {
    srv.start();
}

#[tauri::command]
fn stop(srv: Srv) {
    srv.stop();
}

#[tauri::command]
fn set_port(srv: Srv, port: u16) -> Result<(), &'static str> {
    if port == 0 {
        return Err("bad_port");
    }
    srv.set_port(port);
    Ok(())
}

#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> Result<(), String> {
    let a = app.autolaunch();
    let r = if on { a.enable() } else { a.disable() };
    push(&app);
    r.map_err(|e| e.to_string())
}

/// 以前在 UAC 里点了「否」，现在改主意
#[tauri::command(async)]
fn allow_network(srv: Srv) {
    let exe = server::server_exe();
    let ok = network::allowed(&exe) || network::ask(&exe);
    srv.save(|s| s.network_declined = !ok);
}

#[tauri::command(async)]
fn reset_password(srv: Srv, password: String) -> Result<(), &'static str> {
    if !password_ok(&password) {
        return Err("weak_password");
    }
    if srv.reset_password(&password) { Ok(()) } else { Err("not_running") }
}

#[tauri::command(async)]
fn open(srv: Srv, what: &str) -> Result<(), String> {
    open_target(&srv, what)
}

fn open_target(srv: &Server, what: &str) -> Result<(), String> {
    let (port, data) = {
        let i = srv.lock();
        (i.settings.port, i.settings.data_dir.clone())
    };
    let admin = format!("http://localhost:{port}/admin/");
    match what {
        "admin" => tauri_plugin_opener::open_url(admin, None::<&str>),
        "invite" => tauri_plugin_opener::open_url(format!("{admin}#/access"), None::<&str>),
        "logs" => tauri_plugin_opener::open_path(&srv.log.dir, None::<&str>),
        "data" => tauri_plugin_opener::open_path(data.unwrap_or_default(), None::<&str>),
        _ => return Err("unknown".into()),
    }
    .map_err(|e| e.to_string())
}

// ───────────── 窗口和托盘 ─────────────

fn open_window(app: &AppHandle) {
    let app = app.clone();
    // 不在事件回调里直接建：Windows 上会和 WebView2 互相等死
    thread::spawn(move || {
        let ui = app.state::<Ui>();
        let _one = ui.opening.lock().unwrap();
        if let Some(win) = app.get_webview_window(MAIN) {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
            app.state::<Arc<Server>>().recheck_network();
            return;
        }
        *ui.closing.lock().unwrap() = false;
        if let Err(e) = build_window(&app) {
            let srv = app.state::<Arc<Server>>();
            srv.log.line(&format!("[app] Couldn't open the window: {e}"));
            let set_up = srv.lock().settings.data_dir.is_some();
            let message = if set_up {
                tr(
                    "打不开窗口：这台电脑的 Microsoft Edge WebView2 可能缺了或坏了。重新运行一次安装包会把它装好。\n\n服务端不受影响，右键托盘图标可以打开管理后台。",
                    "The window can't open: Microsoft Edge WebView2 may be missing or damaged on this computer. Running the installer again will fix it.\n\nThe server isn't affected. Right-click the tray icon to open the admin console.",
                )
            } else {
                tr(
                    "打不开窗口：这台电脑的 Microsoft Edge WebView2 可能缺了或坏了。重新运行一次安装包会把它装好，然后再打开 Tingvia Server。",
                    "The window can't open: Microsoft Edge WebView2 may be missing or damaged on this computer. Run the installer again to fix it, then open Tingvia Server.",
                )
            };
            app.dialog().message(message).title("Tingvia Server").kind(MessageDialogKind::Error).blocking_show();
            // 还没设置过，没有东西在运行：不留一个空托盘
            if !set_up {
                app.exit(1);
            }
        } else {
            app.state::<Arc<Server>>().recheck_network();
        }
    });
}

fn build_window(app: &AppHandle) -> tauri::Result<()> {
    #[allow(unused_mut)]
    let mut b = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("Tingvia Server")
        .inner_size(900.0, 580.0)
        .resizable(false)
        .maximizable(false)
        // 标题栏在页面里画（ui/src/TitleBar.tsx）；shadow 让 Windows 11 照样给圆角、阴影和细边
        .decorations(false)
        .shadow(true)
        .center()
        // 屏幕小、缩放又大时别超出屏幕（标题栏会跑到外面），页面里能滚动
        .prevent_overflow()
        .visible(false)
        .theme(match std::env::var("TINGVIA_THEME").as_deref() {
            Ok("dark") => Some(Theme::Dark),
            Ok("light") => Some(Theme::Light),
            _ => None,
        })
        .on_navigation(|url| url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"))
        .on_new_window(|_, _| NewWindowResponse::Deny);
    // 调试用：设了 TINGVIA_WEBVIEW_DEBUG_PORT 时打开 WebView2 的远程调试端口（只听本机）
    #[cfg(windows)]
    if let Some(port) = std::env::var("TINGVIA_WEBVIEW_DEBUG_PORT").ok().and_then(|p| p.parse::<u16>().ok()) {
        b = b.additional_browser_args(&format!("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port}"));
    }
    let win = b.build()?;
    // 页面万一没画出来，也别让人觉得双击没反应
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(5));
        if win.is_visible().is_ok_and(|v| !v) {
            let _ = win.show();
        }
    });
    Ok(())
}

fn quit(app: &AppHandle) {
    let app = app.clone();
    let srv = app.state::<Arc<Server>>().inner().clone();
    srv.lock().quitting = true;
    if let Some(win) = app.get_webview_window(MAIN) {
        let _ = win.destroy();
    }
    srv.stop();
    thread::spawn(move || {
        let end = Instant::now() + STOP_TIMEOUT + Duration::from_secs(1);
        while srv.is_up() && Instant::now() < end {
            thread::sleep(Duration::from_millis(50));
        }
        app.exit(0);
    });
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", tr("打开 Tingvia Server", "Open Tingvia Server"), true, None::<&str>)?;
    let admin = MenuItem::with_id(app, "admin", tr("打开管理后台", "Open Admin Console"), true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "quit", tr("停止服务并退出", "Stop Server and Quit"), true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &admin, &PredefinedMenuItem::separator(app)?, &exit])?;
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .tooltip("Tingvia Server")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => open_window(app),
            "admin" => {
                let srv = app.state::<Arc<Server>>();
                // 没在运行时网页打不开，开窗口让人看到原因
                let up = srv.lock().status == Status::Running;
                if !up || open_target(&srv, "admin").is_err() {
                    open_window(app);
                }
            }
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                open_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// 设置、数据、日志：%LOCALAPPDATA%\Tingvia Server Data
fn home(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app.path().local_data_dir()?.join("Tingvia Server Data"))
}

fn main() {
    // 提权后的那一次：加防火墙规则就退出。路径自己算，不从参数里收
    if std::env::args().any(|a| a == network::ALLOW_ARG) {
        std::process::exit(if network::add_rule(&server::server_exe()) { 0 } else { 1 });
    }

    let app = tauri::Builder::default()
        // 单实例要最先注册：再次双击图标时把窗口叫出来
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|a| a == BACKGROUND_ARG) {
                open_window(app);
            }
        }))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec![BACKGROUND_ARG])))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_state,
            ready,
            minimize,
            close,
            acknowledge_close,
            acknowledge_data,
            add_folders,
            remove_folder,
            pick_old_data,
            forget_old_data,
            finish_setup,
            restart_setup,
            start,
            stop,
            set_port,
            set_autostart,
            allow_network,
            reset_password,
            open
        ])
        .setup(|app| {
            let app = app.handle().clone();
            let handle = app.clone();
            let srv = Server::new(
                home(&app)?,
                Box::new(move |failed| {
                    push(&handle);
                    // 出错了没人看着也要说：开机自动启动时端口被占之类
                    if failed {
                        open_window(&handle);
                    }
                }),
            );
            app.manage(srv.clone());
            power::watch(srv.clone());
            app.manage(Ui::default());
            build_tray(&app)?;
            let background = std::env::args().any(|a| a == BACKGROUND_ARG);
            let set_up = {
                let mut i = srv.lock();
                i.booting = background;
                i.settings.data_dir.is_some()
            };
            srv.start();
            if !set_up || !background {
                open_window(&app);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != MAIN {
                return;
            }
            let app = window.app_handle();
            let srv = app.state::<Arc<Server>>();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    let (up, hinted) = {
                        let i = srv.lock();
                        (matches!(i.status, Status::Running | Status::Starting { .. }), i.settings.close_hint_shown)
                    };
                    let ui = app.state::<Ui>();
                    let mut closing = ui.closing.lock().unwrap();
                    // 说明已经显示着、又关一次：直接关
                    if up && !hinted && !*closing {
                        *closing = true;
                        drop(closing);
                        api.prevent_close();
                        push(app);
                    }
                }
                // 向导没走完就关掉：没有东西在运行，不留一个空托盘
                WindowEvent::Destroyed => {
                    let i = srv.lock();
                    if i.settings.data_dir.is_none() && !i.quitting {
                        drop(i);
                        app.exit(0);
                    }
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("Tingvia Server failed to start");

    app.run(|_, event| {
        // 最后一个窗口关了不退出；只有托盘「退出」（带退出码）才退
        if let RunEvent::ExitRequested { api, code: None, .. } = event {
            api.prevent_exit();
        }
    });
}
