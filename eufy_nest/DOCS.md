# EufyNest

Eufy cameras, doorbells and HomeBase in Home Assistant. Not made by or affiliated with Eufy or Anker.

## Configuration

The app's Configuration has only the **Eufy login**: e-mail, password, country, device name, and (advanced) the HomeBase's
address. Best a separate Eufy account that your HomeBase is shared with (in the Eufy app: *Settings → Device sharing*) -
your own login here would log out the Eufy app on your phone.

**Everything else is set on EufyNest's own page** – *EufyNest* in Home Assistant's sidebar (also *Open web UI* on the app,
and a link under *Devices & services → EufyNest → Configure*). It is made for a phone, follows Home Assistant's language
(Danish or English) and its light or dark theme:

- **Kameraer / Cameras** – each camera's last picture, battery, sun, signal and power. Tap for live (WebRTC through Home
  Assistant, like the card): only while you look; a battery or solar camera stops after 2 minutes, a mains camera with
  *Always live* has no limit. Opened outside Home Assistant, live isn't possible on the page – open it from the card.
- **Besøg / Visits** – the timeline: picture, cameras in order, people, cars, animals, the clips. Filter by people, cars,
  animals or rang. An unknown or "maybe" person with a face found has
  *Who is it?*: the face and every name as big buttons, plus *New person…*. Each visit has *Delete clip* (the face prints
  taught from it are kept).
- **Personer / People** – the household's names, how many pictures are learnt by day and at night, rename and delete.
- **Biler / Cars** – saved cars with make, model and colour: rename, delete, look up again.
- **Indstillinger / Settings** – plain switches with one line each. What a feature needs is turned on with it (faces,
  plates and home/away need detection, detection needs the clips), and what is still needed can't be turned off – the page
  says by what. Phones and what to be told about; each camera's role for home/away (guessed: a doorbell watches the door);
  *Always live* for mains cameras.
- **Status** – *Delete all clips* (shows the space it frees; what was learnt about faces is kept), the connection, the app's real use of processor, memory and disk, the clips' space, recent problems in
  plain words, and what is missing ("Pick a phone …").

The first time, a short guide asks four things (the Eufy connection or its code, phones, names, features – suggested from
your cameras: clips after motion for battery cameras, always live for mains ones). It can be run again from Settings.

The settings live in the app (`/data/settings.json`) – one place. The integration mirrors them both ways: a change on the
page reaches Home Assistant at once, and the integration's *Advanced* form (behind *Configure*) changes the same values.
An existing install keeps everything: the first time, the integration's settings are handed to the app.

The page is only reachable through Home Assistant (Supervisor's ingress, which has already checked who is logged in).

### Advanced: Frigate and CompreFace

Under *Settings → Advanced* the page finds out whether Frigate or CompreFace runs – nothing is ever installed for you; when
they're missing it explains and links to the add-on store.

- **Frigate**: shows how each camera is shared (mains: live and recorded; battery/solar: the clip replayed after each visit,
  20–40 s late). When Frigate's own port 5000 answers, *Add to Frigate automatically* shows exactly what changes, asks
  once more, keeps the old config in `/data/frigate_backups` and offers *Undo*. Otherwise: a *Copy* button and where to
  paste it (Frigate's config.yml).
- **CompreFace**: EufyNest's built-in face recognition is usually enough; CompreFace needs 2–4 GB of memory. With its admin
  login (used once, never kept) EufyNest makes an application and a recognition key in CompreFace; or paste a key yourself.
  People taught before can't be moved over (the built-in engine keeps prints, not pictures) – what you teach from then on is
  learnt in both.

### Log level

*Log level: debug* (on the page under *Settings → Advanced*, or in the app's Configuration) also logs why things happened – viewers of live coming and going, the camera's start and stop, the first video – for example why a clip wasn't matched: the
time window, how many clips the HomeBase listed and the closest one. Normally *info*.

### Install the integration

With **Install the integration** on (the default), the app puts EufyNest's integration into Home Assistant's
`custom_components/eufy_nest` when it's missing, and keeps that copy up to date when the app is updated - then restart Home
Assistant (a notification says so). For that it needs write access to Home Assistant's configuration folder
(`homeassistant_config:rw`); it touches nothing else there. It only ever changes a copy it made itself (marked by a file
`.installed_by_addon`) - a copy from HACS or put there by hand is never touched. Turn the option off to manage the
integration yourself; installing it from HACS works just as well.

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

Type your household's names once (on the page under *People*). Then a visit with an unknown face, or a "maybe", gets three
buttons on its notification – only when a face was really found (at night, when the person detection sees nobody in a dark
clip, the face is looked for in the clip's own frames): the **most likely name**, **Vælg…** and **Ukendt**. A name teaches
that visit's face (the built-in engine, and CompreFace when it's connected), and the notification changes to "Lært: Mor ✓".
**Vælg…** opens EufyNest's page at that visit: its face and every name as big buttons, plus *Ny person…* – one tap teaches.
**Ukendt** only removes the notification – nothing is taught or kept. If no face can be found, the notification says so.
Each person's tracker shows how many pictures are taught, and how many at night (by the clock, 20-07) – about five, one at
night, is a good start.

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
