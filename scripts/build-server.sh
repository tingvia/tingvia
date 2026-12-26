#!/usr/bin/env bash
# 把服务端编译成单文件二进制（bun build --compile），自带 SQLite、管理后台、数据库迁移、元数据读取。
# 先打包管理后台（server/admin → server/admin/dist），再把产物嵌进二进制。
# 用法：scripts/build-server.sh [目标…]      默认三个目标；输出到 server/dist/
#   linux-x64    = bun-linux-x64-baseline（不要求 AVX2：群晖 J4125、威联通赛扬 / 凌动都能跑）
#   linux-arm64  = bun-linux-arm64（群晖 RTD1619B、威联通 ARM、树莓派）
#   darwin-arm64 = bun-darwin-arm64（本机测试、Mac mini）
#   windows-x64  = bun-windows-x64-baseline（Windows 10 / 11 的 64 位电脑，双击 exe 启动并打开管理后台；不默认构建）
# 不支持 32 位 ARM / x86（Bun 没有这些目标）。ffprobe 不打包，有就用（TINGVIA_FFPROBE 或 PATH）。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/server"
VERSION="$(python3 -c 'import json; print(json.load(open("package.json"))["version"])')"
TARGETS=("$@")
[[ ${#TARGETS[@]} -gt 0 ]] || TARGETS=(linux-x64 linux-arm64 darwin-arm64)
mkdir -p dist
# 打包后台要用开发依赖（React、Tailwind），这里装全
[[ -d node_modules/music-metadata && -d node_modules/react && -d node_modules/@modelcontextprotocol/server ]] || bun install --frozen-lockfile >/dev/null
bun admin/build.ts >/dev/null

for t in "${TARGETS[@]}"; do
  case "$t" in
    linux-x64) bun_target=bun-linux-x64-baseline ;;
    linux-arm64) bun_target=bun-linux-arm64 ;;
    darwin-arm64) bun_target=bun-darwin-arm64 ;;
    windows-x64) bun_target=bun-windows-x64-baseline ;;
    *) echo "未知目标 $t（linux-x64 / linux-arm64 / darwin-arm64 / windows-x64）" >&2; exit 1 ;;
  esac
  out="dist/tingvia-server-$VERSION-$t"
  # Windows 的图标、版本信息（--windows-icon 等）只能在 Windows 上编译时加，交叉编译出来的 exe 用默认图标
  [[ $t == windows-* ]] && out="$out.exe"
  bun build --compile --minify --target="$bun_target" src/index.ts --outfile "$out" >/dev/null
  echo "$out ($(du -h "$out" | cut -f1))"
done
