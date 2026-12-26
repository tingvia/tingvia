#!/bin/sh
# Downloads the speech program from your Tingvia Server and connects it. The admin console shows the full command:
#   curl -fsSL http://192.168.1.10:8080/tts-worker.sh | sh -s -- --connect http://192.168.1.10:8080 --token tvc_...
# It only writes to ~/.tingvia-tts. Options after "--" go to tingvia_tts.py (see README.md there).

say() { # English, Chinese
  case "${LC_ALL:-${LC_MESSAGES:-$LANG}}" in zh*) echo "[tingvia-tts] $2" >&2 ;; *) echo "[tingvia-tts] $1" >&2 ;; esac
}

# Everything is in a function, so that a download that breaks off runs nothing
main() {
  set -eu
  url=""
  previous=""
  for a in "$@"; do
    [ "$previous" = --connect ] && url="${a%/}"
    previous="$a"
  done
  case "$url" in
    http://* | https://*) ;;
    *) say "Give the address of your server: --connect http://192.168.1.10:8080" "请写上服务器地址：--connect http://192.168.1.10:8080"; exit 1 ;;
  esac
  if [ "$(uname -s)" != Darwin ] || [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" != 1 ]; then
    say "This speech program needs a Mac with an Apple chip (M1 or later)." "这个语音程序要在 Apple 芯片（M1 或更新）的 Mac 上运行。"
    exit 1
  fi
  PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"
  export PATH
  if ! command -v uv >/dev/null 2>&1; then
    say "This needs uv, which runs the Python program. Install it (https://docs.astral.sh/uv/, or: brew install uv), then run this command again." \
      "还需要 uv，用来运行 Python 程序。先装好它（https://docs.astral.sh/uv/ ，或者 brew install uv），再运行一次这条命令。"
    exit 1
  fi

  home="$HOME/.tingvia-tts"
  mkdir -p "$home"
  chmod 700 "$home"
  new="$(mktemp -d "$home/new.XXXXXX")"
  trap 'rm -rf "$new"' EXIT
  if ! curl -fsSL "$url/tts-worker.tar.gz" -o "$new/program.tar.gz" || ! tar -xzf "$new/program.tar.gz" -C "$new"; then
    say "Could not download the program from $url" "没能从 $url 下载程序"
    exit 1
  fi
  rm -f "$new/program.tar.gz"
  rm -rf "$home/app"
  mv "$new" "$home/app"
  trap - EXIT
  exec uv run --script "$home/app/tingvia_tts.py" "$@"
}

main "$@"
