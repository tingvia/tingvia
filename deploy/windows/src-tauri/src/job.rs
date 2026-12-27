// 服务端和它再启动的子进程（合成、听写、ffmpeg）都放进一个 Windows 作业对象：
// 小程序不管怎么没的（退出、崩溃、被任务管理器结束），句柄一关，整组进程跟着结束，不会留下孤儿。
use std::process::Child;

#[cfg(windows)]
mod imp {
    use super::Child;
    use std::{io, mem, os::windows::io::AsRawHandle, ptr};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE},
        System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        },
    };

    pub struct Job(HANDLE);
    // 句柄只是个编号，这几个 API 可以在任意线程调用
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        /// 要在给服务端发第一行之前调用：那之前它什么都不做，不会有子进程漏在外面
        pub fn adopt(child: &Child) -> io::Result<Job> {
            unsafe {
                let h = CreateJobObjectW(ptr::null(), ptr::null());
                if h.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let job = Job(h);
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let size = mem::size_of_val(&info) as u32;
                if SetInformationJobObject(h, JobObjectExtendedLimitInformation, &info as *const _ as *const _, size) == 0
                    || AssignProcessToJobObject(h, child.as_raw_handle() as HANDLE) == 0
                {
                    return Err(io::Error::last_os_error());
                }
                Ok(job)
            }
        }

        pub fn kill(&self) {
            unsafe { TerminateJobObject(self.0, 1) };
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }
}

// 其他系统只用来开发界面
#[cfg(not(windows))]
mod imp {
    use super::Child;
    pub struct Job(u32);
    impl Job {
        pub fn adopt(child: &Child) -> std::io::Result<Job> {
            Ok(Job(child.id()))
        }
        pub fn kill(&self) {
            let _ = std::process::Command::new("kill").args(["-9", &self.0.to_string()]).status();
        }
    }
}

pub use imp::Job;
