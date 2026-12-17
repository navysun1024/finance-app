# syntax=docker/dockerfile:1.4
# ── 可配置镜像源（默认国内镜像） ──
ARG ALPINE_MIRROR=mirrors.ustc.edu.cn
ARG NPM_REGISTRY=https://registry.npmmirror.com

# 基础镜像固定 digest（多架构 manifest list），避免 tag 更新导致构建缓存全量失效
# 更新时可用：docker buildx imagetools inspect node:22-alpine 查看新 digest
ARG NODE_IMAGE=node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400

# ── 阶段 1: 前端构建层 ──
FROM ${NODE_IMAGE} AS builder
ARG NPM_REGISTRY
WORKDIR /build

# 配置 npm 镜像 + 构建环境变量
# sqlite3@6 提供 Alpine(musl) 的 N-API 预编译二进制，npmmirror 已同步；
# 显式指定 libc=musl 直接命中 linuxmusl 包，无需 python3/make/g++ 源码编译
# （若预编译包下载失败会回退 node-gyp，需自行补装编译工具）
ENV npm_config_registry=${NPM_REGISTRY} \
    npm_config_sqlite3_binary_host_mirror=https://npmmirror.com/mirrors/sqlite3 \
    npm_config_libc=musl \
    npm_config_disturl=https://npmmirror.com/mirrors/node \
    PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true \
    NODE_OPTIONS="--max-old-space-size=2048"

# 【缓存优化】先拷贝依赖锁文件，利用 BuildKit --link 加速缓存命中
# id 固定 cache key，sharing=locked 避免并发构建锁抖动，均有助于依赖层稳定命中
COPY --link package.json package-lock.json ./
RUN --mount=type=cache,id=npm,sharing=locked,target=/root/.npm \
    npm ci --prefer-offline --no-audit --no-fund --no-update-notifier

# 拷贝业务源码（--link 使源码变更不影响上层缓存层）
COPY --link . .

# 仅执行前端打包；类型检查（vue-tsc）放在本地/CI，减少 NAS 构建耗时
RUN node --max-old-space-size=2560 ./node_modules/vite/bin/vite.js build

# 清理开发依赖，大幅减少镜像体积
RUN npm prune --production

# ── 阶段 2: 生产运行层 ──
FROM ${NODE_IMAGE}
ARG ALPINE_MIRROR
ARG NPM_REGISTRY
WORKDIR /app

# 镜像标签
LABEL org.opencontainers.image.title="personal-finance-app" \
      org.opencontainers.image.description="个人理财收益率统计Web应用" \
      org.opencontainers.image.version="1.6.6" \
      org.opencontainers.image.source="https://github.com/haijun/finance-app"

# 生产层换源 + 一次性安装运行时依赖
# 通过 BuildKit cache mount 保留 apk 包缓存，缓存失效时不必重新下载 chromium 等大包
RUN --mount=type=cache,target=/var/cache/apk \
    sed -i "s/dl-cdn.alpinelinux.org/${ALPINE_MIRROR}/g" /etc/apk/repositories \
    && apk update \
    && apk add \
        nginx \
        curl \
        chromium \
        nss \
        freetype \
        harfbuzz \
        ca-certificates \
        ttf-freefont

# Puppeteer + Node 环境变量
ENV TZ=Asia/Shanghai \
    PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser \
    npm_config_registry=${NPM_REGISTRY} \
    NODE_OPTIONS="--max-old-space-size=1024"

# 使用 --link 复制，构建层 cache miss 不影响这些层
COPY --link --from=builder /build/node_modules ./node_modules
COPY --link --from=builder /build/dist ./dist
COPY --link server/ ./server/
COPY --link nginx.conf /etc/nginx/http.d/default.conf
COPY --link docker-entrypoint.sh /docker-entrypoint.sh

# 权限、目录创建合并为单条 RUN
RUN chmod +x /docker-entrypoint.sh \
    && mkdir -p data logs

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -q --spider http://localhost:80/ || exit 1

ENTRYPOINT ["/docker-entrypoint.sh"]