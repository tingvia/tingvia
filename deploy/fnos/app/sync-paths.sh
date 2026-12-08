#!/bin/bash
# 把飞牛「应用设置 → 授权目录」的结果交给服务端。cmd/main 启动前、cmd/config_callback 授权变化后各调一次。
# TRIM_DATA_ACCESSIBLE_PATHS：授权给 Tingvia 的目录，冒号分隔（只列只读 / 读写的，fnOS 1.1.8 起）。
#   - 写进 $TRIM_PKGVAR/accessible-paths（一行一个）：后台目录选择器每次现读，运行中的服务拿不到新的环境变量
#   - 比上次多出来的目录追加到 data/pending-libraries：服务端 15 秒内把它加成媒体库并扫描（后台删掉的不会再加回来）
set -eu
umask 077
export LC_ALL=C  # sort 和 comm 用同一种排序
# 变量不存在（系统没传）和空（全部取消授权）不一样：不存在时保持原样
[[ -n ${TRIM_DATA_ACCESSIBLE_PATHS+x} ]] || exit 0

# 以 root 运行时写出的文件归 root、权限 600，服务端（应用用户）读不了：交给应用用户
give_to_app() {
  if [[ $EUID == 0 && -n ${TRIM_USERNAME:-} ]]; then
    chown "$TRIM_USERNAME" "$@"
  fi
}

snapshot="$TRIM_PKGVAR/accessible-paths"
next="$snapshot.new"
tr ':' '\n' <<<"$TRIM_DATA_ACCESSIBLE_PATHS" | grep '^/' | sort -u >"$next" || true

if [[ -f $snapshot ]]; then
  added="$(sort -u "$snapshot" | comm -13 - "$next")"
else
  added="$(cat "$next")"
fi
if [[ -n $added ]]; then
  if [[ ! -d "$TRIM_PKGVAR/data" ]]; then
    mkdir -p "$TRIM_PKGVAR/data"
    give_to_app "$TRIM_PKGVAR/data"
  fi
  printf '%s\n' "$added" >>"$TRIM_PKGVAR/data/pending-libraries"
  give_to_app "$TRIM_PKGVAR/data/pending-libraries"
fi
give_to_app "$next"
mv -f "$next" "$snapshot"
