// 有人在听、在转有声书时，不让电脑因为没人动键盘鼠标而自动睡眠。
// 只管「自动」睡眠：照样会关屏幕，手动睡眠、合上盖子也照常。用电池时不管，免得把电放光。
use std::{sync::Arc, thread, time::Duration};

use crate::server::{Server, Status};

const CHECK_EVERY: Duration = Duration::from_secs(5);

fn keep_awake(running: bool, busy: bool, on_battery: bool) -> bool {
    running && busy && !on_battery
}

/// 一直开着的一个线程：Windows 把「别睡」的要求记在提出它的线程上，线程没了要求也就没了
pub fn watch(srv: Arc<Server>) {
    thread::spawn(move || {
        let mut held = false;
        loop {
            let want = {
                let i = srv.lock();
                keep_awake(i.status == Status::Running, i.busy, imp::on_battery())
            };
            if want != held {
                held = want;
                imp::hold(held);
                srv.log.line(if held { "[app] Keeping the computer awake: someone is listening or a job is running" } else { "[app] The computer may sleep again" });
            }
            thread::sleep(CHECK_EVERY);
        }
    });
}

#[cfg(windows)]
mod imp {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SYSTEM_POWER_STATUS};

    pub fn on_battery() -> bool {
        unsafe {
            let mut s: SYSTEM_POWER_STATUS = std::mem::zeroed();
            // 0 = 没接电源；1 = 接着；255 = 不知道（台式机多半是 1），当作接着
            GetSystemPowerStatus(&mut s) != 0 && s.ACLineStatus == 0
        }
    }

    pub fn hold(on: bool) {
        unsafe { SetThreadExecutionState(if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS }) };
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn on_battery() -> bool {
        false
    }
    pub fn hold(_: bool) {}
}

#[cfg(test)]
mod tests {
    use super::keep_awake;

    #[test]
    fn only_while_busy_and_plugged_in() {
        assert!(keep_awake(true, true, false));
        assert!(!keep_awake(true, true, true));
        assert!(!keep_awake(true, false, false));
        assert!(!keep_awake(false, true, false));
    }
}
