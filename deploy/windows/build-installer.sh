#!/usr/bin/env bash
# 打 Windows 安装包：编译服务端 exe → 打包界面 → Tauri 编译小程序 → NSIS 安装包。
# 输出 server/dist/tingvia-server-<版本>-windows-x64-setup.exe，版本号跟 server/package.json。
# 在 macOS / Linux 上交叉编译，要装：bun、Rust（rustup target add x86_64-pc-windows-msvc）、cargo-xwin、NSIS（makensis）、LLVM 和 LLD，Linux 上还要 pkg-config、libayatana-appindicator3-dev；
# Tauri CLI 固定版本（安装包的界面模板跟着它走，installer/ 里的钩子和文字是照着它写的）：cargo 装的正好是这一版就用，否则用 bunx 下载。
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
TARGET=x86_64-pc-windows-msvc
TAURI_CLI=2.13.0
VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$ROOT/server/package.json")"
# Homebrew 的 LLVM 不在 PATH 里
for d in /opt/homebrew/opt/llvm/bin /usr/local/opt/llvm/bin; do [[ -d $d ]] && PATH="$PATH:$d"; done

# 已经有这一版的 exe 就用它（发布流程里前一步编译过）；要重新编译先删掉
[[ -d "$ROOT/server/node_modules/resedit" ]] || (cd "$ROOT/server" && bun install --frozen-lockfile)
EXE="$ROOT/server/dist/tingvia-server-$VERSION-windows-x64.exe"
[[ -f "$EXE" ]] || "$ROOT/scripts/build-server.sh" windows-x64
mkdir -p "$HERE/src-tauri/bin"
BUNDLED="$HERE/src-tauri/bin/tingvia-server-$TARGET.exe"
cp "$EXE" "$BUNDLED"
bun "$HERE/brand-exe.ts" "$BUNDLED" "$HERE/src-tauri/icons/icon.ico" "$VERSION"
bun "$HERE/ui/build.ts"

cd "$HERE/src-tauri"
if [[ "$(cargo tauri --version 2>/dev/null)" == "tauri-cli $TAURI_CLI" ]]; then TAURI=(cargo tauri); else TAURI=(bunx "@tauri-apps/cli@$TAURI_CLI"); fi
rm -rf "target/$TARGET/release/bundle/nsis"
"${TAURI[@]}" build --runner cargo-xwin --target "$TARGET" --bundles nsis -- --locked
OUT="$ROOT/server/dist/tingvia-server-$VERSION-windows-x64-setup.exe"
mkdir -p "$ROOT/server/dist"
cp "target/$TARGET/release/bundle/nsis/"*-setup.exe "$OUT"
echo "$OUT ($(du -h "$OUT" | cut -f1))"
