#!/usr/bin/env bash
# 打包威联通 QPKG。需要 QNAP 官方的 QDK（https://github.com/qnap-dev/QDK，在 Linux 或 QNAP 上安装，提供 qbuild）。
# 用法：deploy/qnap/build-qpkg.sh       需要先 scripts/build-server.sh linux-x64 linux-arm64
# 输出：deploy/qnap/build/Tingvia_<版本>_x86_64.qpkg、..._arm_64.qpkg
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
VERSION="$(python3 -c 'import json; print(json.load(open("'"$ROOT"'/server/package.json"))["version"])')"
command -v qbuild >/dev/null || { echo "没有找到 qbuild：请先安装 QDK（https://github.com/qnap-dev/QDK）" >&2; exit 1; }
mkdir -p "$HERE/x86_64" "$HERE/arm_64"
cp "$ROOT/server/dist/tingvia-server-$VERSION-linux-x64" "$HERE/x86_64/tingvia-server"
cp "$ROOT/server/dist/tingvia-server-$VERSION-linux-arm64" "$HERE/arm_64/tingvia-server"
chmod 755 "$HERE"/*/tingvia-server
(cd "$HERE" && qbuild)
ls "$HERE/build"
