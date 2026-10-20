FROM oven/bun:1.4-alpine

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src ./src
COPY drizzle ./drizzle
COPY admin ./admin

# 媒体库默认是 /media：把 NAS 上的媒体目录只读挂到这里（-v /volume1/有声书:/media:ro）就会被扫描。
# 元数据用内置的 music-metadata 读取；需要 ffprobe 兜底时自己加一层：RUN apk add --no-cache ffmpeg
RUN mkdir -p /media
ENV TINGVIA_DATA_DIR=/data TINGVIA_LIBRARIES=/media PORT=8080
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- "http://127.0.0.1:${PORT}/api/v1/server/info" >/dev/null || exit 1
CMD ["bun", "src/index.ts"]
