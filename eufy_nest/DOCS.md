# EufyNest

Eufy cameras, doorbells and HomeBase in Home Assistant. Not made by or affiliated with Eufy or Anker.

Pictures of every page, and the FAQ, are in the [README](https://github.com/Clahen86/EufyNest#readme).

## Configuration

The app's Configuration has only the **Eufy login**: e-mail, password, country, device name, and (advanced) the HomeBase's
address. Use a separate Eufy account that your HomeBase is shared with (in the Eufy app: *Settings → Device sharing*).
Your own login here would log out the Eufy app on your phone.

**Everything else is on EufyNest's own page**: *EufyNest* in Home Assistant's sidebar. It follows Home Assistant's language
(Danish or English) and its light or dark theme. The first time, a short guide asks about the Eufy connection, phones,
names and features, with suggestions from your cameras. You can run it again from Settings.

- **Cameras**: last picture, battery, sun, signal and power. Tap for live (WebRTC through Home Assistant, like the card).
  Live runs only while you look. A battery or solar camera stops after 2 minutes; a mains camera with *Always live* has no
  limit.
- **Visits**: the timeline with picture, cameras in order, people, cars, animals and clips. *Who is it?* shows the face and
  every name; *Delete clip* removes a visit's clip and picture.
- **People** and **Cars**: names, learnt pictures, saved cars. Rename, delete, look up again.
- **Settings**: plain switches. A feature turns on what it needs, and what is still needed can't be turned off (the page
  says why). Phones, what to be told about, each camera's role for home/away, *Always live* for mains cameras.
- **Camera settings** (Settings → Cameras): Eufy's last recognised person, last event, battery, temperature and signal, and
  every switch, choice and number Eufy has for that model. The HomeBase has its volumes, *Reboot* and *Stop alarm*. The same
  settings are entities in Home Assistant. Values are what Eufy sends – nothing is polled.
- **Status**: the connection, the app's processor, memory and disk use, recent problems, what's missing, and *Delete all
  clips*.

The settings are kept in the app (`/data/settings.json`) and mirrored both ways with the integration. Its *Configure* links
to the page; the old form is under *Advanced* and changes the same values. The page is only reachable through Home
Assistant.

### Install the integration

With **Install the integration** on (the default), the app puts the integration into `custom_components/eufy_nest` when
it's missing and keeps that copy up to date. Restart Home Assistant when it says so. It only changes a copy it made itself
(marked by `.installed_by_addon`); a copy from HACS is never touched. Turn the option off to manage it yourself.

### Log level

*Log level: debug* (on the page under *Settings → Advanced*, or in the Configuration) also logs why things happened: live
viewers coming and going, the camera's start and stop, the first video, and why a clip wasn't matched. Normally *info*.

## What it stores

The last picture of each camera. With clips on, also the clips and each visit's picture, for the hours you choose and never
over the size cap. Faces are kept only for people you named: their prints (`faceprints.json`, 128 numbers each) and a
small 96-pixel picture of each taught face (`faces/`), shown under People where one can be deleted. Number plates only for cars you save. Unknown faces and plates are never written anywhere.

**GDPR**: recognising faces and cars of people who don't live with you is processing personal data. Point face recognition
at your own door and garden. Each camera has its own *Face recognition* switch: turn it off for cameras that see the
pavement, the road or the neighbours.

## Faces

- **Eufy's own names**, when Eufy puts one on a person event.
- **Built-in**: YuNet finds the face, SFace turns it into a print and compares it with the people you taught. 0.40 or more
  is the same person; just under it counts as "maybe". (Before 0.24 SFace got its picture on the wrong scale and faces
  looked too alike; the faces you taught are made again from their small pictures by themselves after the update – one
  without a usable picture is kept but not used, so teach that person once more.) Faces under 60 pixels are skipped. At night, when the
  person detection finds nobody in a dark clip, the face is looked for in the clip's own frames.
  A person's score is the average of their two best pictures (the same picture taught twice counts once). A name is only
  sure when the face is clear (YuNet's face score 0.85 or more) and the person has at least two different pictures; else
  it is "maybe". A face that isn't clear (score under 0.85, or a weak SFace print) is never learnt: the visit still gets
  the name. Learning uses the face cut from the full-size frame, and keeps a 160 px picture of it. With one person on the
  visit, a sure name from the body (SigLIP2) that says someone else turns the face's name into "maybe".
- **CompreFace** (optional): connect it under *Settings → Advanced*. It needs 2–4 GB of memory; the built-in engine is
  usually enough.

**Teaching**: a visit with an unknown or "maybe" face (and a face really found) gets three buttons on its notification: the
most likely name, **Vælg…** and **Ukendt**. A name teaches the face and the notification says "Lært: Mor ✓". **Vælg…** opens
the page at that visit with every name and *Ny person…*. **Ukendt** only removes the notification. If no face can be found,
the notification says so. About five pictures, one of them at night, is a good start. Blurred night faces can look alike,
so check the first results.

## Number plates

Off by default (needs detection). A car's best frames are read in the app. A new plate gets **one** notification: save it
under a name, or *Nej tak* (then it's forgotten at once and not asked again for 24 hours). A saved car is looked up once in
Home Assistant's country: Denmark (MotorAPI.dk), the Netherlands (RDW, no key), Norway (Statens vegvesen) and the UK (DVLA).
Put your key in the settings.

## Home and away

Off by default. Each camera gets a role: watches the door, watches outside (towards it = arriving), watches outside (towards
it = leaving), or not used. A visit's direction comes from the order of the cameras, from the person growing or shrinking on
one camera, or from a ring. Only known people get a tracker. A "maybe" or an unclear direction never changes anyone's state,
and away is set only after a seen leaving. Someone who leaves by a door without a camera isn't seen.

## Frigate

Not needed: EufyNest does detection, faces and plates itself. If you run Frigate, turn on *Share the cameras with Frigate*.
A small RTSP server (MediaMTX) then runs on port **8554**, always with a login (shown once in the log, and in the config).

- **Mains cameras** with *Always live*: live on `rtsp://<home assistant>:8554/<camera>`.
- **Battery and solar cameras**: never live. After each visit its clip is played once on the camera's path, typically 20–40
  seconds after the event. Between visits Frigate shows the camera as offline; that is expected.

*Settings → Advanced → Frigate* shows the config per camera. If Frigate's port 5000 answers, *Add to Frigate automatically*
shows the change, asks once more, keeps the old config in `/data/frigate_backups` and offers *Undo*. Otherwise copy it
into Frigate's config.yml. `eufy_nest.frigate_config` gives the same YAML in Home Assistant.

## Licences

- Detection: **NanoDet-Plus-m 416** (RangiLyu, Apache-2.0) on Let and on ARM, **YOLOX-tiny 416** (Megvii, Apache-2.0) on
  Normal/High on x64. Run with **onnxruntime** (MIT): Alpine's native library through **onnxruntime-node**, or
  **onnxruntime-web** (WebAssembly) when native can't load.
- Faces: **YuNet** (MIT) and **SFace** (Apache-2.0), from OpenCV Zoo.
- Body and clothes: **SigLIP2 person re-ID** (occurra/person_reid_siglip2_naflex_512d, Apache-2.0; made int8 at build) on Normal/Høj,
  **OSNet-AIN x1.0** (Kaiyang Zhou's torchreid, MIT; ONNX by mprib/osnet-ain-x1-0-msmt17-onnx) on Let. A household layer learns
  from visits with a sure name.
- Animals: **DINOv2-small** (Meta, Apache-2.0).
- Voice ("Stemme", off by default, doorbells only): **Silero VAD v6.3** (Silero Team, MIT) finds the speech and
  **3D-Speaker CAM++** (Alibaba DAMO Academy, Apache-2.0; trained on VoxCeleb; ONNX from k2-fsa/sherpa-onnx) makes a voice
  print. The sound is never stored - only the prints.
- Number plates: **YOLOv9-t 384 plate detector** (open-image-models, MIT) and **fast-plate-ocr cct-s-v2-global** (MIT).
- Live on the page: **hls.js** (Apache-2.0), only for a camera without WebRTC.
- RTSP for Frigate: **MediaMTX** (MIT).
- Every model and binary is pinned and checked by its SHA-256 when the image is built. No AGPL models are used.
