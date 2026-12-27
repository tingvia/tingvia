#!/usr/bin/env bash
# 管理后台浏览器测试：启动临时服务端，用无头 Chromium 点一遍全部功能并截图。
# 用法：scripts/admin-ui.sh [截图目录]       依赖：bun、node、python3、ffmpeg、Playwright 的 chromium（npx playwright install chromium-headless-shell）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-18766}"
BASE="http://127.0.0.1:$PORT"
DATA="$(mktemp -d)"
LIBRARY="$(mktemp -d)"   # 媒体库（只读扫描），在页面上通过目录选择器添加
FOLLOW="$(mktemp -d)"    # 「文字跟着录音走」用的媒体库，和假听写的开关
SHOTS="${1:-$DATA/shots}"
PASSWORD="admin-ui-password"
DEPS="$ROOT/scripts/.admin-ui"

TTS_PORT=$((PORT + 1))     # 假的 OpenAI 兼容合成服务（转有声书用）
cleanup() {
  [[ -n "${SERVER_PID:-}" ]] && { kill "$SERVER_PID"; wait "$SERVER_PID"; } 2>/dev/null || true
  [[ -n "${TTS_PID:-}" ]] && { kill "$TTS_PID"; wait "$TTS_PID"; } 2>/dev/null || true
  rm -rf "$DATA" "$LIBRARY" "$FOLLOW"
}
trap cleanup EXIT

[[ -d "$DEPS/node_modules/playwright-core" ]] || npm install --prefix "$DEPS" --silent playwright-core@1 >/dev/null

. "$ROOT/scripts/fake-asr-setup.sh"
fake_asr_models "$ROOT/server" "$DATA"
(cd "$ROOT/server" && bun admin/build.ts --reuse >/dev/null && FAKE_ASR_DIR="$FOLLOW" TINGVIA_TTS_LAUNCHER="bun $ROOT/scripts/fake-asr.ts" TINGVIA_DATA_DIR="$DATA" PORT="$PORT" TINGVIA_ADMIN_PASSWORD="$PASSWORD" exec bun src/index.ts >"$DATA/server.log" 2>&1) &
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

python3 "$ROOT/scripts/sample-epub.py" "$DATA/files/book.epub" >/dev/null
python3 "$ROOT/scripts/sample-epub.py" "$DATA/files/french.epub" "Le Phare" fr >/dev/null
# 两小时的静音录音：进度按录音的时长显示，念的内容由 fake-asr.ts 按文件名编
mkdir -p "$FOLLOW/lib/灯塔" "$FOLLOW/lib/潮汐" "$FOLLOW/lib/讲稿"
ffmpeg -loglevel error -f lavfi -i "anullsrc=r=8000:cl=mono" -t 7200 -c:a aac -b:a 8k "$FOLLOW/long.m4a"
for f in 灯塔/第1集 灯塔/第2集 灯塔/第3集 灯塔/别的书 灯塔/坏掉的 潮汐/第1集 潮汐/第2集 讲稿/第1集; do cp "$FOLLOW/long.m4a" "$FOLLOW/lib/$f.m4a"; done
cp "$DATA/files/book.epub" "$FOLLOW/lib/灯塔/灯塔.epub"
cp "$DATA/files/book.epub" "$FOLLOW/lib/潮汐/潮汐.epub"
printf '%%PDF-1.4\n%%%%EOF' > "$FOLLOW/lib/讲稿/讲稿.pdf"
printf '%%PDF-1.4\n%%%%EOF' > "$DATA/files/handout.pdf"
printf '%%PDF-1.4\n%%notes\n%%%%EOF' > "$DATA/files/notes.pdf"

# 假的 OpenAI 兼容合成服务：Key 是 sk-admin-ui，两个声音，每次合成等 0.6 秒、返回按字数算长度的静音 WAV（24 kHz 单声道）
cat > "$DATA/fake-tts.ts" <<'TS'
const wav = (seconds: number) => {
  const n = Math.round(seconds * 24000), b = new Uint8Array(44 + n * 2), v = new DataView(b.buffer);
  [..."RIFF"].forEach((c, i) => (b[i] = c.charCodeAt(0)));
  v.setUint32(4, 36 + n * 2, true);
  [..."WAVEfmt "].forEach((c, i) => (b[8 + i] = c.charCodeAt(0)));
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 24000, true); v.setUint32(28, 48000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  [..."data"].forEach((c, i) => (b[36 + i] = c.charCodeAt(0)));
  v.setUint32(40, n * 2, true);
  return b;
};
Bun.serve({
  port: Number(process.env.TTS_PORT),
  async fetch(req) {
    if (req.headers.get("authorization") !== "Bearer sk-admin-ui") return Response.json({ error: { message: "Incorrect API key provided" } }, { status: 401 });
    const path = new URL(req.url).pathname;
    if (path === "/v1/audio/voices") return Response.json({ voices: [{ id: "alto", name: "Alto", language: "zh" }, { id: "bass", name: "Bass", language: "zh" }] });
    if (path !== "/v1/audio/speech") return new Response("not found", { status: 404 });
    const body = await req.json();
    await Bun.sleep(600);
    return new Response(wav(Math.max(0.3, body.input.length * 0.05)), { headers: { "content-type": "audio/wav" } });
  },
});
TS
TTS_PORT="$TTS_PORT" bun "$DATA/fake-tts.ts" &
TTS_PID=$!

TTS_URL="http://127.0.0.1:$TTS_PORT/v1" NODE_PATH="$DEPS/node_modules" node "$ROOT/scripts/admin-ui.js" "$BASE" "$PASSWORD" "$DATA/files" "$SHOTS" "$LIBRARY/有声书" "$FOLLOW"
