# 第一段：打包管理后台和网页收听（React、Tailwind 只在这里用到）。产物是纯静态文件，和架构无关，
# 所以固定在构建机自己的平台上跑，多架构镜像不用在 QEMU 里各打包一遍
FROM --platform=$BUILDPLATFORM oven/bun:1.4-alpine AS admin
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY admin ./admin
COPY web ./web
RUN bun admin/build.ts

# 第二段：运行时只装生产依赖，带上前端的打包产物
FROM oven/bun:1.4-alpine

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src ./src
COPY drizzle ./drizzle
COPY --from=admin /app/admin/dist ./admin/dist
COPY --from=admin /app/web/dist ./web/dist
# 前端产物清单（admin/build.ts 生成，不进 git），src/embedded.js 从这里拿前端文件
COPY --from=admin /app/src/embedded-admin.js ./src/embedded-admin.js
COPY --from=admin /app/src/embedded-web.js ./src/embedded-web.js

# 媒体库默认是 /media：把 NAS 上的媒体目录只读挂到这里（-v /volume1/有声书:/media:ro）就会被扫描。
# su-exec：入口脚本把 /data 交给普通用户后切过去运行（docker-entrypoint.sh）
RUN apk add --no-cache ffmpeg su-exec
COPY docker-entrypoint.sh /usr/local/bin/tingvia-entrypoint
RUN mkdir -p /media
ENV TINGVIA_DATA_DIR=/data TINGVIA_LIBRARIES=/media PORT=8080
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- "http://127.0.0.1:${PORT}/api/v1/server/info" >/dev/null || exit 1
ENTRYPOINT ["tingvia-entrypoint"]
CMD ["bun", "src/index.ts"]
