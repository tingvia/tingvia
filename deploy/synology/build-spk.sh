#!/usr/bin/env bash
# 打包群晖 DSM 7 套件（.spk）。SPK 就是一个 tar：INFO + package.tgz + scripts/ + conf/ + 安装向导 + 图标，不需要群晖的 toolkit。
# 用法：deploy/synology/build-spk.sh [x86_64|armv8 …]   默认两个都打；需要先 scripts/build-server.sh 出二进制
# 输出：server/dist/tingvia-<版本>-<套件修订号>-<arch>.spk
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
VERSION="$(python3 -c 'import json; print(json.load(open("'"$ROOT"'/server/package.json"))["version"])')"
PACKAGE_VERSION="$VERSION-0001"
ARCHES=("$@")

# 包里的文件一律归 root。macOS 的 bsdtar 和 Linux（CI）的 GNU tar 参数不一样
if tar --version 2>/dev/null | grep -q 'GNU tar'; then
  tar_root() { tar --no-xattrs --owner=root:0 --group=root:0 --mode=go-w "$@"; }
else
  tar_root() { COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata --uid 0 --gid 0 --uname root --gname root "$@"; }
fi
[[ ${#ARCHES[@]} -gt 0 ]] || ARCHES=(x86_64 armv8)

for arch in "${ARCHES[@]}"; do
  case "$arch" in
    x86_64) bin="$ROOT/server/dist/tingvia-server-$VERSION-linux-x64" ;;
    armv8) bin="$ROOT/server/dist/tingvia-server-$VERSION-linux-arm64" ;;
    *) echo "未知架构 $arch（x86_64 / armv8）" >&2; exit 1 ;;
  esac
  [[ -f "$bin" ]] || "$ROOT/scripts/build-server.sh" "$([[ $arch == x86_64 ]] && echo linux-x64 || echo linux-arm64)" >/dev/null

  work="$(mktemp -d)"
  mkdir -p "$work/pkg/bin" "$work/pkg/app" "$work/spk"
  cp "$bin" "$work/pkg/bin/tingvia-server"
  chmod 755 "$work/pkg/bin/tingvia-server"
  cp "$HERE/tingvia.sc" "$work/pkg/app/"
  cp -R "$HERE/ui" "$work/pkg/"
  tar_root -czf "$work/spk/package.tgz" -C "$work/pkg" bin app ui

  cp -R "$HERE/scripts" "$HERE/conf" "$HERE/WIZARD_UIFILES" "$work/spk/"
  cp "$HERE/ui/images/tingvia_64.png" "$work/spk/PACKAGE_ICON.PNG"
  cp "$HERE/ui/images/tingvia_256.png" "$work/spk/PACKAGE_ICON_256.PNG"

  cat >"$work/spk/INFO" <<INFO
package="tingvia"
version="$PACKAGE_VERSION"
os_min_ver="7.0-40000"
displayname="Tingvia"
description="Self-hosted audiobooks and courses for the Tingvia app and web player. Scans your existing media folders read-only."
description_chs="Tingvia 服务端：把已有的有声书、课程、剧集文件夹变成 Tingvia App 里的书架，只读扫描媒体目录。"
description_cht="Tingvia 伺服器：把現有的有聲書、課程資料夾變成 Tingvia App 的書架，唯讀掃描媒體目錄。"
maintainer="Tingvia"
maintainer_url="https://github.com/tingvia/tingvia"
support_url="https://github.com/tingvia/tingvia/issues"
arch="$arch"
thirdparty="yes"
ctl_stop="yes"
dsmuidir="ui"
dsmappname="SYNO.SDS.Tingvia"
checksum="$(md5 -q "$work/spk/package.tgz" 2>/dev/null || md5sum "$work/spk/package.tgz" | cut -d' ' -f1)"
INFO

  out="$ROOT/server/dist/tingvia-$PACKAGE_VERSION-$arch.spk"
  mkdir -p "$(dirname "$out")"
  tar_root -cf "$out" -C "$work/spk" INFO package.tgz scripts conf WIZARD_UIFILES PACKAGE_ICON.PNG PACKAGE_ICON_256.PNG
  rm -rf "$work"
  echo "$out ($(du -h "$out" | cut -f1))"
done
