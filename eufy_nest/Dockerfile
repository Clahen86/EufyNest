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
# Built-in faces, OpenCV Zoo: YuNet 2023mar (face detection, MIT) and SFace 2021dec (face recognition, Apache-2.0)
ADD --checksum=sha256:8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4 \
    https://github.com/opencv/opencv_zoo/raw/f12e12798e8314f7c074a6656816c048dcc95b7a/models/face_detection_yunet/face_detection_yunet_2023mar.onnx \
    /app/model/face_detection_yunet_2023mar.onnx
ADD --checksum=sha256:0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79 \
    https://github.com/opencv/opencv_zoo/raw/ba91a3b91d00d76e86540d4013f944bd6b514e39/models/face_recognition_sface/face_recognition_sface_2021dec.onnx \
    /app/model/face_recognition_sface_2021dec.onnx
COPY app/package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY app/src ./src
ARG BUILD_VERSION=dev
ENV DATA_DIR=/data PORT=8765 BUILD_VERSION=${BUILD_VERSION} NODE_ENV=production EUFY_NEST_ADDON=1
CMD ["node", "--max-old-space-size=192", "src/main.js"]
