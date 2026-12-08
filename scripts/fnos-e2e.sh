#!/usr/bin/env bash
# 飞牛 pickSharedFile 端到端测试（要 Docker，x86_64 / arm64 都行）：
#   nas 容器：假飞牛（开放 API Unix Socket + 飞牛桌面页面，scripts/fnos-e2e/fake-fnos.ts，root）
#            + Tingvia 服务端（源码直接跑，非 root 用户 1001，TINGVIA_NAS=fnos，和套件的 cmd/main 一样的环境变量）
#   浏览器容器：Playwright 打开假飞牛桌面，在 iframe 里登录、授权目录（scripts/fnos-e2e/test.cjs）
#   最后在 nas 容器里跑 deploy/fnos/app/sync-paths.sh 模拟「应用设置 → 授权目录」的 config_callback，
#   再跑 cmd/config_callback 模拟「应用设置 → 重设管理员密码」
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# 连不上 Docker Hub / npm 时用 BUN_IMAGE、PW_IMAGE、NPM_REGISTRY 换成你能访问的镜像源
BUN_IMAGE="${BUN_IMAGE:-oven/bun:1.4.2}"
PW_IMAGE="${PW_IMAGE:-mcr.microsoft.com/playwright:v1.64.1-noble}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org}"
NET="tingvia-fnos-e2e-$$"
NAS="tingvia-fnos-nas-$$"
PASSWORD="fnos-e2e-password"
cleanup() { docker rm -f "$NAS" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
trap cleanup EXIT
fail() { echo "✘ $1"; echo "--- 服务端日志"; docker exec "$NAS" tail -30 /pkgvar/tingvia.log 2>/dev/null || true; echo "--- 假飞牛日志"; docker exec "$NAS" tail -20 /pkgvar/fake.log 2>/dev/null || true; exit 1; }

docker network create "$NET" >/dev/null
# 仓库只读挂进去；依赖和打包结果放在容器自己的目录里，不弄脏仓库
docker run -d --name "$NAS" --network "$NET" --network-alias nas -v "$ROOT:/src:ro" -e PASSWORD="$PASSWORD" -e BUN_CONFIG_REGISTRY="$NPM_REGISTRY" "$BUN_IMAGE" sleep infinity >/dev/null
docker exec "$NAS" bash -euc '
  tar -C /src/server --exclude=./node_modules --exclude=./data --exclude=./dist -cf - . | (mkdir -p /app && tar -C /app -xf -)
  cd /app && bun install --frozen-lockfile >/dev/null && bun admin/build.ts >/dev/null
  useradd -u 1001 -M -s /bin/false tingvia
  mkdir -p /run/trim /pkgvar/data /pkgvar/home /vol1/1000/有声书 /vol1/1000/私密 /vol1/1000/课程
  echo 示例 > /vol1/1000/有声书/readme.txt
  # 私密、课程还没授权：tingvia 读不了
  chmod 700 /vol1/1000/私密 /vol1/1000/课程
  printf "/vol1/1000/有声书\n" > /pkgvar/accessible-paths
  chown -R tingvia /pkgvar
  nohup bun /src/scripts/fnos-e2e/fake-fnos.ts > /pkgvar/fake.log 2>&1 &
  for _ in $(seq 50); do [ -S /run/trim/api.sock ] && break; sleep 0.2; done
  cd /app && nohup setpriv --reuid=1001 --regid=1001 --clear-groups env HOME=/pkgvar/home \
    TINGVIA_DATA_DIR=/pkgvar/data TINGVIA_ADMIN_PASSWORD="$PASSWORD" PORT=8080 \
    TINGVIA_NAS=fnos TINGVIA_NAS_PATHS_FILE=/pkgvar/accessible-paths \
    TRIM_API_TOKEN=test-token TINGVIA_FNOS_API_SOCKET=/run/trim/api.sock TRIM_APPNAME=tingvia \
    bun src/index.ts > /pkgvar/tingvia.log 2>&1 &
  for _ in $(seq 100); do grep -q "Listening on " /pkgvar/tingvia.log 2>/dev/null && break; sleep 0.2; done
  grep -q "Listening on " /pkgvar/tingvia.log
' || fail "准备 nas 容器"
echo "✔ 假飞牛和 Tingvia 服务端已启动"

docker run --rm --network "$NET" -v "$ROOT/scripts/fnos-e2e:/e2e:ro" -e PASSWORD="$PASSWORD" -e npm_config_registry="$NPM_REGISTRY" "$PW_IMAGE" bash -euc '
  mkdir -p /tmp/t && cd /tmp/t && npm init -y >/dev/null && npm install --silent playwright-core@1.64.1 >/dev/null
  cp /e2e/test.cjs . && node test.cjs
' || fail "浏览器测试"

# 「应用设置 → 授权目录」里加了「课程」：飞牛给 ACL（这里 chmod）再调 config_callback
docker exec "$NAS" bash -euc '
  chmod 755 /vol1/1000/课程
  setpriv --reuid=1001 --regid=1001 --clear-groups env TRIM_PKGVAR=/pkgvar TRIM_DATA_ACCESSIBLE_PATHS="/vol1/1000/有声书:/vol1/1000/课程" bash /src/deploy/fnos/app/sync-paths.sh
  for _ in $(seq 40); do grep -q "Added library /vol1/1000/课程" /pkgvar/tingvia.log && exit 0; sleep 0.5; done
  exit 1
' || fail "config_callback：新授权的目录 20 秒内没有加成媒体库"
echo "✔ config_callback：新授权的「课程」自动加成媒体库（有声书已在授权列表里，不重复添加）"
docker exec "$NAS" grep -c "Added library /vol1/1000/有声书" /pkgvar/tingvia.log >/dev/null 2>&1 && fail "有声书不该被 sync-paths 加成媒体库（第一次快照之前就已授权）" || true

# 「应用设置 → 重设管理员密码」：飞牛带着向导的值调 cmd/config_callback，服务端 15 秒内重设，旧密码失效
docker exec "$NAS" bash -euc '
  cb() { setpriv --reuid=1001 --regid=1001 --clear-groups env TRIM_PKGVAR=/pkgvar TRIM_APPDEST=/src/deploy/fnos/app \
    TRIM_DATA_ACCESSIBLE_PATHS="/vol1/1000/有声书:/vol1/1000/课程" wizard_reset_password="$1" bash /src/deploy/fnos/cmd/config_callback; }
  login() { P="$1" bun -e "const r = await fetch(\"http://127.0.0.1:8080/admin/api/login\", { method: \"POST\", headers: { \"content-type\": \"application/json\" }, body: JSON.stringify({ password: process.env.P }) }); process.exit(r.ok ? 0 : 1)"; }
  cb "new pass \$\"word"
  for _ in $(seq 40); do [ ! -e /pkgvar/data/wizard-admin-password ] && grep -q "Admin password reset from wizard-admin-password" /pkgvar/tingvia.log && break; sleep 0.5; done
  [ ! -e /pkgvar/data/wizard-admin-password ] || { echo 重设文件 20 秒内没被处理; exit 1; }
  login "new pass \$\"word" || { echo 新密码登录失败; exit 1; }
  ! login "$PASSWORD" || { echo 旧密码还能登录; exit 1; }
  # 数据目录里不留和密码有关的记号
  ! ls /pkgvar/data | grep -q "password" || { echo 数据目录里留了密码相关的文件; ls -l /pkgvar/data; exit 1; }
' || fail "config_callback：重设管理员密码"
echo "✔ config_callback：应用设置里填的新密码 15 秒内生效，旧密码失效，不留记号"

# 忘了密码先把登录次数试光，再在应用设置里重设：飞牛以 root 跑回调时文件交给应用用户，重设后限流清零；
# 之后在后台改了密码，回调带着向导的旧值不会把密码改回去；填一个新值照样重设；0.10.3 以前的旧记号迁移后删掉、不重设
docker exec "$NAS" bash -euc '
  rootcb() { env TRIM_PKGVAR=/pkgvar TRIM_APPDEST=/src/deploy/fnos/app TRIM_USERNAME=tingvia \
    TRIM_DATA_ACCESSIBLE_PATHS="/vol1/1000/有声书:/vol1/1000/课程" wizard_reset_password="$1" bash /src/deploy/fnos/cmd/config_callback; }
  status() { P="$1" bun -e "const r = await fetch(\"http://127.0.0.1:8080/admin/api/login\", { method: \"POST\", headers: { \"content-type\": \"application/json\" }, body: JSON.stringify({ password: process.env.P }) }); console.log(r.status)"; }
  waitdone() {
    for _ in $(seq 40); do ! ls /pkgvar/data | grep -q "^wizard-admin-password" && break; sleep 0.5; done
    ! ls /pkgvar/data | grep -q "^wizard-admin-password" || { echo 重设文件 20 秒内没被处理; ls -l /pkgvar/data; exit 1; }
  }
  for _ in $(seq 10); do status wrong-guess-1 >/dev/null; done
  [ "$(status wrong-guess-1)" = 429 ] || { echo 试错 10 次后没有限流; exit 1; }
  rootcb "root-pass-1"
  waitdone
  # 以 root 写的文件要交给应用用户（权限 600），否则服务端读不了、新密码登录不上
  [ "$(status root-pass-1)" = 200 ] || { echo 重设后新密码登录失败（限流没清零或文件读不了）; exit 1; }
  P=root-pass-1 bun -e "
    const base = \"http://127.0.0.1:8080/admin/api\";
    const r = await fetch(base + \"/login\", { method: \"POST\", headers: { \"content-type\": \"application/json\" }, body: JSON.stringify({ password: process.env.P }) });
    const cookie = r.headers.get(\"set-cookie\").split(\";\")[0];
    const c = await fetch(base + \"/password\", { method: \"POST\", headers: { \"content-type\": \"application/json\", cookie, \"x-tingvia-admin\": \"1\" }, body: JSON.stringify({ current: process.env.P, next: \"changed-pass-1\" }) });
    process.exit(c.ok ? 0 : 1)" || { echo 后台改密码失败; exit 1; }
  # 改授权目录：回调还带着向导的旧值
  rootcb "root-pass-1"
  waitdone
  [ "$(status changed-pass-1)" = 200 ] || { echo 回调带着旧值把后台改过的密码改回去了; exit 1; }
  rootcb "root-pass-2"
  waitdone
  [ "$(status root-pass-2)" = 200 ] || { echo 填了新值没有重设; exit 1; }
  # 0.10.2 留下的旧记号（SHA-256）：对得上的值只记下不重设，旧记号删掉
  printf "%s\n" "$(printf %s legacy-pass-1 | sha256sum | cut -d " " -f 1)" > /pkgvar/data/reset-admin-password.applied
  rootcb "legacy-pass-1"
  [ ! -e /pkgvar/data/reset-admin-password.applied ] || { echo 旧记号没删; exit 1; }
  waitdone
  [ "$(status root-pass-2)" = 200 ] || { echo 旧记号对得上的值不该重设; exit 1; }
  rootcb "legacy-pass-1"
  waitdone
  [ "$(status root-pass-2)" = 200 ] || { echo 迁移后同一个值又重设了; exit 1; }
' || fail "config_callback：以 root 运行、限流清零、旧值不改回、旧记号迁移"
docker exec "$NAS" bash -euc '
  env TRIM_PKGVAR=/pkgvar TRIM_APPDEST=/src/deploy/fnos/app TRIM_DATA_ACCESSIBLE_PATHS="/vol1/1000/有声书:/vol1/1000/课程" wizard_desktop_port=15666 bash /src/deploy/fnos/cmd/config_callback
  [ "$(cat /pkgvar/desktop-ports)" = 15666 ] || { echo 桌面端口没写进文件; exit 1; }
  env TRIM_PKGVAR=/pkgvar TRIM_APPDEST=/src/deploy/fnos/app TRIM_DATA_ACCESSIBLE_PATHS="/vol1/1000/有声书:/vol1/1000/课程" wizard_desktop_port= bash /src/deploy/fnos/cmd/config_callback
  [ ! -e /pkgvar/desktop-ports ] || { echo 留空后桌面端口文件没删; exit 1; }
' || fail "config_callback：飞牛桌面端口"
echo "✔ config_callback：应用设置里填的飞牛桌面端口写进 desktop-ports，留空删掉"
echo "✔ config_callback：以 root 运行也能重设，重设后限流清零；回调带着旧值不会改回后台改过的密码；旧记号迁移后删掉"
echo "全部通过"
