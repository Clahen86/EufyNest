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
  How a clip is found depends on the station: a **HomeBase 3** is asked its own database; a **HomeBase 1/2** or a
  **camera without a HomeBase** (a SoloCam, doorbell or indoor camera on its own Wi-Fi - it is its own station) is found
  through Eufy's event list and fetched from the station or the camera's own storage. EufyNest learns which way works for
  each station and shows it as the diagnostic *Clip method*. *HomeBase 1/2 and cameras without a HomeBase are untested -
  if you have one, please tell how it went (an issue with the Clip method and the add-on's log).*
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


## Built-in face recognition

With faces and detection on, the person crops of a visit (at most 3) go through two small models inside the add-on: **YuNet**
finds the face and its eyes, nose and mouth; **SFace** turns the face into a print of 128 numbers. A print is compared with
the prints of the people you taught (cosine similarity; SFace's own guidance is 0.363 for the same person - adjustable in the
options, and a band just under it is "maybe"). Faces smaller than 60 pixels (far away, blurred at night) are skipped.

Only the prints of people you named are kept, in the add-on's own folder (`faceprints.json`) - never a picture, and an
unknown face's print is never kept. `eufy_nest.forget_face` deletes a person's prints. On a test machine a face took
about 120 ms (the first one ~1 s, loading the model); the same person on two frames of a night clip came out 0.95 alike.
Note: blurred night faces can look alike - another person may score high too - so check the first results and raise the
threshold if a stranger is taken for someone.

## Number plates

Off by default (*Configure → Number plates*; needs detection). When the detection finds a car, its best frame and the ones
next to it are read at full size: a text detector finds text in the car, a plate reader reads the plate-shaped bits, and the
most common read across the frames wins. On a test machine this took about 300 ms a frame.

A plate seen for the first time gets **one** notification with the picture: "Ny bil: AB 12 345 – vil du gemme den?". Tap a
household member's name (saved as "Mors bil"), **Skriv navn** to type one in the notification, or **Nej tak** - then it's
forgotten at once and not asked about again for 24 hours (that is only kept in memory).

A saved car is looked up **once**, in Home Assistant's country, and the result is kept: Denmark - MotorAPI.dk; the
Netherlands - RDW open data (no key); Norway - Statens vegvesen; the UK - DVLA's Vehicle Enquiry Service (make and colour).
Put your own key in the options (it's checked with a test call). Other countries: just the name you gave it. A saved car is
never looked up again, unless you call `eufy_nest.lookup_plate`. Your name always comes first: "Mors bil (hvid Tesla Model 3)".
`eufy_nest.rename_plate` and `eufy_nest.forget_plate` change or delete a saved car.

**Privacy.** A number plate is personal data under the GDPR. EufyNest keeps only the plates you save. An unknown plate's text
stays in memory - it is never written to disk, a log or an entity's attributes (Home Assistant writes those to its
database). It does appear in the one notification that asks you.

## Frigate

Not needed - EufyNest does detection, faces and plates itself. If you run Frigate, turn on **RTSP for Frigate** in the
add-on's configuration. A small RTSP server (MediaMTX, MIT) then runs on port **8554**, always with a login: the reader's
user and password are made once, shown in the add-on's log the first time, and are in the Frigate config below.

- **Mains cameras** with *Always live* and *Keep the stream ready*: `rtsp://<home assistant>:8554/<camera>` is their live
  stream, always (from the camera's own RTSP, or EufyNest's stream).
- **Battery and solar cameras**: never live for Frigate (that would empty them). After each visit, its clip is played once,
  in real time, on the camera's path - so Frigate sees the whole event from its start, typically 20-40 seconds after it began (the clip is fetched once the camera has stopped recording; a shorter clip length in the Eufy app makes it sooner). EufyNest's
  visit keeps the real time. Between visits the path is empty: Frigate shows the camera as offline and retries - that is
  expected. The config below retries only every 60 seconds and leaves Frigate's own recording off for these cameras
  (EufyNest keeps the clips), so the log stays quiet.

Call **`eufy_nest.frigate_config`** (Developer tools → Actions, "return response") for ready YAML - the `go2rtc` streams and
`cameras` - and copy it into Frigate's config. It looks like:

```yaml
go2rtc:
  streams:
    fordor:
      - rtsp://frigate:<password>@homeassistant.local:8554/fordor
cameras:
  fordor:
    ffmpeg:
      retry_interval: 60
      inputs:
        - path: rtsp://127.0.0.1:8554/fordor
          input_args: preset-rtsp-restream
          roles: [detect, record]
    detect:
      enabled: true
    record:
      enabled: false
```

With **Use Frigate's findings** on (the integration's options; Frigate must send its events over MQTT), Frigate's labels,
faces (sub labels) and plates for these cameras join EufyNest's visit beside its own - the most confident wins.

## The detection model and its licence

- Model: **SSD MobileNet v1** (COCO), from the ONNX Model Zoo - [MIT](https://github.com/onnx/models); the original model is
  TensorFlow's, Apache-2.0. Downloaded when the add-on image is built, from a pinned commit, checked by its SHA-256.
- Runtime: **onnxruntime-web** (MIT), in WebAssembly - it runs on the add-on's Alpine image, where onnxruntime-node's
  ready-made binaries don't.
- Faces: **YuNet 2023mar** (face detection, [MIT](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet))
  and **SFace 2021dec** (face recognition, [Apache-2.0](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface)),
  both from OpenCV Zoo - pinned to a commit and checked by SHA-256 when the image is built.
- Number plates: **PP-OCRv5 mobile det** (PaddleOCR, Apache-2.0; the ONNX from [RapidOCR](https://www.modelscope.cn/models/RapidAI/RapidOCR),
  Apache-2.0, v3.4.0) and **fast-plate-ocr cct-s-v2-global** ([fast-plate-ocr](https://github.com/ankandrew/fast-plate-ocr), MIT;
  the model file is published in the author's `cnn-ocr-lp` releases). Both pinned and checked by SHA-256.
- Frigate's RTSP server: **MediaMTX v1.23.0** ([MIT](https://github.com/bluenviron/mediamtx)), the release for the
  machine, checked by SHA-256 when the image is built.
- No Ultralytics/YOLOv5/v8 (AGPL) and no open-image-models plate detector (its weights' licence is unclear) is used.


## Faces

Off by default. Turned on in the integration (*Devices & services → EufyNest → Configure → Face recognition*), it uses:

- **Eufy's own face recognition** - the names you taught the HomeBase in the Eufy app, when Eufy puts one on a person event.
- **CompreFace** (optional, self-hosted): give its address and recognition key there - they are checked with a test call.
  With detection on, the person in a visit's best frames is cropped (the upper part, where the face is) and sent to it - at
  most 3 crops per visit. A name counts above the similarity threshold (default 0.85); just under it, it shows as "maybe".
  To teach it someone, call `eufy_nest.teach_face` with the visit's id (it's in the *Visit* event) and the name.

**Privacy - please read.** Recognising faces of people who don't live in your home is processing personal data under the
GDPR. Only point face recognition at your own door and garden, and turn it off on any camera that sees the pavement, the
road or the neighbours: each camera has its own switch, *Face recognition*. Unknown faces are never kept or sent anywhere
but the CompreFace you set up, and every face crop is deleted together with its clip (*Keep clips*).


## Teaching faces from the notification

Type your household's names once (*Configure → The household's names*, or pick Home Assistant's people). Then a visit with
an unknown face, or a "maybe", gets buttons on its notification: **Det er <navn>** and **Ukendt**. A name teaches that
visit's best face to CompreFace, and the notification changes to "Lært: Mor ✓". **Ukendt** only removes the notification -
nothing is taught or kept. Android shows at most three buttons: with more than two names you get the two most likely and
*Andre…*, which opens EufyNest in Home Assistant (swipe the notification away there for "Ukendt"). Each person's tracker
shows how many pictures are taught, and how many at night (by the clock, 20-07) - about five, one at night, is a good start.
Needs faces on and CompreFace set up.

## Home and away (from the cameras only)

Off by default. Turned on under *Configure → Home/away*, you say for each camera what it sees:

- **Watches the door** - someone coming towards it is arriving.
- **Watches outside, towards = arriving** - e.g. a camera looking out at the drive from the house.
- **Watches outside, towards = leaving** - e.g. a camera at the gate looking at the house.
- **Not used**.

A visit's direction comes from the order of the cameras (outside, then the door: arriving; the door, then outside:
leaving), from one camera seeing the person get larger or smaller across the clip (needs detection), or from a ring
(arriving). Only known people (a sure name from Eufy or CompreFace) get a tracker - it is made by itself the first time
they are seen, and you can add it to a Home Assistant person under *Settings → People*.

It is careful on purpose: a "maybe" name or an unclear direction never changes anyone's state (it is shown as
*uncertain* in the attributes), and away is only set after a seen leaving - never by a timeout. **Someone who leaves by a
door without a camera isn't seen**: their state stays "home" until a camera sees them again.
