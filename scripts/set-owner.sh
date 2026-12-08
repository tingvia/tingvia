#!/usr/bin/env bash
# 把镜像和仓库地址里的占位 OWNER 换成实际的 GitHub 账号 / 组织。
# 用法：scripts/set-owner.sh <账号> [目录]      目录默认是仓库根目录（也可以是 export-oss.sh 导出的目录）
# 只替换 ghcr.io/OWNER/、github.com/OWNER/、raw.githubusercontent.com/OWNER/ 这几种写法，
# 工作流里的 GITHUB_REPOSITORY_OWNER 之类不受影响。
set -euo pipefail
OWNER="${1:?用法：scripts/set-owner.sh <GitHub 账号> [目录]}"
DIR="${2:-$(cd "$(dirname "$0")/.." && pwd)}"
[[ "$OWNER" =~ ^[A-Za-z0-9-]+$ ]] || { echo "账号只能包含字母、数字和 -" >&2; exit 1; }
LOWER="$(echo "$OWNER" | tr '[:upper:]' '[:lower:]')"   # ghcr 的镜像名必须小写

# --null：文件名以 NUL 分隔，含空格、换行的路径也不会被拆开（GNU 和 BSD grep 都支持）
found=0
while IFS= read -r -d '' f; do
  found=1
  sed -i.bak -E "s#ghcr\.io/OWNER/#ghcr.io/$LOWER/#g; s#(github\.com|githubusercontent\.com)/OWNER/#\1/$OWNER/#g" "$f"
  rm -f "$f.bak"
  echo "已替换 ${f#"$DIR"/}"
done < <(grep -rlE --null '(ghcr\.io|github\.com|githubusercontent\.com)/OWNER/' "$DIR" \
  --exclude=set-owner.sh --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist --exclude-dir=ios --exclude-dir=.build || true)
[[ $found == 1 ]] || echo "没有找到 OWNER 占位"
