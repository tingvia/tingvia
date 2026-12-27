// 小程序自己的设置，和数据放在同一个文件夹（%LOCALAPPDATA%\Tingvia Server Data）：
// 不放安装目录，也不放 <identifier> 目录——卸载时勾「删除应用程序数据」会清掉后者
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

pub const DEFAULT_PORT: u16 = 8080;
pub const DB: &str = "tingvia.db";
/// 两份内容一样，先后写：断电最多坏一份
const FILES: [&str; 2] = ["settings.json", "settings.json.bak"];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub port: u16,
    /// 服务端的数据目录；空 = 还没走完向导
    pub data_dir: Option<PathBuf>,
    /// 已经告诉过用户「关窗口不会停」
    pub close_hint_shown: bool,
    /// 数据放在「下载」这类地方的，已经提醒过别删
    pub data_hint_shown: bool,
    /// 用户在 UAC 里点过「否」：不再每次启动都问，窗口里留一个按钮
    pub network_declined: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { port: DEFAULT_PORT, data_dir: None, close_hint_shown: false, data_hint_shown: false, network_declined: false }
    }
}

impl Settings {
    /// 主文件读不出来就用备份；读不出来的原因交给 log（文件不存在是第一次用，不算）
    pub fn load(home: &Path, log: impl Fn(&str)) -> Self {
        for name in FILES {
            match fs::read(home.join(name)).and_then(|b| Ok(serde_json::from_slice(&b)?)) {
                Ok(s) => return s,
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => log(&format!("[app] Couldn't read {name}: {e}")),
            }
        }
        Settings::default()
    }

    /// 先写临时文件、刷到磁盘，再改名：不刷的话断电后可能留下名字对、内容空的文件。内容没变就不写
    pub fn save(&self, home: &Path) -> io::Result<()> {
        fs::create_dir_all(home)?;
        let json = serde_json::to_vec_pretty(self)?;
        for name in FILES {
            let path = home.join(name);
            if fs::read(&path).is_ok_and(|old| old == json) {
                continue;
            }
            let tmp = home.join(format!("{name}.tmp"));
            let mut f = File::create(&tmp)?;
            f.write_all(&json)?;
            f.sync_all()?;
            drop(f);
            fs::rename(tmp, path)?;
        }
        Ok(())
    }
}

pub fn has_data(dir: &Path) -> bool {
    dir.join(DB).is_file()
}

/// 用户指的「以前的数据」：可以是 data 文件夹本身，也可以是放旧 exe 的那个文件夹
pub fn find_data(picked: &Path) -> Option<PathBuf> {
    [picked.to_path_buf(), picked.join("data")].into_iter().find(|d| has_data(d))
}

fn fold(p: &Path) -> PathBuf {
    if cfg!(windows) { PathBuf::from(p.to_string_lossy().to_lowercase()) } else { p.to_path_buf() }
}

pub fn within(inner: &Path, outer: &Path) -> bool {
    fold(inner).starts_with(fold(outer))
}

/// 解开目录联接后的真实位置；还不存在的解析上一级再拼回去，解不开（有的网络盘不支持）就用原样
fn real(p: &Path) -> PathBuf {
    match (p.canonicalize(), p.parent(), p.file_name()) {
        (Ok(r), ..) => plain(r),
        (_, Some(parent), Some(name)) => real(parent).join(name),
        _ => p.to_path_buf(),
    }
}

/// Windows 的 canonicalize 给出 \\?\C:\…、\\?\UNC\主机\…，换回平常的写法才能和没解析过的比较
fn plain(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    match (s.strip_prefix(r"\\?\UNC\"), s.strip_prefix(r"\\?\")) {
        (Some(rest), _) => format!(r"\\{rest}").into(),
        (_, Some(rest)) => rest.into(),
        _ => p,
    }
}

pub fn readable(dir: &Path) -> bool {
    fs::read_dir(dir).is_ok()
}

/// 往向导的列表里加一个文件夹。服务端不收的（validateLibraryPath）在这里就说清楚，不等启动后只写进日志。
/// 媒体库不能互相包含：已经包含在内的不加，被新的包含的去掉。返回错误代号，见 ui/src/i18n.ts
pub fn add_folder(list: &mut Vec<PathBuf>, new: PathBuf, home: &Path) -> Result<(), &'static str> {
    let (at, home) = (real(&new), real(home));
    // 整个用户文件夹这种：里面有服务端自己的数据
    if within(&home, &at) || within(&at, &home) {
        return Err("too_wide");
    }
    if !readable(&new) {
        return Err("unreadable");
    }
    if list.iter().any(|p| within(&at, &real(p))) {
        return Err("already_added");
    }
    list.retain(|p| !within(&real(p), &at));
    list.push(new);
    Ok(())
}

/// 是不是容易被顺手清掉的位置：下载、桌面、临时文件夹（known 是系统给的真实位置），或者名字就叫这个的文件夹
pub fn easily_cleaned(dir: &Path, known: &[PathBuf]) -> bool {
    const NAMES: [&str; 6] = ["downloads", "download", "下载", "temp", "tmp", "临时文件"];
    known.iter().any(|k| within(dir, k)) || dir.components().any(|c| NAMES.contains(&c.as_os_str().to_string_lossy().to_lowercase().as_str()))
}

/// 和服务端的规则一致（server/src/context.ts setAdminPassword）
pub fn password_ok(p: &str) -> bool {
    const PLACEHOLDERS: [&str; 6] = ["换成你的密码", "换成你自己的密码", "change-me", "changeme", "password", "your-password"];
    // 服务端按 UTF-16 数长度
    p.encode_utf16().count() >= 8 && !PLACEHOLDERS.contains(&p.trim().to_lowercase().as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tingvia-app-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn settings_round_trip_and_broken_file() {
        let d = tmp("settings");
        let load = || Settings::load(&d, |_| {});
        assert_eq!(load(), Settings::default());
        let s = Settings { port: 9000, data_dir: Some("/数据".into()), close_hint_shown: true, data_hint_shown: true, network_declined: true };
        s.save(&d).unwrap();
        assert_eq!(load(), s);
        // 断电留下的空文件：用备份，并且记日志
        fs::write(d.join("settings.json"), "").unwrap();
        let logged = std::cell::Cell::new(0);
        assert_eq!(Settings::load(&d, |_| logged.set(logged.get() + 1)), s);
        assert_eq!(logged.get(), 1);
        // 再存一次就把坏的那份补好；内容没变的不重写
        let before = fs::metadata(d.join("settings.json.bak")).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        s.save(&d).unwrap();
        assert_eq!(fs::read(d.join("settings.json")).unwrap(), fs::read(d.join("settings.json.bak")).unwrap());
        assert_eq!(fs::metadata(d.join("settings.json.bak")).unwrap().modified().unwrap(), before);
        for name in FILES {
            fs::write(d.join(name), "{oops").unwrap();
        }
        assert_eq!(load(), Settings::default());
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn finds_old_data_next_to_exe() {
        let d = tmp("old");
        assert_eq!(find_data(&d), None);
        fs::create_dir(d.join("data")).unwrap();
        fs::write(d.join("data").join(DB), "").unwrap();
        assert_eq!(find_data(&d), Some(d.join("data")));
        assert_eq!(find_data(&d.join("data")), Some(d.join("data")));
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn folders_do_not_nest() {
        let d = tmp("folders");
        let home = d.join("home");
        // 第一次用时自己的文件夹还没建
        assert_eq!(add_folder(&mut vec![], d.clone(), &home), Err("too_wide"));
        for (from, to) in [(r"\\?\C:\书", r"C:\书"), (r"\\?\UNC\NAS\书", r"\\NAS\书"), ("/书", "/书")] {
            assert_eq!(plain(from.into()), PathBuf::from(to));
        }
        for p in ["home/data", "书/a", "书/b", "课", "书架"] {
            fs::create_dir_all(d.join(p)).unwrap();
        }
        let mut l = vec![];
        let mut add = |p: &str| add_folder(&mut l, d.join(p), &home);
        assert_eq!(add("书/a"), Ok(()));
        assert_eq!(add("课"), Ok(()));
        assert_eq!(add("书"), Ok(()));
        assert_eq!(add("书/b"), Err("already_added"));
        assert_eq!(add("书架"), Ok(()));
        assert_eq!(add("没有"), Err("unreadable"));
        assert_eq!(add(""), Err("too_wide"));
        assert_eq!(add("home/data"), Err("too_wide"));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(home.join("data"), d.join("链接")).unwrap();
            assert_eq!(add("链接"), Err("too_wide"));
        }
        assert_eq!(l, ["课", "书", "书架"].map(|p| d.join(p)));
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn places_people_clean_up() {
        let known = [PathBuf::from("/u/张三/Desktop"), PathBuf::from("/u/张三/我的下载")];
        for p in ["/u/张三/Desktop/tingvia/data", "/u/张三/我的下载/data", "/u/张三/Downloads/data", "/d/下载/tingvia/data", "/d/TEMP/data"] {
            assert!(easily_cleaned(Path::new(p), &known), "{p}");
        }
        for p in ["/u/张三/Desktop2/data", "/d/tingvia/data", "/d/下载好的书/data", "/u/张三/Tingvia Server Data/data"] {
            assert!(!easily_cleaned(Path::new(p), &known), "{p}");
        }
    }

    #[test]
    fn passwords() {
        assert!(password_ok("八个字的密码可以"));
        assert!(!password_ok("short"));
        assert!(!password_ok("Password"));
    }
}
