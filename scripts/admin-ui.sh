#!/usr/bin/env bash
# 管理后台浏览器测试：启动临时服务端，用无头 Chromium 点一遍全部功能并截图。
# 用法：scripts/admin-ui.sh [截图目录]       依赖：bun、node、ffmpeg、Playwright 的 chromium（npx playwright install chromium-headless-shell）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-18766}"
BASE="http://127.0.0.1:$PORT"
DATA="$(mktemp -d)"
LIBRARY="$(mktemp -d)"   # 媒体库（只读扫描），在页面上通过目录选择器添加
SHOTS="${1:-$DATA/shots}"
PASSWORD="admin-ui-password"
DEPS="$ROOT/scripts/.admin-ui"

cleanup() { [[ -n "${SERVER_PID:-}" ]] && { kill "$SERVER_PID"; wait "$SERVER_PID"; } 2>/dev/null || true; rm -rf "$DATA" "$LIBRARY"; }
trap cleanup EXIT

[[ -d "$DEPS/node_modules/playwright-core" ]] || npm install --prefix "$DEPS" --silent playwright-core@1 >/dev/null

(cd "$ROOT/server" && bun admin/build.ts >/dev/null && TINGVIA_DATA_DIR="$DATA" PORT="$PORT" TINGVIA_ADMIN_PASSWORD="$PASSWORD" exec bun src/index.ts >"$DATA/server.log" 2>&1) &
SERVER_PID=$!
for _ in $(seq 50); do curl -sf "$BASE/api/v1/server/info" >/dev/null && break; sleep 0.1; done

mkdir -p "$DATA/files" "$SHOTS" "$LIBRARY/有声书"
ffmpeg -loglevel error -f lavfi -i "sine=duration=3" -c:a aac "$DATA/files/a1.m4a"
ffmpeg -loglevel error -f lavfi -i "sine=duration=2" -c:a aac "$DATA/files/b1.m4a"
cp "$DATA/files/b1.m4a" "$DATA/files/b2.m4a"
ffmpeg -loglevel error -f lavfi -i color=c=orange:size=300x300 -frames:v 1 "$DATA/files/cover.png"
mkdir -p "$LIBRARY/有声书/第一卷 雨夜"
cp "$DATA/files/a1.m4a" "$LIBRARY/有声书/第一卷 雨夜/第一章.m4a"
cp "$DATA/files/b1.m4a" "$LIBRARY/有声书/第一卷 雨夜/第二章.m4a"
ffmpeg -loglevel error -f lavfi -i color=c=teal:size=300x300 -frames:v 1 "$LIBRARY/有声书/第一卷 雨夜/cover.jpg"

# 符号链接不跟：扫描统计里要看得到跳过了
ln -s "$DATA/files" "$LIBRARY/有声书/链接"

NODE_PATH="$DEPS/node_modules" node "$ROOT/scripts/admin-ui.js" "$BASE" "$PASSWORD" "$DATA/files" "$SHOTS" "$LIBRARY/有声书"
