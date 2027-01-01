# 第一段：打包管理后台和网页收听（React、Tailwind 只在这里用到）。产物是纯静态文件，和架构无关，
# 所以固定在构建机自己的平台上跑，多架构镜像不用在 QEMU 里各打包一遍
FROM --platform=$BUILDPLATFORM oven/bun:1.5-alpine AS admin
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY admin ./admin
COPY web ./web
# 前端和服务端共用的文件：网页引用了 src 里别的文件，也要加到这里（test/dockerfile.test.ts 会查）
COPY src/tts/text.ts ./src/tts/text.ts
RUN bun admin/build.ts

# 内置语音的运行库（sherpa-onnx）要 glibc，Alpine 是 musl：合成进程用这里单独一份 glibc 和 bun 跑，服务端本身不受影响
FROM oven/bun:1.5-slim AS glibc
RUN mkdir /opt/glibc && cp "$(command -v bun)" /opt/glibc/bun \
  && for l in libc.so.6 libm.so.6 libdl.so.2 libpthread.so.0 librt.so.1 libgcc_s.so.1 libstdc++.so.6; do \
       cp -L "$(ldconfig -p | awk -v l="$l" '$1 == l { print $NF; exit }')" /opt/glibc/ || [ "$l" = libstdc++.so.6 ] || exit 1; done \
  && cp -L "$(ls /lib64/ld-linux-x86-64.so.2 /lib/ld-linux-aarch64.so.1 2>/dev/null | head -1)" /opt/glibc/ld.so

# 第二段：运行时只装生产依赖，带上前端的打包产物
FROM oven/bun:1.5-alpine

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src ./src
COPY drizzle ./drizzle
# 电脑帮忙转书用的语音程序，从服务端下载
COPY tts-worker ./tts-worker
COPY --from=admin /app/admin/dist ./admin/dist
COPY --from=admin /app/web/dist ./web/dist
# 前端产物清单（admin/build.ts 生成，不进 git），src/embedded.js 从这里拿前端文件
COPY --from=admin /app/src/embedded-admin.js ./src/embedded-admin.js
COPY --from=admin /app/src/embedded-web.js ./src/embedded-web.js

# ffmpeg：「生成有声版」把合成的音频合并成带章节的 m4a；附带的 ffprobe 也给元数据读取兜底
# 媒体库默认是 /media：把 NAS 上的媒体目录只读挂到这里（-v /volume1/有声书:/media:ro）就会被扫描；
# 好几个目录分别挂到 /media/有声书、/media/课程，每个自动是一个媒体库（src/library/default.ts）。
# su-exec：入口脚本把 /data 交给普通用户后切过去运行（docker-entrypoint.sh）
RUN apk add --no-cache ffmpeg su-exec
COPY docker-entrypoint.sh /usr/local/bin/tingvia-entrypoint
RUN mkdir -p /media
COPY --from=glibc /opt/glibc /opt/glibc
ENV TINGVIA_TTS_LAUNCHER="/opt/glibc/ld.so --library-path /opt/glibc /opt/glibc/bun /app/src/index.ts"
ENV TINGVIA_DATA_DIR=/data TINGVIA_DEFAULT_LIBRARY=/media PORT=8080
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- "http://127.0.0.1:${PORT}/api/v1/server/info" >/dev/null || exit 1
ENTRYPOINT ["tingvia-entrypoint"]
CMD ["bun", "src/index.ts"]
