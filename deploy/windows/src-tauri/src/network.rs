// 让家里其他设备连得上：给 tingvia-server.exe 加一条 Windows 防火墙入站规则（只放行本地子网），要一次管理员权限。
// 规则内容和裸 exe 自己加的一样（server/src/lib/windows-firewall.ts）；区别是这里由小程序自己提权，
// UAC 提示上写的是 Tingvia Server，而不是「Windows 命令处理程序」；有没有规则从注册表读，用户名是中文也认得出。
#![cfg_attr(not(windows), allow(dead_code))]
use std::path::Path;

pub const ALLOW_ARG: &str = "--allow-network";

/// 一条防火墙规则（注册表里的格式：v2.33|Action=Allow|Active=TRUE|Dir=In|App=C:\…|Name=…|）是不是放行这个程序的入站规则
fn allows(rule: &str, exe: &str) -> bool {
    let has = |k: &str, v: &str| rule.split('|').any(|f| f.split_once('=').is_some_and(|(a, b)| a == k && b.to_lowercase() == v.to_lowercase()));
    has("Action", "Allow") && has("Active", "TRUE") && has("Dir", "In") && has("App", exe)
}

#[cfg(windows)]
mod imp {
    use super::{allows, Path, ALLOW_ARG};
    use std::{mem, os::windows::ffi::OsStrExt, os::windows::process::CommandExt, process::Command, ptr};
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{GetExitCodeProcess, WaitForSingleObject, CREATE_NO_WINDOW},
        UI::{
            Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW},
            WindowsAndMessaging::SW_HIDE,
        },
    };

    pub fn allowed(exe: &Path) -> bool {
        const KEY: &str = r"SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules";
        let exe = exe.to_string_lossy();
        winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE)
            .open_subkey(KEY)
            .is_ok_and(|k| k.enum_values().flatten().any(|(_, v)| allows(&v.to_string(), &exe)))
    }

    /// 弹 UAC，用管理员权限再启动一次自己（只加规则就退出）。用户点「否」或失败返回 false
    pub fn ask(exe: &Path) -> bool {
        let Ok(me) = std::env::current_exe() else { return false };
        let wide = |s: &std::ffi::OsStr| s.encode_wide().chain([0]).collect::<Vec<u16>>();
        let (verb, file, args) = (wide("runas".as_ref()), wide(me.as_os_str()), wide(ALLOW_ARG.as_ref()));
        unsafe {
            let mut info: SHELLEXECUTEINFOW = mem::zeroed();
            info.cbSize = mem::size_of::<SHELLEXECUTEINFOW>() as u32;
            info.fMask = SEE_MASK_NOCLOSEPROCESS;
            info.lpVerb = verb.as_ptr();
            info.lpFile = file.as_ptr();
            info.lpParameters = args.as_ptr();
            info.lpDirectory = ptr::null();
            info.nShow = SW_HIDE;
            if ShellExecuteExW(&mut info) == 0 || info.hProcess.is_null() {
                return false;
            }
            WaitForSingleObject(info.hProcess, 60_000);
            let mut code = 1;
            GetExitCodeProcess(info.hProcess, &mut code);
            CloseHandle(info.hProcess);
            code == 0 && allowed(exe)
        }
    }

    /// 提权后的那一次：删掉这个程序已有的入站规则（包括系统弹窗点「取消」留下的阻止规则），再加我们的
    pub fn add_rule(exe: &Path) -> bool {
        let netsh = |args: &[String]| {
            Command::new("netsh").args(["advfirewall", "firewall"]).args(args).creation_flags(CREATE_NO_WINDOW).status().is_ok_and(|s| s.success())
        };
        let program = format!("program={}", exe.display());
        let words = |s: &str| s.split(' ').map(String::from).collect::<Vec<_>>();
        netsh(&[words("delete rule name=all dir=in"), vec![program.clone()]].concat());
        netsh(&[words("add rule"), vec!["name=Tingvia Server".into()], words("dir=in action=allow enable=yes profile=any remoteip=localsubnet"), vec![program]].concat())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::Path;
    pub fn allowed(_: &Path) -> bool {
        true
    }
    pub fn ask(_: &Path) -> bool {
        true
    }
    pub fn add_rule(_: &Path) -> bool {
        true
    }
}

pub use imp::{add_rule, allowed, ask};

#[cfg(test)]
mod tests {
    #[test]
    fn matches_rule() {
        let exe = r"C:\Users\张三\AppData\Local\Tingvia Server\tingvia-server.exe";
        let rule = format!(r"v2.33|Action=Allow|Active=TRUE|Dir=In|RA4=LocalSubnet|App={}|Name=Tingvia Server|", exe.to_uppercase());
        assert!(super::allows(&rule, exe));
        assert!(!super::allows(&rule.replace("Allow", "Block"), exe));
        assert!(!super::allows(&rule, r"C:\other.exe"));
    }
}
