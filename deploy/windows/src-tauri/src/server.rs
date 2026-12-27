// 管着服务端子进程：启动、停止、意外退出后重启，以及窗口要显示的全部状态。
// 状态都在这里，不在页面里：窗口平时是销毁的（见 main.rs），重新打开时整份取走。
//
// 和服务端的约定见 server/src/lib/managed.ts：标准输入发命令，标准输出里带前缀的行是状态，其余是日志。
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Arc, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use socket2::{Domain, Socket, Type};

use crate::{
    job::Job,
    log::Log,
    network,
    settings::{has_data, Settings, DB},
};

const EVENT_PREFIX: &str = "@tingvia ";
/// 让服务端自己收尾最多等这么久，之后整组结束
pub const STOP_TIMEOUT: Duration = Duration::from_secs(8);
/// 跑了这么久才意外退出的，自动重启；一启动就退的不反复试
const RESTART_AFTER: Duration = Duration::from_secs(60);
/// 开机自动启动时，数据所在的盘可能还没接好：等这么久再说找不到
const DATA_WAIT: Duration = Duration::from_secs(60);
/// 找不到数据之后，隔这么久看一次有没有回来
const DATA_POLL: Duration = if cfg!(test) { Duration::from_millis(50) } else { Duration::from_secs(5) };

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Status {
    Stopped,
    /// asking：正在等用户回答 UAC
    Starting { asking: bool },
    Running,
    Stopping,
    Failed { reason: Reason, detail: String },
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    /// 端口被别的程序占用；detail 是建议换的端口
    Port,
    /// 端口上已经有一个 Tingvia Server；detail 是建议换的端口，空 = 它正用着同一份数据（以前那个黑色窗口），只能先关掉它
    Another,
    /// 数据文件夹不见了（移动硬盘没接）；detail 是路径
    Data,
    /// 程序文件缺了或跑不起来（杀毒软件）
    Program,
    Crashed,
    Other,
}

#[derive(Deserialize)]
#[serde(tag = "event", rename_all = "camelCase")]
enum Event {
    Ready { addresses: Vec<String>, version: String },
    Addresses { addresses: Vec<String> },
    Password { ok: bool },
    Busy { busy: bool },
    Failed { reason: String, message: String },
}

struct Running {
    stdin: ChildStdin,
    job: Arc<Job>,
    since: Instant,
}

pub struct Inner {
    pub settings: Settings,
    pub status: Status,
    pub addresses: Vec<String>,
    pub version: String,
    /// 向导里设的密码：只在内存里，服务端收下就清掉（中途失败重试还要用）
    pub password: Option<String>,
    pub quitting: bool,
    /// 服务端说有人在听、有任务在跑（power.rs 看它）
    pub busy: bool,
    /// 开机自动启动的这一次：数据盘没接好时多等一会儿
    pub booting: bool,
    running: Option<Running>,
    /// 每次启动、取消加一：等 UAC 的那段时间里用户点了停止，回来就不接着启动
    turn: u64,
    restart: bool,
    password_reply: Option<mpsc::Sender<bool>>,
}

pub struct Server {
    pub home: PathBuf,
    pub log: Log,
    inner: Mutex<Inner>,
    /// 状态变了（参数：是不是刚出错，要把窗口叫出来）
    changed: Box<dyn Fn(bool) + Send + Sync>,
}

impl Server {
    pub fn new(home: PathBuf, changed: Box<dyn Fn(bool) + Send + Sync>) -> Arc<Self> {
        let log = Log::new(&home);
        let settings = Settings::load(&home, |l| log.line(l));
        Arc::new(Server {
            log,
            inner: Mutex::new(Inner {
                settings,
                status: Status::Stopped,
                addresses: vec![],
                version: String::new(),
                password: None,
                quitting: false,
                busy: false,
                booting: false,
                running: None,
                turn: 0,
                restart: false,
                password_reply: None,
            }),
            home,
            changed,
        })
    }

    pub fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 改一下状态并通知窗口
    pub fn update<T>(&self, f: impl FnOnce(&mut Inner) -> T) -> T {
        let out = f(&mut self.lock());
        (self.changed)(false);
        out
    }

    /// 改设置并存盘。向导还没走完（密码没交给服务端）时不记数据目录，下次打开还是向导
    pub fn save(&self, f: impl FnOnce(&mut Settings)) {
        let s = {
            let mut i = self.lock();
            f(&mut i.settings);
            let mut s = i.settings.clone();
            if i.password.is_some() {
                s.data_dir = None;
            }
            s
        };
        if let Err(e) = s.save(&self.home) {
            self.log.line(&format!("[app] Couldn't save settings: {e}"));
        }
        (self.changed)(false);
    }

    pub fn start(self: &Arc<Self>) {
        let turn = {
            let mut i = self.lock();
            if !matches!(i.status, Status::Stopped | Status::Failed { .. }) || i.settings.data_dir.is_none() || i.quitting {
                return;
            }
            i.turn += 1;
            i.status = Status::Starting { asking: false };
            i.turn
        };
        (self.changed)(false);
        let me = self.clone();
        thread::spawn(move || {
            if let Err((reason, detail)) = me.run(turn) {
                me.fail(turn, reason, detail);
            }
        });
    }

    fn fail(self: &Arc<Self>, turn: u64, reason: Reason, detail: String) {
        self.log.line(&format!("[app] Not running: {reason:?} {detail}"));
        {
            let mut i = self.lock();
            if i.turn != turn {
                return;
            }
            i.status = Status::Failed { reason, detail };
        }
        (self.changed)(true);
        if reason == Reason::Data {
            self.start_when_data_returns(turn);
        }
    }

    /// 硬盘接回来了就自己启动，不用人去点「再试一次」
    fn start_when_data_returns(self: &Arc<Self>, turn: u64) {
        let me = self.clone();
        thread::spawn(move || loop {
            thread::sleep(DATA_POLL);
            let dir = {
                let i = me.lock();
                if i.turn != turn || !matches!(i.status, Status::Failed { reason: Reason::Data, .. }) {
                    return;
                }
                i.settings.data_dir.clone()
            };
            if dir.is_some_and(|d| has_data(&d)) {
                return me.start();
            }
        });
    }

    /// 在 UAC 里点过「否」，后来又在 Windows 自己的询问或防火墙设置里放行了：不再提醒「可能连不上」
    pub fn recheck_network(&self) {
        if self.lock().settings.network_declined && network::allowed(&server_exe()) {
            self.save(|s| s.network_declined = false);
        }
    }

    /// 点过「否」的，服务开始监听时 Windows 会自己再问一次：接下来两分钟留意用户有没有点「允许」
    fn watch_network(self: &Arc<Self>) {
        let me = self.clone();
        thread::spawn(move || {
            for _ in 0..24 {
                thread::sleep(Duration::from_secs(5));
                me.recheck_network();
                let i = me.lock();
                if !i.settings.network_declined || i.status != Status::Running {
                    return;
                }
            }
        });
    }

    /// 从启动到退出都在这一个线程里
    fn run(self: &Arc<Self>, turn: u64) -> Result<(), (Reason, String)> {
        let exe = server_exe();
        if !exe.is_file() {
            return Err((Reason::Program, exe.display().to_string()));
        }
        self.recheck_network();
        let (dir, port, password, declined, booting) = {
            let mut i = self.lock();
            let booting = std::mem::take(&mut i.booting);
            (i.settings.data_dir.clone().unwrap_or_default(), i.settings.port, i.password.clone(), i.settings.network_declined, booting)
        };
        let end = Instant::now() + if booting { DATA_WAIT } else { Duration::ZERO };
        while password.is_none() && !has_data(&dir) && Instant::now() < end {
            thread::sleep(DATA_POLL);
            if self.lock().turn != turn {
                return Ok(());
            }
        }
        // 数据不见了就别启动：服务端会当成第一次用，建一个空的新库
        if password.is_none() && !has_data(&dir) {
            return Err((Reason::Data, dir.display().to_string()));
        }
        // 服务端先升级数据库、后占端口：旧的还开着时别让它碰到同一份数据
        if !is_free(port) && is_tingvia(port) {
            return Err(another(&dir, port));
        }
        if !declined && ask_network() && !network::allowed(&exe) {
            self.update(|i| i.status = Status::Starting { asking: true });
            let ok = network::ask(&exe);
            if self.lock().turn != turn {
                return Ok(());
            }
            self.save(|s| s.network_declined = !ok);
            self.update(|i| i.status = Status::Starting { asking: false });
        }

        let mut child = spawn(&exe, &dir, port).map_err(|e| (Reason::Program, e.to_string()))?;
        let job = match Job::adopt(&child) {
            Ok(j) => Arc::new(j),
            Err(e) => {
                let _ = child.kill();
                return Err((Reason::Other, e.to_string()));
            }
        };
        let mut stdin = child.stdin.take().unwrap();
        let hello = match &password {
            Some(p) => serde_json::json!({ "cmd": "start", "adminPassword": p }),
            None => serde_json::json!({ "cmd": "start" }),
        };
        let _ = send(&mut stdin, &hello);
        {
            let mut i = self.lock();
            if i.turn != turn {
                job.kill();
                return Ok(());
            }
            i.running = Some(Running { stdin, job: job.clone(), since: Instant::now() });
        }

        let stderr = child.stderr.take().unwrap();
        let me = self.clone();
        thread::spawn(move || lines(stderr, |l| me.log.line(l)));
        let mut failure = None;
        lines(child.stdout.take().unwrap(), |l| match l.strip_prefix(EVENT_PREFIX).map(serde_json::from_str::<Event>) {
            Some(Ok(e)) => self.event(e, &mut failure),
            _ => self.log.line(l),
        });
        let code = child.wait().ok().and_then(|s| s.code());
        // 服务端没了，它的子进程也一起收掉
        job.kill();

        let (was, since, restart) = {
            let mut i = self.lock();
            let since = i.running.take().map(|r| r.since.elapsed()).unwrap_or_default();
            i.password_reply = None;
            i.addresses.clear();
            i.busy = false;
            let was = std::mem::replace(&mut i.status, Status::Stopped);
            (was, since, std::mem::take(&mut i.restart))
        };
        match was {
            Status::Stopping => {
                (self.changed)(false);
                if restart {
                    self.start();
                }
                Ok(())
            }
            Status::Running => {
                self.log.line(&format!("[app] Server exited unexpectedly (code {code:?})"));
                if since < RESTART_AFTER {
                    return Err((Reason::Crashed, String::new()));
                }
                (self.changed)(false);
                self.start();
                Ok(())
            }
            // 谁占着端口等我们自己的进程退出了再看，不然会把它当成占着数据的那个
            _ => Err(match failure {
                Some((Reason::Port, _)) if is_tingvia(port) => another(&dir, port),
                Some((Reason::Port, _)) => (Reason::Port, free_port(port).to_string()),
                other => other.unwrap_or((Reason::Crashed, String::new())),
            }),
        }
    }

    fn event(self: &Arc<Self>, e: Event, failure: &mut Option<(Reason, String)>) {
        match e {
            Event::Ready { addresses, version } => {
                {
                    let mut i = self.lock();
                    i.password = None;
                    i.addresses = addresses;
                    i.version = version;
                    // 启动途中点了停止的，保持「正在停止」
                    if matches!(i.status, Status::Starting { .. }) {
                        i.status = Status::Running;
                    }
                }
                self.save(|_| {});
                if self.lock().settings.network_declined {
                    self.watch_network();
                }
            }
            Event::Addresses { addresses } => self.update(|i| i.addresses = addresses),
            Event::Busy { busy } => self.lock().busy = busy,
            Event::Password { ok } => {
                if let Some(tx) = self.lock().password_reply.take() {
                    let _ = tx.send(ok);
                }
            }
            Event::Failed { reason, message } => {
                *failure = Some(match reason.as_str() {
                    "port" => (Reason::Port, String::new()),
                    _ => (Reason::Other, message),
                });
            }
        }
    }

    pub fn stop(self: &Arc<Self>) {
        let job = {
            let mut i = self.lock();
            match i.running.as_mut() {
                Some(r) => {
                    let _ = send(&mut r.stdin, &serde_json::json!({ "cmd": "stop" }));
                    let job = r.job.clone();
                    i.status = Status::Stopping;
                    Some(job)
                }
                None => {
                    i.turn += 1;
                    i.status = Status::Stopped;
                    None
                }
            }
        };
        (self.changed)(false);
        if let Some(job) = job {
            let me = self.clone();
            thread::spawn(move || {
                let end = Instant::now() + STOP_TIMEOUT;
                while Instant::now() < end {
                    thread::sleep(Duration::from_millis(100));
                    if !me.lock().running.as_ref().is_some_and(|r| Arc::ptr_eq(&r.job, &job)) {
                        return;
                    }
                }
                me.log.line("[app] Server didn't stop in time, ending it");
                job.kill();
            });
        }
    }

    /// 换端口：在运行就重启，没在运行就启动
    pub fn set_port(self: &Arc<Self>, port: u16) {
        self.save(|s| s.port = port);
        let running = {
            let mut i = self.lock();
            let running = i.running.is_some();
            i.restart = running;
            running
        };
        if running {
            self.stop();
        } else {
            self.start();
        }
    }

    pub fn is_up(&self) -> bool {
        self.lock().running.is_some()
    }

    /// 重设管理员密码，等服务端答复
    pub fn reset_password(&self, password: &str) -> bool {
        let (tx, rx) = mpsc::channel();
        {
            let mut i = self.lock();
            i.password_reply = Some(tx);
            let Some(r) = i.running.as_mut() else { return false };
            if send(&mut r.stdin, &serde_json::json!({ "cmd": "password", "password": password })).is_err() {
                return false;
            }
        }
        rx.recv_timeout(Duration::from_secs(10)).unwrap_or(false)
    }
}

pub fn ask_network() -> bool {
    std::env::var("TINGVIA_FIREWALL").as_deref() != Ok("0")
}

/// 装在小程序旁边的服务端
pub fn server_exe() -> PathBuf {
    // 在 Mac 上开发时用本机的二进制
    #[cfg(debug_assertions)]
    if let Some(p) = std::env::var_os("TINGVIA_SERVER_EXE") {
        return p.into();
    }
    let name = if cfg!(windows) { "tingvia-server.exe" } else { "tingvia-server" };
    std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join(name))).unwrap_or_else(|| name.into())
}

fn spawn(exe: &Path, dir: &Path, port: u16) -> std::io::Result<Child> {
    let mut cmd = Command::new(exe);
    cmd.env("TINGVIA_MANAGED", "1")
        .env("TINGVIA_DATA_DIR", dir)
        .env("PORT", port.to_string())
        // 以前给裸 exe 设过的环境变量不该影响这里
        .env_remove("TINGVIA_ADMIN_PASSWORD")
        .env_remove("TINGVIA_RESET_ADMIN_PASSWORD")
        .env_remove("TINGVIA_DB_PATH")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // 有控制台但不显示；服务端再启动的 ffmpeg 等共用它，也不会弹窗口
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    cmd.spawn()
}

fn send(stdin: &mut ChildStdin, msg: &serde_json::Value) -> std::io::Result<()> {
    writeln!(stdin, "{msg}")?;
    stdin.flush()
}

fn lines(input: impl Read, mut f: impl FnMut(&str)) {
    let mut input = BufReader::new(input);
    let mut buf = vec![];
    while input.read_until(b'\n', &mut buf).is_ok_and(|n| n > 0) {
        f(String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n']));
        buf.clear();
    }
}

/// 占着端口的是不是另一个 Tingvia Server
fn is_tingvia(port: u16) -> bool {
    let get = || -> std::io::Result<String> {
        let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
        let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(1))?;
        s.set_read_timeout(Some(Duration::from_secs(2)))?;
        write!(s, "GET /api/v1/server/info HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
        let mut out = vec![];
        // 对方不关连接时读到超时为止，已经读到的照样用
        let _ = s.take(64 * 1024).read_to_end(&mut out);
        Ok(String::from_utf8_lossy(&out).into_owned())
    };
    get().is_ok_and(|r| r.contains("\"protocolVersion\""))
}

/// 端口上是另一个 Tingvia Server。用着同一份数据的不能换个端口一起跑
fn another(dir: &Path, port: u16) -> (Reason, String) {
    let detail = if in_use(&dir.join(DB)) { String::new() } else { free_port(port).to_string() };
    (Reason::Another, detail)
}

/// 有没有别的程序正开着这个文件：要求独占地打开，开着就会被拒绝
#[cfg(windows)]
fn in_use(file: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const SHARING_VIOLATION: i32 = 32;
    std::fs::OpenOptions::new().read(true).share_mode(0).open(file).is_err_and(|e| e.raw_os_error() == Some(SHARING_VIOLATION))
}

#[cfg(not(windows))]
fn in_use(_: &Path) -> bool {
    false
}

/// 只绑定、不监听：标准库的 TcpListener 会真的开始监听，Windows 防火墙会为这个小程序弹一次询问
fn is_free(port: u16) -> bool {
    let addr = SocketAddr::from((Ipv4Addr::UNSPECIFIED, port));
    Socket::new(Domain::IPV4, Type::STREAM, None).and_then(|s| s.bind(&addr.into())).is_ok()
}

fn free_port(taken: u16) -> u16 {
    (taken.saturating_add(1)..=u16::MAX).take(50).find(|p| is_free(*p)).unwrap_or(18080)
}

#[cfg(test)]
mod tests {
    use std::net::TcpListener;

    use super::*;

    #[test]
    fn finds_who_has_the_port() {
        let l = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        assert_ne!(free_port(port), port);
        // 占着的要能看出来：从它前一个找起，不能给出它
        assert_ne!(free_port(port - 1), port);
        thread::spawn(move || {
            for body in ["{}", r#"{"protocolVersion":"1.4"}"#] {
                let (mut s, _) = l.accept().unwrap();
                let _ = s.read(&mut [0; 1024]);
                let _ = write!(s, "HTTP/1.1 200 OK\r\n\r\n{body}");
            }
        });
        assert!(!is_tingvia(port));
        assert!(is_tingvia(port));
    }

    #[test]
    fn parses_events() {
        let e = r#"{"event":"ready","port":8080,"addresses":["http://192.168.1.2:8080"],"version":"0.12.0"}"#;
        assert!(matches!(serde_json::from_str(e), Ok(Event::Ready { addresses, .. }) if addresses.len() == 1));
        assert!(matches!(serde_json::from_str(r#"{"event":"failed","reason":"port","message":"x"}"#), Ok(Event::Failed { .. })));
        assert!(matches!(serde_json::from_str(r#"{"event":"busy","busy":true}"#), Ok(Event::Busy { busy: true })));
    }

    #[cfg(windows)]
    #[test]
    fn sees_a_file_in_use() {
        let p = std::env::temp_dir().join(format!("tingvia-in-use-{}", std::process::id()));
        let f = std::fs::File::create(&p).unwrap();
        assert!(in_use(&p));
        drop(f);
        assert!(!in_use(&p));
        std::fs::remove_file(p).unwrap();
    }

    /// 用一个假的服务端（脚本）走一遍启动、停止
    #[cfg(unix)]
    mod with_fake_server {
        use std::{fs, os::unix::fs::PermissionsExt, sync::Once};

        use super::*;

        /// 收到第一行就说就绪，收到 stop 退出；启动过就在数据目录留下 started
        const SCRIPT: &str = r#"#!/bin/sh
read -r first
: > "$TINGVIA_DATA_DIR/started"
echo '@tingvia {"event":"ready","port":1,"addresses":[],"version":"9.9.9"}'
echo '@tingvia {"event":"busy","busy":true}'
echo '@tingvia {"event":"from-the-future","x":1}'
while read -r line; do case "$line" in *stop*) exit 0;; esac; done
"#;

        fn server(name: &str, port: u16) -> (Arc<Server>, PathBuf) {
            static EXE: Once = Once::new();
            EXE.call_once(|| {
                let exe = std::env::temp_dir().join(format!("tingvia-fake-server-{}", std::process::id()));
                fs::write(&exe, SCRIPT).unwrap();
                fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
                std::env::set_var("TINGVIA_SERVER_EXE", exe);
            });
            let home = std::env::temp_dir().join(format!("tingvia-app-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&home);
            let data = home.join("data");
            fs::create_dir_all(&data).unwrap();
            Settings { port, data_dir: Some(data.clone()), ..Settings::default() }.save(&home).unwrap();
            (Server::new(home, Box::new(|_| {})), data)
        }

        fn wait(srv: &Server, what: &str, f: impl Fn(&Inner) -> bool) {
            for _ in 0..200 {
                if f(&srv.lock()) {
                    return;
                }
                thread::sleep(Duration::from_millis(25));
            }
            panic!("没等到{what}：{:?}", srv.lock().status);
        }

        fn finish(srv: Arc<Server>) {
            srv.stop();
            wait(&srv, "停止", |i| i.status == Status::Stopped);
            fs::remove_dir_all(&srv.home).unwrap();
        }

        fn unused() -> u16 {
            TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap().local_addr().unwrap().port()
        }

        #[test]
        fn starts_by_itself_when_the_data_comes_back() {
            let (srv, data) = server("data-back", unused());
            srv.start();
            wait(&srv, "找不到数据", |i| matches!(i.status, Status::Failed { reason: Reason::Data, .. }));
            fs::write(data.join(DB), "").unwrap();
            wait(&srv, "自己启动", |i| i.status == Status::Running);
            // 在忙；服务端停了就不算了。不认识的事件只当日志
            wait(&srv, "在忙", |i| i.busy);
            srv.stop();
            wait(&srv, "停止", |i| i.status == Status::Stopped);
            assert!(!srv.lock().busy);
            fs::remove_dir_all(&srv.home).unwrap();
        }

        #[test]
        fn waits_for_the_data_when_starting_with_windows() {
            let (srv, data) = server("boot", unused());
            srv.lock().booting = true;
            srv.start();
            thread::sleep(Duration::from_millis(300));
            assert!(matches!(srv.lock().status, Status::Starting { .. }));
            fs::write(data.join(DB), "").unwrap();
            wait(&srv, "启动", |i| i.status == Status::Running);
            finish(srv);
        }

        #[test]
        fn another_server_is_found_before_touching_the_data() {
            let l = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
            let port = l.local_addr().unwrap().port();
            thread::spawn(move || {
                for s in l.incoming() {
                    let mut s = s.unwrap();
                    let _ = s.read(&mut [0; 1024]);
                    let _ = write!(s, "HTTP/1.1 200 OK\r\n\r\n{{\"protocolVersion\":\"1.4\"}}");
                }
            });
            let (srv, data) = server("another", port);
            fs::write(data.join(DB), "").unwrap();
            srv.start();
            // 数据没被占着：给出能换的端口
            wait(&srv, "已经有一个", |i| matches!(&i.status, Status::Failed { reason: Reason::Another, detail } if detail.parse::<u16>().is_ok_and(|p| p != port)));
            assert!(!data.join("started").exists());
            fs::remove_dir_all(&srv.home).unwrap();
        }

        #[test]
        fn forgets_the_declined_prompt_once_allowed() {
            let (srv, data) = server("allowed", unused());
            fs::write(data.join(DB), "").unwrap();
            // 不是 Windows 时 network::allowed 总是 true，相当于后来放行了
            srv.save(|s| s.network_declined = true);
            srv.start();
            wait(&srv, "启动", |i| i.status == Status::Running);
            assert!(!srv.lock().settings.network_declined);
            finish(srv);
        }
    }
}
