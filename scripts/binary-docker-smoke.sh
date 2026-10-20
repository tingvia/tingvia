#!/usr/bin/env bash
# 在 Linux 容器里运行 linux-arm64 单文件二进制（模拟 NAS）：媒体目录 :ro 只读挂载，检查扫描、监听自动扫描、媒体目录没被写入。
# 用法：scripts/binary-docker-smoke.sh [二进制路径]     需要 Docker（arm64 主机）；默认先编译 linux-arm64
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-18792}"
BASE="http://127.0.0.1:$PORT"
BIN="${1:-}"
if [[ -z "$BIN" ]]; then BIN="$ROOT/server/$("$ROOT/scripts/build-server.sh" linux-arm64 | awk '{print $1}')"; fi
BIN="$(cd "$(dirname "$BIN")" && pwd)/$(basename "$BIN")"
WORK="$(mktemp -d)"
NAME="tingvia-smoke-$$"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
fail() { echo "✘ $1"; docker logs "$NAME" 2>&1 | tail -20; exit 1; }

"$ROOT/scripts/local-samples.sh" "$WORK/media" >/dev/null
mkdir -p "$WORK/data"
# 只比较文件（测试自己在宿主机上加删文件夹会改目录的 mtime）：容器不能新建、修改任何文件
snapshot() { (cd "$WORK/media" && find . -type f -exec stat -f '%N %z %m' {} + | sort); }
BEFORE="$(snapshot)"

# debian 10（glibc 2.28），非 root 用户运行，和 NAS 套件的权限接近
docker run -d --name "$NAME" -p "$PORT:8080" --user "$(id -u):$(id -g)" \
  -v "$BIN:/app/tingvia-server:ro" -v "$WORK/media:/media:ro" -v "$WORK/data:/data" \
  -e TINGVIA_DATA_DIR=/data -e TINGVIA_LIBRARIES=/media -e TINGVIA_ADMIN_PASSWORD=smoke-password -e TINGVIA_WATCH_DEBOUNCE_MS=500 \
  debian:10 /app/tingvia-server >/dev/null
for _ in $(seq 100); do curl -sf "$BASE/api/v1/server/info" >/dev/null && break; sleep 0.2; done
curl -sf "$BASE/admin/" | grep -q '<script src="app.js">' || fail "管理后台页面"

J=(-s -b "$WORK/cookie" -c "$WORK/cookie" -H "x-tingvia-admin: 1" -H "content-type: application/json")
curl "${J[@]}" -d '{"password":"smoke-password"}' "$BASE/admin/api/login" >/dev/null
lib() { curl "${J[@]}" "$BASE/admin/api/libraries" | python3 -c "import json,sys; i=json.load(sys.stdin)['items'][0]; print($1)"; }
for _ in $(seq 100); do [[ "$(lib 'i["status"] == "idle" and i["lastScanAt"] is not None')" == True ]] && break; sleep 0.2; done
[[ "$(lib 'i["works"]')" == 5 ]] || fail "启动扫描：$(lib 'i')"
[[ "$(lib 'i["watch"] and i["watch"]["ok"]')" == True ]] || echo "  （监听不可用：$(lib 'i["watch"]')）"

# 在宿主机上加一部作品：容器里能不能收到监听事件取决于 Docker 的文件共享实现，收不到就手动扫描
mkdir -p "$WORK/media/新加的书" && cp "$WORK/media/本地示例书/第一章 启程.m4a" "$WORK/media/新加的书/01.m4a"
for _ in $(seq 25); do [[ "$(lib 'i["works"]')" == 6 ]] && break; sleep 0.2; done
if [[ "$(lib 'i["works"]')" == 6 ]]; then WATCH="监听自动扫描"; else
  WATCH="监听没收到宿主机的变化（Docker Desktop 文件共享的限制），手动扫描"
  curl "${J[@]}" -X POST -d '{}' "$BASE/admin/api/libraries/$(lib 'i["id"]')/scan?wait=1" >/dev/null
  [[ "$(lib 'i["works"]')" == 6 ]] || fail "手动扫描"
fi
rm -rf "$WORK/media/新加的书"
[[ "$(snapshot)" == "$BEFORE" ]] || fail "媒体目录被改动了"
echo "✔ $(basename "$BIN") 在 debian:10 容器里（非 root、媒体目录 :ro）：后台、启动扫描 5 部作品、${WATCH}、媒体目录未被写入"
