#!/bin/sh
# Container entrypoint: the server runs as an ordinary user, not root.
#
# The container starts as root only to hand /data over to that user, then drops to it for good (su-exec, no way back).
# Which user:
#   1. PUID / PGID if set (PUID=0 keeps running as root)
#   2. otherwise the current owner of the data folder, or 1000:1000 if that is root
#   3. if that user can't read the media folders, the owner of a media folder (NAS folders often allow only their owner)
# If none of them can read the media or write to /data, it stays root and says so: an upgrade must not make titles disappear.
# With `docker run --user …` the container isn't root to begin with: nothing is changed, the server just starts.
set -eu

log() { echo "[tingvia] $*"; }

[ "$(id -u)" = 0 ] || exec "$@"

DATA="${TINGVIA_DATA_DIR:-/data}"
mkdir -p "$DATA"

# Media folders: TINGVIA_LIBRARIES plus every folder mounted into the container (libraries can also be added in the admin console)
media_dirs() {
  printf '%s\n' "${TINGVIA_LIBRARIES:-${TINGVIA_DEFAULT_LIBRARY:-}}" | tr ';' '\n' | sed 's/^ *//; s/ *$//'
  # mountinfo writes a space as \040
  awk '{ print $5 }' /proc/self/mountinfo | while IFS= read -r m; do
    case "$m" in / | /proc | /proc/* | /sys | /sys/* | /dev | /dev/* | /etc/* | /run | /run/* | /tmp | /app | /app/*) continue ;; esac
    m=$(printf '%b' "$(printf '%s' "$m" | sed 's/\\\([0-7]\{3\}\)/\\0\1/g')")
    [ "$m" = "$DATA" ] || printf '%s\n' "$m"
  done
}
MEDIA=$(media_dirs | sort -u)

# Can this user open every media folder and, where there are subfolders, at least one of them?
# Folders that don't exist right now (drive not mounted) don't count
can_read() {
  printf '%s\n' "$MEDIA" | su-exec "$1" sh -c '
    while IFS= read -r dir; do
      [ -n "$dir" ] && [ -d "$dir" ] || continue
      [ -r "$dir" ] && [ -x "$dir" ] || exit 1
      seen=0 ok=0
      for d in "$dir"/*/; do
        [ -d "$d" ] || continue
        seen=1
        if [ -r "$d" ] && [ -x "$d" ]; then ok=1; break; fi
      done
      [ "$seen" = "$ok" ] || exit 1
    done'
}

# Hand over only what belongs to someone else, so later starts don't rewrite anything
take_data() {
  for dir in "$DATA" "$(dirname "${TINGVIA_DB_PATH:-$DATA/tingvia.db}")"; do
    find "$dir" -xdev \( ! -user "${1%:*}" -o ! -group "${1#*:}" \) -exec chown -h "$1" {} + 2>/dev/null || true
    su-exec "$1" sh -c 'f="$1/.write-test-$$"; : >"$f" && rm -f "$f"' sh "$dir" 2>/dev/null || return 1
  done
}

if [ -n "${PUID:-}${PGID:-}" ]; then
  user="${PUID:-1000}:${PGID:-1000}"
  case "$user" in
    *[!0-9:]* | :* | *:) log "PUID and PGID must be numbers (got \"$user\"). Run \"id\" on the host to find yours"; exit 1 ;;
  esac
  if [ "${user%:*}" = 0 ]; then
    log "Running as root (PUID=0)"
    exec "$@"
  fi
  if ! take_data "$user"; then
    log "User $user can't write to $DATA. Change the owner of that folder on the host, or set PUID / PGID to a user that can"
    exit 1
  fi
  can_read "$user" || log "User $user can't read some media folders. Give it read access on the host, or set PUID / PGID to a user that has it"
else
  user=$(stat -c '%u:%g' "$DATA")
  [ "${user%:*}" != 0 ] || user=1000:1000
  if ! can_read "$user"; then
    found=""
    while IFS= read -r dir; do
      [ -n "$dir" ] && [ -d "$dir" ] || continue
      owner=$(stat -c '%u:%g' "$dir")
      if [ "${owner%:*}" != 0 ] && can_read "$owner"; then found=$owner; break; fi
    done <<EOF
$MEDIA
EOF
    if [ -z "$found" ]; then
      log "WARNING: running as root, because user $user can't read some media folders. Set PUID and PGID to a user that can read them"
      exec "$@"
    fi
    user=$found
  fi
  if ! take_data "$user"; then
    log "WARNING: running as root, because user $user can't write to $DATA. Set PUID and PGID to a user that can"
    exec "$@"
  fi
fi

log "Running as user $user"
export HOME=/tmp
exec su-exec "$user" "$@"
