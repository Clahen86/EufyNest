# syntax=docker/dockerfile:1.7
# --- ALPINE and ORT_NODE are bumped TOGETHER, never one alone (docs/maintenance.md) ---------------------------------------
# Native onnxruntime is Alpine's own `onnxruntime` package (musl; the official prebuilt library needs glibc) under the
# onnxruntime-node binding. The binding must be the SAME major.minor as that package and never newer (the build checks).
# To bump: look up the onnxruntime version in the new Alpine's community repo (pkgs.alpinelinux.org/packages?name=onnxruntime
# &branch=v3.NN), set ALPINE to the new release and ORT_NODE to the onnxruntime-node release of that version, build - the
# build runs src/smoke.js (native NanoDet, YOLOX, SigLIP2) and fails with "Native onnxruntime failed: ..." if they don't fit.
# (build.yaml's build_from names the same base: change it with ALPINE.)
ARG ALPINE=3.25
ARG ORT_NODE=1.30.0
# The stronger body print (recognition Normal/Høj): SigLIP2 person re-ID by occurra (Apache-2.0), its fp32 ONNX (378 MB,
# pinned by commit and checksum) made int8 here by src/quantize.js - one scale per token, 7-bit weights; torch-free. Run on
# the build machine itself (the same bytes for amd64 and aarch64), its prints checked against fp32 (cos >= 0.98, else the
# build fails), and only the 107 MB int8 file goes on.
FROM --platform=$BUILDPLATFORM docker.io/library/node:24-alpine${ALPINE} AS siglip
WORKDIR /q
COPY app/package.json /tmp/app-package.json
RUN v=$(node -p 'require("/tmp/app-package.json").dependencies["onnxruntime-web"]') \
    && npm install --no-save --no-audit --no-fund "onnxruntime-web@$v" && npm cache clean --force
ADD --checksum=sha256:1033cb4fa5e34b494c3e8eea9a21159d122ea264a9892d07042d39be30dc848d \
    https://huggingface.co/occurra/person_reid_siglip2_naflex_512d/resolve/091dd2c8d8a92b0f030448887cc616a16e40462c/person_reid_siglip2_naflex_512d.onnx \
    /q/fp32.onnx
COPY app/src/quantize.js app/src/siglip.js ./src/
RUN node src/quantize.js fp32.onnx siglip2_reid_int8.onnx --check && rm fp32.onnx

FROM docker.io/library/node:24-alpine${ALPINE}
ARG ALPINE
ARG ORT_NODE
# ffmpeg wraps the camera's own video for Home Assistant (copied, never re-encoded) - and, with detection on, reads a few
# small frames of a clip; onnxruntime: Alpine's native library (musl) the models run on (src/ort.js)
RUN apk add --no-cache ffmpeg tzdata onnxruntime
# Frigate's RTSP server: MediaMTX v1.23.0 (MIT), its release for this machine, checked by SHA-256
ARG TARGETARCH
RUN set -e; case "$TARGETARCH" in \
      amd64) a=amd64; sum=cd82c51ba450f2a495a54e3a2780c63cfe06fc2686ef453171b71759f1c30bbc ;; \
      arm64) a=arm64; sum=012019f4a4b63f3b6a0fded157ec849b0731e16a650e074ce0111f6769dbb8ef ;; \
      *) echo "no MediaMTX for $TARGETARCH"; exit 1 ;; esac; \
    wget -q -O /tmp/mtx.tgz "https://github.com/bluenviron/mediamtx/releases/download/v1.23.0/mediamtx_v1.23.0_linux_${a}.tar.gz"; \
    echo "$sum  /tmp/mtx.tgz" | sha256sum -c -; mkdir -p /app/bin; tar -xzf /tmp/mtx.tgz -C /app/bin mediamtx; rm /tmp/mtx.tgz
WORKDIR /app
# onnxruntime-node over Alpine's library: the binding only (--ignore-scripts: nothing downloaded), its own bundled
# libonnxruntime (glibc) replaced by a link to Alpine's, every other platform's files deleted. In /app/native, apart from
# the app's own node_modules (npm install there would prune it); src/ort.js finds it by EUFY_NEST_ORT_NODE. Without it the
# app runs onnxruntime-web (WebAssembly) as before 0.28.0.
RUN set -e; \
    lib=$(apk info -v 2>/dev/null | sed -n 's/^onnxruntime-\([0-9.]*\)-r[0-9]*$/\1/p' | head -n 1); \
    [ -n "$lib" ] || { echo "no onnxruntime package in Alpine ${ALPINE}"; exit 1; }; \
    [ "${lib%.*}" = "${ORT_NODE%.*}" ] && [ "$(apk version -t "$ORT_NODE" "$lib")" != ">" ] || { \
      echo "Native onnxruntime failed: the Alpine base (node:24-alpine${ALPINE}) and onnxruntime-node must match – see docs/maintenance.md"; \
      echo "(Alpine ${ALPINE} has onnxruntime ${lib}, ORT_NODE is ${ORT_NODE}: the same major.minor, the binding never newer)"; exit 1; }; \
    case "$TARGETARCH" in amd64) a=x64 ;; arm64) a=arm64 ;; *) echo "no onnxruntime-node for $TARGETARCH"; exit 1 ;; esac; \
    mkdir -p /app/native && cd /app/native && echo '{"private": true}' > package.json; \
    npm install --no-audit --no-fund --ignore-scripts "onnxruntime-node@${ORT_NODE}" && npm cache clean --force; \
    b=node_modules/onnxruntime-node/bin/napi-v6; \
    find "$b" -mindepth 1 -maxdepth 1 ! -name linux -exec rm -rf {} +; \
    find "$b/linux" -mindepth 1 -maxdepth 1 ! -name "$a" -exec rm -rf {} +; \
    rm -f "$b/linux/$a"/libonnxruntime.so*; ln -s /usr/lib/libonnxruntime.so.1 "$b/linux/$a/libonnxruntime.so.1"; \
    [ -f "$b/linux/$a/onnxruntime_binding.node" ]; \
    # the arm64 binding is linked against glibc's loader name (ld-linux-aarch64.so.1, the x64 one isn't): musl's loader
    # under that name, as Alpine's gcompat does (0.28.0's build failed on it)
    if [ "$TARGETARCH" = arm64 ] && [ ! -e /lib/ld-linux-aarch64.so.1 ]; then ln -s ld-musl-aarch64.so.1 /lib/ld-linux-aarch64.so.1; fi
# The detector: NanoDet-Plus-m 416 (COCO) by RangiLyu - Apache-2.0. Its release file, checked, so a changed file never
# gets in.
ADD --checksum=sha256:59d2f166088889c902f523bf08079391993491324f0d84847e3c4016a8f7cc3d \
    https://github.com/RangiLyu/nanodet/releases/download/v1.0.0-alpha-1/nanodet-plus-m_416.onnx \
    /app/model/nanodet-plus-m_416.onnx
# The detector on Normal/Høj (x64, native onnxruntime): YOLOX-tiny 416 fp32 by Megvii - Apache-2.0. Its official release
# file (0.1.1rc0), checked. (Not the int8 one: it loses people on native x86.)
ADD --checksum=sha256:427cc366d34e27ff7a03e2899b5e3671425c262ea2291f88bb942bc1cc70b0f7 \
    https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_tiny.onnx \
    /app/model/yolox_tiny.onnx
# Built-in faces, OpenCV Zoo: YuNet 2023mar (face detection, MIT) and SFace 2021dec (face recognition, Apache-2.0)
ADD --checksum=sha256:8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4 \
    https://github.com/opencv/opencv_zoo/raw/f12e12798e8314f7c074a6656816c048dcc95b7a/models/face_detection_yunet/face_detection_yunet_2023mar.onnx \
    /app/model/face_detection_yunet_2023mar.onnx
ADD --checksum=sha256:0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79 \
    https://github.com/opencv/opencv_zoo/raw/ba91a3b91d00d76e86540d4013f944bd6b514e39/models/face_recognition_sface/face_recognition_sface_2021dec.onnx \
    /app/model/face_recognition_sface_2021dec.onnx
# Number plates: open-image-models' YOLOv9-t 384 plate detector (end-to-end, MIT; pinned by its checksum) and
# fast-plate-ocr's cct-s-v2-global reader (MIT)
ADD --checksum=sha256:888397b96d761c89db40bc9c305838e8652660f5e282c2cadebbe8d2951a77a8 \
    https://github.com/ankandrew/open-image-models/releases/download/assets/yolo-v9-t-384-license-plates-end2end.onnx \
    /app/model/yolo_v9_t_384_plates.onnx
ADD --checksum=sha256:384bbbd2cea3ef54761d3df70822ef3a349ee1a112aeafddbe0e3ba06bc6e47b \
    https://github.com/ankandrew/cnn-ocr-lp/releases/download/arg-plates/cct_s_v2_global.onnx \
    /app/model/cct_s_v2_global.onnx
# The household's animals: DINOv2-small (Meta, Apache-2.0; the int8 ONNX from onnx-community, Apache-2.0) - a picture print
ADD --checksum=sha256:c179f8f7f592449c4c1bca4cd124a7538021428c5ffb89afde9503935b197efb \
    https://huggingface.co/onnx-community/dinov2-small/resolve/8b1f705a3a7f6f062f6bdd21986c1583d3ef105d/onnx/model_quantized.onnx \
    /app/model/dinov2_small_q.onnx
# Body and clothes (re-ID): OSNet-AIN x1.0 (Kaiyang Zhou's torchreid, MIT; weights trained on MSMT17, a research-only
# dataset) - a 512-number print of a whole person, alike across cameras and light, to tell the household apart from behind
ADD --checksum=sha256:f11a8fa82c3980f13f563210ddf197346bbd8d1bd0dca364c4ad6c4e39794116 \
    https://huggingface.co/mprib/osnet-ain-x1-0-msmt17-onnx/resolve/306c3dca7875c91a7cbffe48dadc673de73fbb1b/osnet_ain_x1_0_msmt17.onnx \
    /app/model/osnet_ain_x1_0.onnx
# "Stemme" (voice.js, off by default - doorbells only): Silero VAD v6.3 (MIT; speech or not, 2 MB) and 3D-Speaker's
# CAM++ speaker model trained on VoxCeleb (Alibaba DAMO, Apache-2.0; the ONNX from sherpa-onnx's release, 28 MB) - a
# 512-number voice print. Both pinned by their checksum. The sound itself is never kept.
ADD --checksum=sha256:f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31 \
    https://github.com/snakers4/silero-vad/raw/63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01/src/silero_vad/data/silero_vad.onnx \
    /app/model/silero_vad.onnx
ADD --checksum=sha256:98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5 \
    https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx \
    /app/model/campplus_en_voxceleb.onnx
# Body and clothes, the stronger one (Normal/Høj): SigLIP2 person re-ID, int8 (made in the stage above)
COPY --from=siglip /q/siglip2_reid_int8.onnx /app/model/siglip2_reid_int8.onnx
COPY app/package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY app/src ./src
COPY app/ui ./ui
# native onnxruntime must work in the image: NanoDet (against WebAssembly), YOLOX-tiny and SigLIP2 int8, one run each -
# else the build fails with what to do (src/smoke.js)
ENV EUFY_NEST_ORT_NODE=/app/native/node_modules/onnxruntime-node
# On ARM (NanoDet on WebAssembly by default, no device to measure on yet) a failing native check only warns and takes
# the native binding out, so the add-on runs WebAssembly there as before 0.28.0; on amd64 it fails the build.
ARG TARGETARCH
RUN if [ "$TARGETARCH" = arm64 ]; then \
      node src/smoke.js /app/model || { echo "WARNING: native onnxruntime doesn't run on arm64 - this image uses WebAssembly (docs/maintenance.md)"; rm -rf /app/native; }; \
    else node src/smoke.js /app/model; fi
# the integration, put into Home Assistant by the add-on when it's missing (CI copies the repo's custom_components/eufy_nest here)
COPY integration /app/integration
ARG BUILD_VERSION=dev
ENV DATA_DIR=/data PORT=8765 BUILD_VERSION=${BUILD_VERSION} NODE_ENV=production EUFY_NEST_ADDON=1
CMD ["node", "--max-old-space-size=192", "src/main.js"]
