# EufyNest

Eufy cameras, doorbells and HomeBase in Home Assistant. Not made by or affiliated with Eufy or Anker.

## Configuration

- **Eufy e-mail / password**: best a separate Eufy account that your HomeBase is shared with (in the Eufy app: *Settings →
  Device sharing*). Your own login here would log out the Eufy app on your phone.
- **Country**: the account's country, two letters (DK, DE, GB …).
- **Check the connection every**: how often the HomeBase is asked a small question (default 10 minutes). It never wakes a
  camera.
- **Live video at most**: live video always stops after this many seconds (default 60).
- **HomeBase address**: only if the HomeBase isn't found by itself.
- **Fetch clips after events** (off by default): after each motion, person or ring the clip the camera recorded is fetched
  from the HomeBase - no camera is woken, no live video is started for it. One at a time, in the background.
- **Keep clips**: hours before they're deleted (default 24; 0 = right after they're opened).
- **At most (MB)**: clips never take more than this; the oldest go first (default 500).
- **One visit**: events from all cameras this many seconds apart are one visit, with one notification (default 90).

- **Recognise person, car and animal** (off by default, needs *Fetch clips*): on each fetched clip a few small frames (1 a
  second, at most 8) are looked at by a small model inside the add-on. It runs at the lowest priority with one thread, is
  skipped when the CPU is busy, and stops after 20 seconds per clip. On a test machine a frame took about 130 ms, a clip
  about 1.3 s (the first one also loads the model, ~10 s). Its time is shown in Home Assistant as *Detection time*.
- **Keep the stream ready** (off by default): for cameras on mains with *Always live* on - their stream is kept running
  for others (Frigate later) and started again by itself. Never a battery or solar camera's.

**Always live** is a switch on each camera in Home Assistant. It is on by itself for cameras on mains power and off for
battery and solar cameras (solar is still a battery camera: it sleeps). What a camera runs on is what Eufy says; when that
isn't certain, it counts as battery. *Mains handling is not tested on real mains cameras yet.*

Notifications are picked in the integration: *Devices & services → EufyNest → Configure* - one notification per visit to the
phones you choose, updated as more happens.

After the first start, Home Assistant shows *EufyNest found* under *Devices & services*. A code from Eufy (e-mail) or a
picture code is typed in there, not here.

## What it stores

The last picture of each camera, and - only with clips turned on - the clips and each visit's picture, for the hours you
set and never more than the size cap.


## The detection model and its licence

- Model: **SSD MobileNet v1** (COCO), from the ONNX Model Zoo - [MIT](https://github.com/onnx/models); the original model is
  TensorFlow's, Apache-2.0. Downloaded when the add-on image is built, from a pinned commit, checked by its SHA-256.
- Runtime: **onnxruntime-web** (MIT), in WebAssembly - it runs on the add-on's Alpine image, where onnxruntime-node's
  ready-made binaries don't.
- No Ultralytics/YOLOv5/v8 (AGPL) is used.
