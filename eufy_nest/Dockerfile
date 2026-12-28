# syntax=docker/dockerfile:1.7
FROM docker.io/library/node:24-alpine
# ffmpeg wraps the camera's own video for Home Assistant (copied, never re-encoded) - and, with detection on, reads a few
# small frames of a clip
RUN apk add --no-cache ffmpeg tzdata
# Frigate's RTSP server: MediaMTX v1.23.0 (MIT), its release for this machine, checked by SHA-256
ARG TARGETARCH
RUN set -e; case "$TARGETARCH" in \
      amd64) a=amd64; sum=cd82c51ba450f2a495a54e3a2780c63cfe06fc2686ef453171b71759f1c30bbc ;; \
      arm64) a=arm64; sum=012019f4a4b63f3b6a0fded157ec849b0731e16a650e074ce0111f6769dbb8ef ;; \
      *) echo "no MediaMTX for $TARGETARCH"; exit 1 ;; esac; \
    wget -q -O /tmp/mtx.tgz "https://github.com/bluenviron/mediamtx/releases/download/v1.23.0/mediamtx_v1.23.0_linux_${a}.tar.gz"; \
    echo "$sum  /tmp/mtx.tgz" | sha256sum -c -; mkdir -p /app/bin; tar -xzf /tmp/mtx.tgz -C /app/bin mediamtx; rm /tmp/mtx.tgz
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
# Number plates: PaddleOCR's PP-OCRv5 mobile text detector (Apache-2.0; the ONNX from RapidOCR, Apache-2.0) and
# fast-plate-ocr's cct-s-v2-global reader (MIT)
ADD --checksum=sha256:4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae \
    https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.4.0/onnx/PP-OCRv5/det/ch_PP-OCRv5_mobile_det.onnx \
    /app/model/ch_PP-OCRv5_mobile_det.onnx
ADD --checksum=sha256:384bbbd2cea3ef54761d3df70822ef3a349ee1a112aeafddbe0e3ba06bc6e47b \
    https://github.com/ankandrew/cnn-ocr-lp/releases/download/arg-plates/cct_s_v2_global.onnx \
    /app/model/cct_s_v2_global.onnx
# The household's animals: DINOv2-small (Meta, Apache-2.0; the int8 ONNX from onnx-community, Apache-2.0) - a picture print
ADD --checksum=sha256:c179f8f7f592449c4c1bca4cd124a7538021428c5ffb89afde9503935b197efb \
    https://huggingface.co/onnx-community/dinov2-small/resolve/8b1f705a3a7f6f062f6bdd21986c1583d3ef105d/onnx/model_quantized.onnx \
    /app/model/dinov2_small_q.onnx
# Gait and body: MoveNet SinglePose Lightning (Google, Apache-2.0; the ONNX from Xenova, Apache-2.0) - 17 body points
ADD --checksum=sha256:1ad4f8d6c2f776a9967db3993c9ca740bc350104f9d37c151dc183fc29a464ad \
    https://huggingface.co/Xenova/movenet-singlepose-lightning/resolve/ed0f314bb7356fd1dbf1e4f52c2d40791bf6534f/onnx/model.onnx \
    /app/model/movenet_lightning.onnx
# Body and clothes (re-ID): ViT-Tiny Person Re-ID (Apache-2.0, trained on commercially usable data only) - a 512-number
# print of a whole person, to tell the household apart from behind
ADD --checksum=sha256:d962c772a09802ea5b56f421211bc95f883ec6f8ae06ff00402f8f1214ce710a \
    https://huggingface.co/obendidi/reid-vit-tiny-ONNX/resolve/a8b6bfced2ddd201134ef5b5ce43e74eac997dec/onnx/model.onnx \
    /app/model/reid_vit_tiny.onnx
COPY app/package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY app/src ./src
COPY app/ui ./ui
# the integration, put into Home Assistant by the add-on when it's missing (CI copies the repo's custom_components/eufy_nest here)
COPY integration /app/integration
ARG BUILD_VERSION=dev
ENV DATA_DIR=/data PORT=8765 BUILD_VERSION=${BUILD_VERSION} NODE_ENV=production EUFY_NEST_ADDON=1
CMD ["node", "--max-old-space-size=192", "src/main.js"]
