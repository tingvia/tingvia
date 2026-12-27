# Tingvia Server for Windows

**English** · [简体中文](README.zh-CN.md)

A small Tauri 2 app that runs `tingvia-server.exe` in the background, so people don't have to deal with a command window. What it does for users is described in the [server README](../../server/README.md#windows); this page is for building and changing it.

```
deploy/windows/
  build-installer.sh   builds everything → server/dist/tingvia-server-<version>-windows-x64-setup.exe
  brand-exe.ts         puts our name and icon on the bundled server exe
  ui/                  the window's page (React). Theme, components, art and fonts are imported from server/admin
  src-tauri/
    src/main.rs        window, tray, the commands the page may call
    src/server.rs      starts, stops and watches the server; holds all state
    src/power.rs       keeps the computer awake while busy
    src/job.rs         Windows job object: no server process outlives the app
    src/network.rs     firewall rule (asks for administrator rights once)
    src/settings.rs    settings.json, finding earlier data, folder and password rules
    installer/         installer: hooks.nsh waits for the server to exit before replacing it, and keeps autostart and the desktop shortcut across upgrades; the two language files replace Tauri's own texts
```

## How it works

- **The window is thrown away when closed**, together with its WebView2 processes; only the tray process and the server stay. State, logs and the child process live in Rust, and a new window asks for the whole state. With "Start with Windows" no window is created at all.
- **Talking to the server**: with `TINGVIA_MANAGED=1` the server takes commands on stdin and reports events on stdout, one JSON object per line (`server/src/lib/managed.ts`). Passwords only travel through this pipe, so they never reach a file, the command line or the log. When stdin closes, the server shuts down by itself. If it takes more than 8 seconds to stop, the app ends the whole job.
- **Upgrading**: a different version installs over the old one by default. If "Uninstall the existing version first" is chosen, the old uninstaller removes autostart and the desktop shortcut, and the installer puts them back.
- **Sleep**: while someone is listening, or a job that makes or aligns an audiobook is running, the computer won't go to sleep by itself (`src/power.rs`; the server reports this with the `busy` event). A phone may buffer a whole chapter within minutes, so once the audio or video has been sent, the computer is kept awake for as long as that file plays: at least 10 minutes, at most an hour, and an hour if the length isn't known. A download from the web page counts as 10 minutes. Offline downloads in the app use the same address as playback and can't be told apart, so they go by length too. Turning off the screen, sleeping by hand and closing the lid work as usual, and nothing is held on battery. When nobody is listening, the computer sleeps as set in Windows, and phones can't connect then. To listen at any time, set sleep to "Never" while plugged in, under Settings → System → Power in Windows.
- **Files**: the app is installed in `%LOCALAPPDATA%\Tingvia Server`; data, `settings.json` and logs are in `%LOCALAPPDATA%\Tingvia Server Data`. `settings.json` has a copy, `settings.json.bak`, used if a power cut damages it. The uninstaller's "Also clear the window's cache" clears `%LOCALAPPDATA%\app.tingvia.server` (the window's cache), which is why nothing important goes there.
- **What the page may do**: call the commands registered in `main.rs`, listen for the state event, drag the window. It can't pass paths or URLs: folders come from the system's folder picker, links are put together in Rust.
- **WebView2**: the installer embeds Microsoft's bootstrapper (about 2 MB), which downloads the runtime only when it's missing.

## Building

The installer is cross-compiled on macOS or Linux. You need Bun, Rust, [cargo-xwin](https://github.com/rust-cross/cargo-xwin), NSIS and LLVM / LLD:

```bash
rustup target add x86_64-pc-windows-msvc
cargo install --locked cargo-xwin
brew install nsis llvm lld          # Debian / Ubuntu: apt install nsis clang lld llvm
(cd server && bun install)
deploy/windows/build-installer.sh
```

An existing `server/dist/tingvia-server-<version>-windows-x64.exe` is reused; delete it to compile the server again. The version comes from `server/package.json`.

## Developing

```bash
bun deploy/windows/ui/build.ts --preview     # ui/dist-preview: every screen with fake data; serve the folder and open /?view=setup&lang=en
cd deploy/windows/src-tauri && cargo test
```

The app also runs on macOS for a quick look: build a server for your Mac, then `TINGVIA_SERVER_EXE=<path to the server binary> cargo run` in `src-tauri`.

CI in the public repository type-checks the page and runs `cargo test --locked` on Windows. The Tauri CLI version is pinned in `build-installer.sh`; when changing it, compare the template variables and text entries used in `installer/`.

Environment variables for testing: `TINGVIA_LANG=zh-CN|en`, `TINGVIA_THEME=light|dark`, `TINGVIA_FIREWALL=0` (don't ask about the firewall), `TINGVIA_WEBVIEW_DEBUG_PORT=9222` (WebView2 remote debugging, local only).
