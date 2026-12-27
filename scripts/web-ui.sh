#!/usr/bin/env bash
# 网页收听浏览器测试：启动临时服务端、用后台接口放好示例作品，再用无头 Chromium 把加入、浏览、播放、阅读、退出点一遍并截图。
# 用法：scripts/web-ui.sh [截图目录]       依赖：bun、node、ffmpeg、Playwright 的 chromium（npx playwright install chromium-headless-shell）
# 无头 Chromium 不带 AAC / H.264 解码，所以播放用 Opus 音频；不支持格式的提示用 CAF（浏览器都放不了）。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-18767}"
BASE="http://127.0.0.1:$PORT"
DATA="$(mktemp -d)"
SHOTS="${1:-$DATA/shots}"
PASSWORD="web-ui-password"
DEPS="$ROOT/scripts/.admin-ui"

cleanup() { [[ -n "${SERVER_PID:-}" ]] && { kill "$SERVER_PID"; wait "$SERVER_PID"; } 2>/dev/null || true; rm -rf "$DATA"; }
trap cleanup EXIT

[[ -d "$DEPS/node_modules/playwright-core" ]] || npm install --prefix "$DEPS" --silent playwright-core@1 >/dev/null

(cd "$ROOT/server" && bun admin/build.ts --reuse >/dev/null && TINGVIA_DATA_DIR="$DATA" PORT="$PORT" TINGVIA_ADMIN_PASSWORD="$PASSWORD" exec bun src/index.ts >"$DATA/server.log" 2>&1) &
SERVER_PID=$!
for _ in $(seq 50); do curl -sf "$BASE/api/v1/server/info" >/dev/null && break; sleep 0.1; done

mkdir -p "$DATA/files" "$SHOTS"
F="$DATA/files"
ffmpeg -loglevel error -f lavfi -i "sine=frequency=330:duration=40" -c:a libopus "$F/ch1.ogg"
ffmpeg -loglevel error -f lavfi -i "sine=frequency=440:duration=40" -c:a libopus "$F/ch2.ogg"
ffmpeg -loglevel error -f lavfi -i "sine=frequency=550:duration=5" -c:a pcm_s16be -f caf "$F/lesson.caf"
# 视频：MP4 封装的 VP9 + Opus（无头 Chromium 不带 H.264，但能解 VP9；服务端认 .mp4），5 分钟长，拖进度的各档灵敏度才拉得开
ffmpeg -loglevel error -f lavfi -i "testsrc2=size=320x180:rate=5:duration=300" -f lavfi -i "sine=frequency=660:duration=300" \
  -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -b:v 80k -g 10 -c:a libopus -b:a 24k -shortest "$F/clip.mp4"
# 三段 6 秒的：看自动接下一集（锁定、全屏）用
for i in 1 2; do
  ffmpeg -loglevel error -f lavfi -i "testsrc2=size=320x180:rate=5:duration=6" -f lavfi -i "sine=frequency=$((i * 200)):duration=6" \
    -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -b:v 80k -c:a libopus -b:a 24k -shortest "$F/short$i.mp4"
done
ffmpeg -loglevel error -f lavfi -i "sine=frequency=500:duration=6" -c:a libopus "$F/short3.ogg"
ffmpeg -loglevel error -f lavfi -i color=c=teal:size=300x200 -frames:v 1 "$F/map.png"
cat >"$F/notes.md" <<'MD'
# 第一课讲义

这是**讲义**正文，带一个[链接](https://example.com)。

<script>window.__pwned = true</script>

- 要点一
- 要点二
MD
printf '%%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%%%EOF\n' >"$F/handout.pdf"

J=(-s -b "$DATA/cookie" -c "$DATA/cookie" -H "x-tingvia-admin: 1" -H "content-type: application/json")
curl "${J[@]}" -d "{\"password\":\"$PASSWORD\"}" "$BASE/admin/api/login" >/dev/null
json() { python3 -c "import json,sys; print(eval('d' + sys.argv[1], {'d': json.load(sys.stdin)}))" "$1"; }
upload() { curl -sf -b "$DATA/cookie" -H "x-tingvia-admin: 1" -T "$2" "$BASE/admin/api/episodes/$1/assets?fileName=$(basename "$2")" >/dev/null; }
work() { curl "${J[@]}" -d "$1" "$BASE/admin/api/works" | json '["id"]'; }
episode() { curl "${J[@]}" -d "{\"title\":\"$2\"}" "$BASE/admin/api/works/$1/episodes" | json '["episodes"][-1]["id"]'; }

W=$(work '{"title":"雨夜的灯塔","author":"林岚","narrator":"周默","kind":"audiobook","description":"两章 Opus 音频。"}')
E=$(episode "$W" "第一章 雨夜"); upload "$E" "$F/ch1.ogg"
E=$(episode "$W" "第二章 守夜人"); upload "$E" "$F/ch2.ogg"
W=$(work '{"title":"示例课程","author":"Tingvia 学院","kind":"course"}')
E=$(episode "$W" "第一课"); upload "$E" "$F/lesson.caf"; upload "$E" "$F/notes.md"; upload "$E" "$F/handout.pdf"; upload "$E" "$F/map.png"
W=$(work '{"title":"示例剧集","author":"Tingvia","kind":"series"}')
E=$(episode "$W" "第一集"); upload "$E" "$F/clip.mp4"
W=$(work '{"title":"Field Notes","author":"Tingvia","kind":"ebook"}')
E=$(episode "$W" "Chapter one"); upload "$E" "$F/notes.md"
W=$(work '{"title":"接着放","author":"Tingvia","kind":"series"}')
E=$(episode "$W" "短片一"); upload "$E" "$F/short1.mp4"
E=$(episode "$W" "短片二"); upload "$E" "$F/short2.mp4"
E=$(episode "$W" "尾声"); upload "$E" "$F/short3.ogg"
CODE=$(curl "${J[@]}" -d '{"maxUses":null,"label":"web-ui"}' "$BASE/admin/api/invites" | json '["code"]')

NODE_PATH="$DEPS/node_modules" node "$ROOT/scripts/web-ui.js" "$BASE" "$CODE" "$SHOTS"
echo "截图：$SHOTS"
