// 小程序自己的设置，和数据放在同一个文件夹（%LOCALAPPDATA%\Tingvia Server Data）：
// 不放安装目录，也不放 <identifier> 目录——卸载时勾「删除应用程序数据」会清掉后者
use std::{
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

pub const DEFAULT_PORT: u16 = 8080;
const DB: &str = "tingvia.db";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub port: u16,
    /// 服务端的数据目录；空 = 还没走完向导
    pub data_dir: Option<PathBuf>,
    /// 已经告诉过用户「关窗口不会停」
    pub close_hint_shown: bool,
    /// 用户在 UAC 里点过「否」：不再每次启动都问，窗口里留一个按钮
    pub network_declined: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { port: DEFAULT_PORT, data_dir: None, close_hint_shown: false, network_declined: false }
    }
}

impl Settings {
    pub fn load(home: &Path) -> Self {
        fs::read(home.join("settings.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    /// 先写临时文件再改名：写到一半断电也不会丢设置
    pub fn save(&self, home: &Path) -> io::Result<()> {
        fs::create_dir_all(home)?;
        let tmp = home.join("settings.json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        fs::rename(tmp, home.join("settings.json"))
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

/// 往列表里加一个文件夹：媒体库不能互相包含，所以已经包含在内的不加，被新的包含的去掉
pub fn add_folder(list: &mut Vec<PathBuf>, new: PathBuf) {
    if list.iter().any(|p| within(&new, p)) {
        return;
    }
    list.retain(|p| !within(p, &new));
    list.push(new);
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
        assert_eq!(Settings::load(&d), Settings::default());
        let s = Settings { port: 9000, data_dir: Some("/数据".into()), close_hint_shown: true, network_declined: true };
        s.save(&d).unwrap();
        assert_eq!(Settings::load(&d), s);
        fs::write(d.join("settings.json"), "{oops").unwrap();
        assert_eq!(Settings::load(&d), Settings::default());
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
        let mut l = vec![];
        for p in ["/m/书/a", "/m/课", "/m/书", "/m/书/b", "/m/书架"] {
            add_folder(&mut l, p.into());
        }
        assert_eq!(l, ["/m/课", "/m/书", "/m/书架"].map(PathBuf::from));
    }

    #[test]
    fn passwords() {
        assert!(password_ok("八个字的密码可以"));
        assert!(!password_ok("short"));
        assert!(!password_ok("Password"));
    }
}
