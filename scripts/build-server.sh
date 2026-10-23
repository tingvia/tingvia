#!/usr/bin/env bash
# 把服务端编译成单文件二进制（bun build --compile），自带 SQLite、管理后台、数据库迁移、元数据读取。
# 先打包管理后台（server/admin → server/admin/dist），再把产物嵌进二进制。
# 用法：scripts/build-server.sh [目标…]      默认三个目标；输出到 server/dist/
#   linux-x64    = bun-linux-x64-baseline（不要求 AVX2：群晖 J4125、威联通赛扬 / 凌动都能跑）
#   linux-arm64  = bun-linux-arm64（群晖 RTD1619B、威联通 ARM、树莓派）
#   darwin-arm64 = bun-darwin-arm64（本机测试、Mac mini）
# 不支持 32 位 ARM / x86（Bun 没有这些目标）。ffprobe 不打包，有就用（TINGVIA_FFPROBE 或 PATH）。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/server"
VERSION="$(python3 -c 'import json; print(json.load(open("package.json"))["version"])')"
TARGETS=("$@")
[[ ${#TARGETS[@]} -gt 0 ]] || TARGETS=(linux-x64 linux-arm64 darwin-arm64)
mkdir -p dist
# 打包后台要用开发依赖（React、Tailwind），这里装全
[[ -d node_modules/music-metadata && -d node_modules/react ]] || bun install --frozen-lockfile >/dev/null
bun admin/build.ts >/dev/null

for t in "${TARGETS[@]}"; do
  case "$t" in
    linux-x64) bun_target=bun-linux-x64-baseline ;;
    linux-arm64) bun_target=bun-linux-arm64 ;;
    darwin-arm64) bun_target=bun-darwin-arm64 ;;
    *) echo "未知目标 $t（linux-x64 / linux-arm64 / darwin-arm64）" >&2; exit 1 ;;
  esac
  out="dist/tingvia-server-$VERSION-$t"
  bun build --compile --minify --target="$bun_target" src/index.ts --outfile "$out" >/dev/null
  echo "$out ($(du -h "$out" | cut -f1))"
done
