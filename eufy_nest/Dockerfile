# syntax=docker/dockerfile:1.7
FROM docker.io/library/node:24-alpine
# ffmpeg wraps the camera's own video for Home Assistant (copied, never re-encoded) - and, with detection on, reads a few
# small frames of a clip
RUN apk add --no-cache ffmpeg
WORKDIR /app
# The detector: SSD MobileNet v1 (COCO), from the ONNX Model Zoo - MIT (the zoo), Apache-2.0 (TensorFlow's original).
# Pinned to one commit and checked, so a changed file never gets in.
ADD --checksum=sha256:b8fba5e404077d4048d27fcd1667e85e27e192eb9bf51e696c46a3acd7d21058 \
    https://github.com/onnx/models/raw/4c46cd00fbdb7cd30b6c1c17ab54f2e1f4f7b177/validated/vision/object_detection_segmentation/ssd-mobilenetv1/model/ssd_mobilenet_v1_12.onnx \
    /app/model/ssd_mobilenet_v1_12.onnx
COPY app/package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY app/src ./src
ARG BUILD_VERSION=dev
ENV DATA_DIR=/data PORT=8765 BUILD_VERSION=${BUILD_VERSION} NODE_ENV=production EUFY_NEST_ADDON=1
CMD ["node", "--max-old-space-size=192", "src/main.js"]
