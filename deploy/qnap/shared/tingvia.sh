#!/bin/sh
# 威联通 QTS 服务脚本（App Center 启动 / 停止时调用）。
# 配置在 <安装目录>/tingvia.conf（第一次启动时生成，改完在 App Center 停止再启动）；数据在 <安装目录>/data。
# 注意：QTS 的套件以 admin（root）运行，系统不会帮我们限制成只读；Tingvia 本身只读不写媒体目录。
# 想要系统层面也只读，用 Container Station 跑 Docker 镜像并以 :ro 挂载。
CONF=/etc/config/qpkg.conf
QPKG_NAME="Tingvia"
QPKG_ROOT="${QPKG_ROOT:-$(/sbin/getcfg $QPKG_NAME Install_Path -f $CONF)}"
PID_FILE="$QPKG_ROOT/tingvia.pid"
LOG_FILE="$QPKG_ROOT/tingvia.log"
CONF_FILE="$QPKG_ROOT/tingvia.conf"

running() { [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; }

case "$1" in
  start)
    ENABLED=$(/sbin/getcfg $QPKG_NAME Enable -u -d FALSE -f $CONF)
    if [ "$ENABLED" != "TRUE" ]; then echo "$QPKG_NAME is disabled."; exit 1; fi
    running && exit 0
    if [ ! -f "$CONF_FILE" ]; then
      umask 077
      cat >"$CONF_FILE" <<CONFEOF
# Tingvia 配置（改完在 App Center 停止再启动）
PORT='8080'
# 媒体目录，分号分隔，如 /share/Multimedia/有声书;/share/Multimedia/课程（也可以之后在管理后台添加）
TINGVIA_LIBRARIES=''
# 管理员密码：不填会随机生成，写在 tingvia.log 里；只在第一次启动时生效
TINGVIA_ADMIN_PASSWORD=''
CONFEOF
    fi
    mkdir -p "$QPKG_ROOT/data"
    set -a
    . "$CONF_FILE"
    TINGVIA_DATA_DIR="$QPKG_ROOT/data"
    set +a
    nohup "$QPKG_ROOT/tingvia-server" >>"$LOG_FILE" 2>&1 &
    echo $! >"$PID_FILE"
    ;;
  stop)
    if running; then
      kill "$(cat "$PID_FILE")"
      for _ in 1 2 3 4 5 6 7 8 9 10; do running || break; sleep 1; done
    fi
    rm -f "$PID_FILE"
    ;;
  restart)
    $0 stop
    $0 start
    ;;
  status)
    running && echo running || { echo stopped; exit 1; }
    ;;
  *)
    echo "Usage: $0 {start|stop|restart|status}"
    exit 1
    ;;
esac
exit 0
