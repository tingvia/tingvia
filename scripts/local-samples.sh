#!/usr/bin/env bash
# 生成本机导入用的示例文件。用法：scripts/local-samples.sh <输出目录>
#   本地示例书/        三章音频（中文数字排序）+ cover.jpg + 内嵌作者
#   本地视频课/        每课 视频 + 同名音频 + 同名 PDF 讲义
#   单文件有声书.m4b    内嵌标题、作者、封面、两个章节
#   雨夜的灯塔.pdf      6 页中文正文 + 目录（阅读器、朗读用）
#   灯塔守夜人.epub     EPUB 3，3 章 + 目录
set -euo pipefail
OUT="${1:?用法：$0 <输出目录>}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
mkdir -p "$OUT"
cd "$OUT"
rm -rf 本地示例书 本地视频课 单文件有声书.m4b 雨夜的灯塔.pdf 灯塔守夜人.epub
python3 "$ROOT/scripts/sample-epub.py" 灯塔守夜人.epub >/dev/null
xcrun swift "$ROOT/scripts/sample-pdf.swift" "$PWD/雨夜的灯塔.pdf" >/dev/null
F=(ffmpeg -loglevel error -y)

mkdir -p 本地示例书
i=0
for name in 第一章\ 启程 第二章\ 远方 第十章\ 归来; do
  i=$((i + 1))
  "${F[@]}" -f lavfi -i "sine=frequency=$((300 + i * 60)):duration=75" -metadata artist="本地作者" -c:a aac "本地示例书/$name.m4a"
done
"${F[@]}" -f lavfi -i "gradients=size=600x600:c0=0x1f6feb:c1=0x8957e5:duration=1" -frames:v 1 本地示例书/cover.jpg

mkdir -p 本地视频课
for n in "01 入门" "02 进阶"; do
  "${F[@]}" -f lavfi -i "testsrc2=size=640x360:rate=24:duration=45" -f lavfi -i "sine=frequency=520:duration=45" -shortest \
    -c:v libx264 -pix_fmt yuv420p -c:a aac "本地视频课/$n.mp4"
  "${F[@]}" -f lavfi -i "sine=frequency=520:duration=45" -c:a aac "本地视频课/$n.m4a"
  cp 雨夜的灯塔.pdf "本地视频课/$n.pdf"
done

cat >meta.txt <<'EOF'
;FFMETADATA1
title=本地 m4b 有声书
artist=m4b 作者
[CHAPTER]
TIMEBASE=1/1000
START=0
END=40000
title=序章 · 雨夜
[CHAPTER]
TIMEBASE=1/1000
START=40000
END=90000
title=第一章 · 晨光
EOF
"${F[@]}" -f lavfi -i "gradients=size=400x400:c0=0xf78166:c1=0xffa657:duration=1" -frames:v 1 art.png
"${F[@]}" -f lavfi -i "sine=frequency=440:duration=90" -i meta.txt -i art.png -map 0:a -map 2:v -map_metadata 1 -map_chapters 1 \
  -c:a aac -c:v png -disposition:v attached_pic -f mp4 单文件有声书.m4b
rm -f meta.txt art.png
echo "$OUT"
