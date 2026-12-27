// 服务端的输出写进 <数据>/logs/server.log，超过 2 MB 换一个新文件，只留上一份
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

const MAX: u64 = 2 * 1024 * 1024;

pub struct Log {
    pub dir: PathBuf,
    file: Mutex<Option<File>>,
}

impl Log {
    pub fn new(home: &Path) -> Self {
        Log { dir: home.join("logs"), file: Mutex::new(None) }
    }

    pub fn line(&self, text: &str) {
        // 兜底：小程序总会自己给密码，服务端不该再随机生成；万一生成了也不留在日志里
        let text = match text.split_once("admin password: ") {
            Some((head, _)) => format!("{head}admin password: (hidden)"),
            None => text.to_string(),
        };
        let mut file = self.file.lock().unwrap();
        if file.as_ref().and_then(|f| f.metadata().ok()).is_some_and(|m| m.len() > MAX) {
            *file = None;
            let _ = fs::rename(self.path(), self.dir.join("server.old.log"));
        }
        if file.is_none() {
            let _ = fs::create_dir_all(&self.dir);
            *file = OpenOptions::new().create(true).append(true).open(self.path()).ok();
        }
        if let Some(f) = file.as_mut() {
            let _ = writeln!(f, "{} {text}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"));
        }
    }

    fn path(&self) -> PathBuf {
        self.dir.join("server.log")
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn hides_generated_password() {
        let d = std::env::temp_dir().join(format!("tingvia-app-log-{}", std::process::id()));
        let log = super::Log::new(&d);
        log.line("[tingvia] Generated an initial admin password: s3cret  (change it)");
        let text = std::fs::read_to_string(log.path()).unwrap();
        assert!(text.contains("(hidden)") && !text.contains("s3cret"));
        std::fs::remove_dir_all(d).unwrap();
    }
}
