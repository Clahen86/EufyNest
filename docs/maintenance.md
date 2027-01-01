# Maintenance: native onnxruntime

Since 0.28.0 the add-on runs its models on **native onnxruntime**. That is 2–7× faster than the WebAssembly runtime it used
before, and it is what makes YOLOX-tiny usable on Normal and High. This page covers keeping it working.

## How it fits together

- The add-on image is `node:24-alpine<ALPINE>`, which uses musl. The official `onnxruntime-node` package ships a
  `libonnxruntime.so` built for glibc, and that library does not load on musl. `gcompat` doesn't fix this: symbols such
  as `fcntl64`, `fopen64` and `__xstat64` are missing.
- So the image takes the **library** from Alpine (`apk add onnxruntime`, community repo, built for musl) and only the
  **binding** (`onnxruntime_binding.node`) from npm. It runs `npm install onnxruntime-node@<ORT_NODE> --ignore-scripts`
  in `/app/native`, replaces the bundled `libonnxruntime.so.1` with a link to `/usr/lib/libonnxruntime.so.1` and deletes
  the other platforms' binaries.
- The binding must have the **same major.minor** as Alpine's library and must **never be newer** than it, because a
  binding can call API functions that an older library doesn't have. The Dockerfile checks this before it installs
  anything.
- `src/ort.js` is the only place that opens models. It tries native first and falls back to `onnxruntime-web` (see
  below).
- `src/smoke.js` runs at the end of the image build. It loads native onnxruntime, runs NanoDet natively and on WebAssembly
  and compares the outputs, runs YOLOX-tiny, and compares SigLIP2 int8 prints from both runtimes. If any of that fails,
  the build fails with:

  ```
  Native onnxruntime failed: the Alpine base (node:24-alpineX.Y) and onnxruntime-node must match – see docs/maintenance.md
  ```

## Bumping Alpine and onnxruntime-node (always together)

The two pins sit next to each other at the top of `eufy_nest/Dockerfile`:

```dockerfile
ARG ALPINE=3.25
ARG ORT_NODE=1.30.0
```

1. Find the onnxruntime version in the new Alpine release. Open
   <https://pkgs.alpinelinux.org/packages?name=onnxruntime&branch=v3.NN> and check that **both x86_64 and aarch64** are
   listed. The package is in `community`.
2. Check that the image tag exists: `node:24-alpine3.NN` on Docker Hub.
3. Find the onnxruntime-node release for that version: `npm view onnxruntime-node versions`. Pick the highest
   **non-dev** release with the same major.minor that is not newer than Alpine's. For example, Alpine `1.30.0-r0` pairs
   with `onnxruntime-node@1.30.0`, and Alpine `1.32.1` pairs with `1.32.0` or `1.32.1`.
4. Change both lines in the Dockerfile, and change `build.yaml` (`build_from`, both archs) to the same
   `node:24-alpine3.NN`.
5. Leave `onnxruntime-web` (in `app/package.json`) alone, or bump it on its own. It doesn't have to match.
6. Verify:
   - Run the tests: `cd eufy_nest/app && npm test`, plus `pytest -q` from the repository root.
   - Run the CI workflow by hand (*Actions → CI → Run workflow*). This builds both images (amd64 natively, arm64 under QEMU)
     without pushing them. The build log shows the smoke lines:
     ```
     smoke: onnxruntime-node 1.30.0 loaded (native)
     smoke: NanoDet native 46 ms, WebAssembly 145 ms, largest difference 1.4e-4
     smoke: YOLOX-tiny native 49 ms, 0 boxes on the test frame
     smoke: SigLIP2 int8 native ~ WebAssembly: cosine 0.9991
     smoke: ok
     ```
   - After installing, the add-on log should show `detection: native onnxruntime 1.30.0` and
     `detection: object detector YOLOX-tiny 416 (native, 2 threads)` on Normal/High on x64.
7. Tag only when that build is green. A tag build that fails the smoke check pushes no image, so nobody gets a broken one.

If the new Alpine release doesn't have onnxruntime yet, or doesn't have it for one arch, **stay on the old Alpine**.
Don't move the base without the library.

### Trying it without Docker (an Alpine machine)

```sh
# Alpine's library and its dependencies, unpacked into a folder (no root needed)
mkdir -p apk root && cd apk
wget https://dl-cdn.alpinelinux.org/alpine/v3.NN/community/x86_64/onnxruntime-<ver>.apk   # + abseil-cpp-*, protobuf, libprotobuf-lite, re2 from main/community
for f in *.apk; do tar -xzf "$f" -C ../root; done; cd ..
npm install --no-save --ignore-scripts onnxruntime-node@<ORT_NODE>
ln -sf "$PWD/root/usr/lib/libonnxruntime.so.1" node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1
EUFY_NEST_ORT_NODE="$PWD/node_modules/onnxruntime-node" LD_LIBRARY_PATH="$PWD/root/usr/lib" node eufy_nest/app/src/smoke.js <model dir>
```

## Fallback behaviour

- **Native won't load** (missing library, mismatched binding, another platform): `ort.js` logs
  `native onnxruntime not available (<reason>) - using onnxruntime-web (WebAssembly, slower)`, and every model runs on
  WebAssembly with one thread, as before 0.28.0. YOLOX is never run on WebAssembly because it's about 3× slower there than
  NanoDet, so NanoDet is used and the log says `YOLOX-tiny not used (no native onnxruntime) - NanoDet instead`.
- **One model won't open natively**: that model alone goes to WebAssembly, with
  `model <name> won't open on native onnxruntime (...)`. If that model is YOLOX, NanoDet is used instead.
- **A model process crashes** (a signal such as SIGSEGV or SIGILL, which suggests the native library): the add-on logs
  `the model process crashed (...) - using onnxruntime-web (WebAssembly) from now on` and starts every later worker with
  WebAssembly until the add-on restarts.
- **Forcing it**: `EUFY_NEST_ORT=wasm` puts everything on WebAssembly. `EUFY_NEST_DETECTOR=nanodet|yolox` overrides the
  level's detector choice, but YOLOX still needs native.
- **Threads**: native uses 1 intra-op thread on Let and 2 on Normal/High, with one inter-op thread, sequential execution
  and `allow_spinning=0`, so idle threads don't burn CPU between frames. Each worker still runs at nice 19. WebAssembly
  always uses one thread.

## Each detector's thresholds

A score from one model doesn't mean the same as a score from another. `src/detectors.js` holds each detector's bands, and
`labels.js` and `detect.js` use the bands of whichever model read the clip. Both detectors use COCO's 80 classes.

| | NanoDet | YOLOX-tiny |
|---|---|---|
| person | 0.5 | 0.45 |
| person, low (kept only when followed) | 0.35 | 0.3 |
| animal (low: two frames, or Eufy's "pet") | 0.65 (0.5 / 0.45) | 0.55 (0.45 / 0.4) |
| cat/dog candidate for the household's own animal | 0.3 | 0.3 |
| car / bicycle / motorcycle | 0.55 | 0.55 |

YOLOX's bands were measured on the same 51 clips as NanoDet's. Its first false person frame appears at 0.40, and at 0.45
there are none. At 0.30 the noise is about what NanoDet has at 0.35, and following people across frames clears that.

## The int8-on-native caveat

onnxruntime's x86 int8 kernels (u8s8) can saturate. The int8 YOLOX-tiny files lost people on native: frame recall fell
from 84 % to 72 %, and the threshold needed for zero false persons rose from 0.35 to 0.55. So **only the fp32 YOLOX is
used**, and there is no int8 detector.

The add-on's own int8 models were checked on native against fp32 and against WebAssembly (2026-12-30, public sample
pictures):

| model | int8 native vs fp32 | int8 WebAssembly vs fp32 | native vs WebAssembly |
|---|---|---|---|
| SigLIP2 re-ID int8 (`src/quantize.js`: per-token scale, 7-bit weights) | cos 0.993–0.995 | 0.991–0.994 | 0.9965–0.998 |
| DINOv2-small int8 (onnx-community) | 0.974–0.983 | 0.976–0.984 | 0.993–0.995 |

Both are as close to fp32 on native as on WebAssembly, so both run natively. The smoke check compares SigLIP2's print on
both runtimes, and the build fails below a cosine of 0.98. If a new onnxruntime fails that check, the int8 kernels
probably changed. Either put that model on WebAssembly (`rt.create(file, { wasm: true })` in `detect-worker.js`) or stay
on the older pair. The fp32 models (NanoDet, YOLOX, YuNet, SFace, OSNet, the plate models) give the same numbers on both
runtimes.

Prints learnt on WebAssembly before 0.28.0 stay valid. Native prints differ from them by about 0.003–0.007 in cosine,
which is far below any of the matching thresholds.

## aarch64 status

- Alpine 3.25 ships onnxruntime 1.30.0 for aarch64. Unlike the x64 one, the onnxruntime-node arm64 binding is linked
  against glibc's loader name `ld-linux-aarch64.so.1` (0.28.0's arm64 build failed on it: "Error loading shared library
  ld-linux-aarch64.so.1"). The image links that name to musl's loader (`/lib/ld-musl-aarch64.so.1`), as Alpine's
  `gcompat` does.
- On arm64 the smoke check only **warns**: if native still doesn't run there, the build removes `/app/native` and the
  image runs WebAssembly, as before 0.28.0. On amd64 a failing check fails the build. The CI matrix has
  `fail-fast: false`, so one arch failing never cancels the other. Look for "WARNING: native onnxruntime doesn't run on
  arm64" in the arm64 build log to see which way it went.
- It has **not** been tried on real ARM hardware. Native speed on a Pi is unmeasured.
- YOLOX is **not** the default on aarch64. ARM boards stay on NanoDet whatever the level. NanoDet and the face, body and
  animal models still use native there when it loads, with WebAssembly as the fallback. `EUFY_NEST_DETECTOR=yolox` turns
  YOLOX on to test it.

## Voice models ("Stemme")

Two small fp32 models, only for doorbell clips and only with *Stemme* on (`src/voice.js`, run in the model process):

| model | file | licence | source (pinned by SHA-256 in the Dockerfile) |
|---|---|---|---|
| Silero VAD v6.3 | `/app/model/silero_vad.onnx` (2 MB) | MIT | snakers4/silero-vad, commit `63d4a2a7` |
| 3D-Speaker CAM++ (VoxCeleb, 16 kHz) | `/app/model/campplus_en_voxceleb.onnx` (28 MB) | Apache-2.0 | k2-fsa/sherpa-onnx release `speaker-recongition-models` |

- The front end is in JS (`voice.js` `fbank`): Kaldi's 80-bin log mel filter bank (25 ms frames, 10 ms shift, Povey
  window, pre-emphasis 0.97, DC removed, no dither), samples in -1..1 (the model's `normalize_samples=1`) and each bin's
  mean over the stretch taken off (`feature_normalize_type=global-mean`). A model with other metadata needs another
  front end.
- Silero v5 and later take 512 samples at 16 kHz with the previous window's last 64 samples in front, and a `state` of
  `[2, 1, 128]`. An older (v4) file has other inputs and won't work.
- Both give the same numbers on native onnxruntime and on WebAssembly (cosine 1.0000 on real doorbell clips,
  2027-01-01). Time per doorbell clip with speech: native ~0.1 s for the speech and ~0.03-0.25 s for the prints;
  WebAssembly about 2-4x that. A clip without 2 s of speech never opens the speaker model.
- The thresholds (`SAME` 0.5, `MATCH` 0.55 with a 0.1 margin) are set from a handful of real clips only, not measured
  against named voices. Raise `MATCH` if a voice ever lifts the wrong person.
