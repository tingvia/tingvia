# Windows 版 Tingvia Server

[English](README.md) · **简体中文**

一个很小的 Tauri 2 程序，在后台运行 `tingvia-server.exe`，不用再对着命令行窗口。给用户的说明在[服务端说明](../../server/README.zh-CN.md#windows)里，这里写怎么构建、怎么改。

```
deploy/windows/
  build-installer.sh   一条命令打好 → server/dist/tingvia-server-<版本>-windows-x64-setup.exe
  brand-exe.ts         给随包的服务端 exe 换上我们的名字和图标
  ui/                  窗口里的页面（React）。主题、组件、插画、字体直接 import server/admin 的
  src-tauri/
    src/main.rs        窗口、托盘、页面能调用的命令
    src/server.rs      启动、停止、看着服务端；全部状态都在这里
    src/power.rs       忙的时候不让电脑自动睡眠
    src/job.rs         Windows 作业对象：小程序没了，服务端不会变成孤儿
    src/network.rs     防火墙规则（要一次管理员权限）
    src/settings.rs    settings.json、找以前的数据、文件夹和密码的规则
    installer/         安装包：hooks.nsh 等服务端退出再替换文件、升级后留住开机自启和桌面快捷方式；两个语言文件盖掉 Tauri 自带的文字
```

## 怎么工作

- **关窗口就把窗口整个销毁**，连同 WebView2 的进程，只剩托盘进程和服务端。状态、日志、子进程都在 Rust 里，新窗口打开时整份取走。开机自动启动时根本不建窗口。
- **和服务端说话**：设了 `TINGVIA_MANAGED=1`，服务端从标准输入收命令、往标准输出报状态，一行一个 JSON（`server/src/lib/managed.ts`）。密码只走这条管道，不进文件、命令行和日志。标准输入一断，服务端自己收尾退出；8 秒还没停，小程序结束整组进程。
- **升级**：版本不同时默认直接覆盖。选「先卸载」的话，旧卸载程序会删掉开机自启和桌面快捷方式，装完再放回去。
- **睡眠**：有人在听、有转有声书或对齐的任务在跑时，不让电脑自动睡眠（`src/power.rs`；服务端用 `busy` 事件告诉小程序，手机可能几分钟就缓冲完一整章，所以音视频传完后按它的时长再保持 10 分钟到 1 小时，时长不知道的按 1 小时，网页上的「下载」只保持 10 分钟；App 离线下载和播放是同一个地址，分不出来，也按时长）。关屏幕、手动睡眠、合上盖子照常，用电池时不管。没人听时仍按系统设置睡眠，那时手机连不上。要随时能听，在 Windows「设置 → 系统 → 电源」里把接通电源时的睡眠改成「从不」。
- **文件位置**：程序装在 `%LOCALAPPDATA%\Tingvia Server`；数据、`settings.json`、日志在 `%LOCALAPPDATA%\Tingvia Server Data`。`settings.json` 有一份备份 `settings.json.bak`，断电写坏了就用它。卸载时的「同时清除窗口缓存」清的是 `%LOCALAPPDATA%\app.tingvia.server`（窗口缓存），所以重要的东西都不放那里。
- **页面能做什么**：调用 `main.rs` 里登记的命令、收状态事件、拖动窗口。它传不进路径和网址：文件夹由系统选择框选，网址在 Rust 里拼。
- **WebView2**：安装包内嵌微软的引导程序（约 2 MB），电脑上没有运行时才联网下载。

## 构建

在 macOS 或 Linux 上交叉编译，要装 Bun、Rust、[cargo-xwin](https://github.com/rust-cross/cargo-xwin)、NSIS、LLVM / LLD：

```bash
rustup target add x86_64-pc-windows-msvc
cargo install --locked cargo-xwin
brew install nsis llvm lld          # Debian / Ubuntu：apt install nsis clang lld llvm
(cd server && bun install)
deploy/windows/build-installer.sh
```

已经有 `server/dist/tingvia-server-<版本>-windows-x64.exe` 就直接用，要重新编译先删掉它。版本号取自 `server/package.json`。

## 开发

```bash
bun deploy/windows/ui/build.ts --preview     # ui/dist-preview：假数据的全部画面，起个静态服务器打开 /?view=setup&lang=zh-CN
cd deploy/windows/src-tauri && cargo test
```

在 macOS 上也能跑起来大致看看：先编译一份本机的服务端，再到 `src-tauri` 里 `TINGVIA_SERVER_EXE=<服务端二进制> cargo run`。

公开仓库的 CI 在 Windows 上跑这里的类型检查和 `cargo test --locked`。Tauri CLI 的版本固定在 `build-installer.sh` 里；要换时对一下 `installer/` 里用到的模板变量和文字条目。

测试用的环境变量：`TINGVIA_LANG=zh-CN|en`、`TINGVIA_THEME=light|dark`、`TINGVIA_FIREWALL=0`（不问防火墙）、`TINGVIA_WEBVIEW_DEBUG_PORT=9222`（WebView2 远程调试，只听本机）。
