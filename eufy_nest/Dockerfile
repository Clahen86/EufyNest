FROM docker.io/library/node:24-alpine
# ffmpeg only wraps the camera's own video for Home Assistant (copied, never re-encoded)
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY app/package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY app/src ./src
ARG BUILD_VERSION=dev
ENV DATA_DIR=/data PORT=8765 BUILD_VERSION=${BUILD_VERSION} NODE_ENV=production EUFY_NEST_ADDON=1
CMD ["node", "--max-old-space-size=192", "src/main.js"]
