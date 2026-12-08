#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
VERSION="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' "$ROOT/server/package.json")"
DIST="$ROOT/server/dist"
FNPACK="${FNPACK:-fnpack}"

if ! command -v "$FNPACK" >/dev/null; then
  echo '请安装飞牛官方 fnpack 并加入 PATH，或通过 FNPACK 指定其绝对路径。' >&2
  exit 1
fi
FNPACK="$(command -v "$FNPACK")"
[[ $FNPACK = /* ]] || FNPACK="$PWD/$FNPACK"

# fnpack 1.3 起默认用导入的开发者证书签名（fnpack cert import）。没有证书时 FNPACK_NOSIGN=1 打不签名的包，只适合本地调试
sign_args=()
[[ ${FNPACK_NOSIGN:-} == 1 ]] && sign_args=(--nosign)

platforms=("$@")
[[ ${#platforms[@]} -gt 0 ]] || platforms=(x86 arm)
for platform in "${platforms[@]}"; do
  case "$platform" in
    x86|arm) ;;
    *) echo "未知架构 $platform（x86 / arm）" >&2; exit 1 ;;
  esac
done

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export COPYFILE_DISABLE=1

for platform in "${platforms[@]}"; do
  case "$platform" in
    x86) target=linux-x64 ;;
    arm) target=linux-arm64 ;;
  esac
  bin="$DIST/tingvia-server-$VERSION-$target"
  [[ -x "$bin" ]] || "$ROOT/scripts/build-server.sh" "$target"

  stage="$work/$platform"
  mkdir -p "$stage/app/bin"
  cp -R "$HERE"/{app,cmd,config,wizard} "$stage/"
  sed -e "s/@VERSION@/$VERSION/" -e "s/@PLATFORM@/$platform/" "$HERE/manifest" > "$stage/manifest"
  install -m 755 "$bin" "$stage/app/bin/tingvia-server"
  cp "$stage/app/ui/images/icon_64.png" "$stage/ICON.PNG"
  cp "$stage/app/ui/images/icon_256.png" "$stage/ICON_256.PNG"

  chmod -R go-w "$stage"   # 检出时 umask 是 002 的机器上，别让包里的文件组可写
  (cd "$stage" && "$FNPACK" build "${sign_args[@]}")
  out="$DIST/tingvia-$VERSION-fnos-$platform.fpk"
  mv "$stage/tingvia.fpk" "$out"
  echo "$out"
done
