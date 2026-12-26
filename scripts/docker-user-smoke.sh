#!/usr/bin/env bash
# 检查 Docker 镜像以普通用户运行（server/docker-entrypoint.sh）。要 Docker 和 Linux 主机（Docker Desktop 的文件共享会改权限，测不准）。
# 用法：scripts/docker-user-smoke.sh [镜像]     默认先构建 tingvia-server:user-smoke
# 各场景互不相干，同时跑。测试目录在容器里建、在容器里删，本机不需要 root
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${1:-}"
[[ -n $IMAGE ]] || { IMAGE=tingvia-server:user-smoke; docker build -q -t "$IMAGE" "$ROOT/server"; }
W=$(mktemp -d); PREFIX="tingvia-user-$$"
asroot() { docker run --rm --entrypoint sh -v "$W:/w" "$IMAGE" -c "$1"; }
cleanup() {
  docker ps -aq --filter "name=^$PREFIX-" | xargs -r docker rm -fv >/dev/null 2>&1 || true
  asroot 'rm -rf /w/*' || true; rm -rf "$W"
}
trap cleanup EXIT

wait_up() {
  for _ in $(seq 80); do docker exec "$1" wget -qO- http://127.0.0.1:8080/api/v1/server/info >/dev/null 2>&1 && return; sleep 0.5; done
  return 1
}
# 1 号进程的用户、原有数据的属主、扫描到的作品数（应为 1）
check() { # 容器 期望用户 说明
  local uid owner count=0
  uid=$(docker exec "$1" awk '/^Uid/{u=$2} /^Gid/{g=$2} END{print u":"g}' /proc/1/status)
  [[ $uid == "$2" ]] || { echo "✘ $3：以 $uid 运行，应为 $2"; return 1; }
  owner=$(docker exec "$1" stat -c %u:%g /data/media/x/f)
  [[ $2 == 0:0 || $owner == "$2" ]] || { echo "✘ $3：原有数据的属主是 $owner"; return 1; }
  for _ in $(seq 40); do
    count=$(docker exec "$1" bun -e 'const{Database}=require("bun:sqlite");console.log(new Database("/data/tingvia.db",{readonly:true}).query("select count(*) n from works where deleted_at is null").get().n)' 2>/dev/null || echo 0)
    [[ $count == 1 ]] && break; sleep 0.5
  done
  [[ $count == 1 ]] || { echo "✘ $3：扫描到 $count 部作品，应为 1"; return 1; }
  echo "✔ $3（$2）"
}
# 编号 数据属主 媒体属主 媒体权限 期望用户 说明 [docker run 参数…]
scenario() {
  local n="$PREFIX-$1" d="$1" data=$2 media=$3 mode=$4 want=$5 what=$6; shift 6
  asroot "mkdir -p /w/$d/data/media/x '/w/$d/my media/book'; echo old >/w/$d/data/media/x/f; head -c 4000 /dev/urandom >'/w/$d/my media/book/01.mp3'
    chown -R $data /w/$d/data; chown -R $media '/w/$d/my media'; chmod -R $mode '/w/$d/my media'"
  docker run -d --name "$n" -e TINGVIA_ADMIN_PASSWORD=smoke-password -v "$W/$d/data:/data" -v "$W/$d/my media:/media:ro" "$@" "$IMAGE" >/dev/null
  wait_up "$n" || { echo "✘ $what：服务没有起来"; docker logs "$n" 2>&1 | tail -20; return 1; }
  check "$n" "$want" "$what" || { docker logs "$n" 2>&1 | tail -20; return 1; }
}
upgrade() {
  local n="$PREFIX-upgrade"
  scenario upgrade 0:0 0:0 755 1000:1000 "新装 / 从 root 版本升级，媒体谁都能读" || return 1
  docker restart "$n" >/dev/null; wait_up "$n"; check "$n" 1000:1000 "重启后不变" || return 1
  docker stop -t 8 "$n" >/dev/null
  [[ $(docker inspect -f '{{.State.ExitCode}}' "$n") == 0 ]] || { echo "✘ docker stop 没有正常退出"; return 1; }
  echo "✔ docker stop 正常退出"
}
root_only() {
  scenario rootonly 0:0 0:0 700 0:0 "只有 root 能读媒体：保持 root" || return 1
  docker logs "$PREFIX-rootonly" 2>&1 | grep 'WARNING: running as root' >/dev/null || { echo "✘ 保持 root 时没有警告"; return 1; }
}
bad_id() {
  if docker run --name "$PREFIX-bad" -e PUID=abc "$IMAGE" >/dev/null 2>&1; then echo "✘ PUID 不是数字应该报错"; return 1; fi
  echo "✔ PUID 不是数字时报错退出"
}

pids=()
upgrade & pids+=($!)
root_only & pids+=($!)
bad_id & pids+=($!)
scenario nas 0:0 1026:100 700 1026:100 "媒体只有属主能读（群晖）" & pids+=($!)
scenario owned 1005:1005 0:0 755 1005:1005 "数据目录已有属主" & pids+=($!)
scenario puid 0:0 0:0 755 99:100 "PUID / PGID" -e PUID=99 -e PGID=100 & pids+=($!)
scenario puid0 0:0 0:0 755 0:0 "PUID=0" -e PUID=0 & pids+=($!)
scenario user 1007:1007 0:0 755 1007:1007 "--user 加 cap_drop ALL" --user 1007:1007 --cap-drop ALL & pids+=($!)
failed=0
for p in "${pids[@]}"; do wait "$p" || failed=1; done
[[ $failed == 0 ]] || { echo "有失败"; exit 1; }
echo "全部通过"
