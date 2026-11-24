#!/usr/bin/env bash
# 单文件二进制冒烟测试：在本机运行 darwin-arm64 产物（只带一个空数据目录和一个媒体库），检查后台页面、协议、媒体库扫描、Range。
# 用法：scripts/binary-smoke.sh [二进制路径]     默认先编译 darwin-arm64
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-18791}"
BASE="http://127.0.0.1:$PORT"
BIN="${1:-}"
if [[ -z "$BIN" ]]; then BIN="$ROOT/server/$("$ROOT/scripts/build-server.sh" darwin-arm64 | awk '{print $1}')"; fi
BIN="$(cd "$(dirname "$BIN")" && pwd)/$(basename "$BIN")"
WORK="$(mktemp -d)"
cleanup() { [[ -n "${PID:-}" ]] && { kill "$PID"; wait "$PID"; } 2>/dev/null || true; rm -rf "$WORK"; }
trap cleanup EXIT

"$ROOT/scripts/local-samples.sh" "$WORK/media" >/dev/null
# 在空目录里运行：确认不依赖仓库里的任何文件
(cd "$WORK" && TINGVIA_DATA_DIR="$WORK/data" PORT="$PORT" TINGVIA_ADMIN_PASSWORD=smoke-password TINGVIA_LIBRARIES="$WORK/media" exec "$BIN" >"$WORK/server.log" 2>&1) &
PID=$!
for _ in $(seq 50); do curl -sf "$BASE/api/v1/server/info" >/dev/null && break; sleep 0.1; done

fail() { echo "✘ $1"; cat "$WORK/server.log"; exit 1; }
curl -sf "$BASE/admin/" | grep -q 'src="/admin/index.js"' || fail "管理后台页面"
curl -sf "$BASE/admin/index.js" | grep "首页运营" >/dev/null || fail "管理后台脚本"
# 样式里引用的素材（字体、图片）也从二进制里出来，类型对
for f in $(curl -sf "$BASE/admin/index.css" | grep -o '/admin/[A-Za-z0-9._-]*' | sort -u); do
  type=$(curl -sf -o /dev/null -w '%{content_type}' "$BASE$f") || fail "管理后台素材 $f"
  [[ "$type" == font/* || "$type" == image/* ]] || fail "管理后台素材 $f 的类型 $type"
done
curl -sf "$BASE/api/v1/server/info" | grep -q '"protocolVersion"' || fail "server/info"
J=(-s -b "$WORK/cookie" -c "$WORK/cookie" -H "x-tingvia-admin: 1" -H "content-type: application/json")
curl "${J[@]}" -d '{"password":"smoke-password"}' "$BASE/admin/api/login" >/dev/null
LIB=$(curl "${J[@]}" "$BASE/admin/api/libraries" | python3 -c 'import json,sys; print(json.load(sys.stdin)["items"][0]["id"])')
RESULT=$(curl "${J[@]}" -X POST -d '{}' "$BASE/admin/api/libraries/$LIB/scan?wait=1")
echo "$RESULT" | python3 -c 'import json,sys; r=json.load(sys.stdin)["result"]; assert r["status"]=="idle" and r["works"]==5, r' || fail "媒体库扫描：$RESULT"
curl "${J[@]}" -X PATCH -d '{"accessMode":"public"}' "$BASE/admin/api/settings" >/dev/null
WORK_ID=$(curl -s "$BASE/api/v1/works" | python3 -c 'import json,sys; print([w["id"] for w in json.load(sys.stdin)["items"] if w["title"]=="本地 m4b 有声书"][0])')
STREAM=$(curl -s "$BASE/api/v1/works/$WORK_ID" | python3 -c 'import json,sys; d=json.load(sys.stdin); a=d["episodes"][0]["assets"][0]; assert [c["title"] for c in a["chapters"]]==["序章 · 雨夜","第一章 · 晨光"], a; print(a["streamUrl"])')
[[ "$(curl -s -o /dev/null -w '%{http_code}' -H 'Range: bytes=0-99' "$BASE$STREAM")" == 206 ]] || fail "Range"
ls "$WORK/data/cache/covers" | grep -q . || fail "内嵌封面缓存"
echo "✔ $(basename "$BIN")：后台页面、协议、媒体库扫描（5 部作品、m4b 章节、内嵌封面）、Range 都正常"
