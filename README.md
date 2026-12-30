# EufyNest

![EufyNest](eufy_nest/logo.png)

<a href="https://ko-fi.com/clahen86"><img src="https://storage.ko-fi.com/cdn/kofi3.png?v=6" height="64" alt="Buy me a coffee at ko-fi.com"></a>

**Eufy cameras, doorbells and HomeBase in Home Assistant – local, light on the batteries, and one notification per visit.**

![EufyNest's page: the cameras](docs/page-cameras.png)

**Not made by, endorsed by or affiliated with Eufy or Anker.** "Eufy" is their trademark, used only to say what it works with.

## Why EufyNest

- **A connection that keeps itself alive.** EufyNest checks the HomeBase every 10 minutes and reconnects by itself when it
  stops answering. You see it as a status, and get one repair message if a HomeBase stays away.
- **Battery friendly.** A battery or solar camera is never woken for a picture or a clip: the clip is fetched from the
  HomeBase, where the camera already recorded it. Live video runs only while someone watches, and at most 2 minutes.
- **Everything local.** Detection, faces and number plates run inside the app on your own machine. Nothing is sent to a
  cloud except Eufy's own login.
- **One notification per visit.** Someone walking up the drive and ringing is one visit with the cameras in order
  ("Driveway, then Front door"). The notification is updated as more happens, not sent again.

## What it does

- **Cameras, doorbells and HomeBase**: pictures, live video, motion, person, ring, battery, charging, signal, and guard mode
  as an alarm panel.
- **Clips after events**: fetched from the HomeBase (HomeBase 3 tested), kept for the hours you choose, with a size cap.
- **Every Eufy setting** for your model as entities and on the page.
- **Detection**: person, car and animal on each clip – fewer false alarms from leaves and shadows.
- **Faces**: Eufy's own names, EufyNest's built-in recognition, and CompreFace if you run it. Teach a face with one tap.
- **Cars**: saved cars by name, with make, model and the next inspection.
- **Your own animals**, **packages**, **doorbell quick replies**, **when the post comes** and **who drove the car**.
- **Ask Assist** who was at the door.
- **EufyNest's own page** in Home Assistant's sidebar, in Danish and English, with a first-run guide.
- **Dashboard cards and sensors** for your own dashboards.

### Visits, by day

Every visit is one row: when, who, which cameras, in order. Rows are grouped by day, and the filters show only the unknown
ones, people, cars, animals or rings.

![Visits, grouped by day](docs/page-visits.png)

### The visit sheet

Tap a visit for one player and a button per camera. A visit seen by two or more cameras also gets **Whole visit**: all its
clips as one video, in time order. Below the player: who it was, and the buttons to name or correct them.

![A visit: one player, who it was, and what you can do](docs/page-visit.png)

### Several people, a face per name

Two people at the door each get their own face. Every name shows a small picture of the face it belongs to, so you can see
who is who. Tap a face to name it or say **Not Bo?**. **Add person** puts someone on the visit who wasn't caught on camera –
with a face, or just their name.

### Search

Type what you look for: a name, a car's name or colour ("white car"), a camera, **today**, **yesterday**, **this week**,
**animal**, **package**, **unknown** or **rang**. Every word must match, and the results stay grouped by day. Danish works too.

![Search: "yesterday car"](docs/page-search.png)

### Each person's day

Under People, tap a person to see their day: "Home 15:40 · Front door", "Out 18:20", "Seen 21:00 · Back garden". Today or
yesterday, from their visits and – with *Who is home* on – their comings and goings. Tap a line to open the visit.

![A person's day](docs/page-person-day.png)

### Cars

A new car asks once whether to save it. Saved cars are looked up for make, model, fuel, power and weight, and the next
inspection, with a warning 60 days before (Denmark, the Netherlands, Norway and the UK).

- **Correct plate**: a plate read wrong is fixed, and the misread is remembered, so it counts as that car next time.
- **Add car**: type a plate and a name yourself.
- **Who drove**: when a saved car leaves, the person seen with it is noted – "Bo drove the family car at 08:12".

![A saved car](docs/page-car.png)

### Packages

With a camera that has Eufy's package detection: a notification when a package is delivered, when it's taken by someone
you don't know, and one reminder if it's still there (never at night).

### Doorbell quick replies

When someone rings, the notification gets up to 3 buttons with the doorbell's own quick replies. Tap one and the doorbell
says it. Pick which ones under *Settings → Notifications*. Eufy's built-in replies are English audio – record your own under
*Quick replies* in the Eufy app and they show up here.

![Quick replies](docs/page-quick-replies.png)

### Your animals

Tap an animal on a visit, give it a name and say cat or dog. Next time the visit says **Felix** instead of *Animal*. An
*Animals* section under People shows them. An unknown animal can notify you – off by default.

### Who it was: all the clues together

A face is the surest clue and always wins. When there is no clear face, EufyNest weighs the other clues together:
height, clothes seen earlier the same day, habits (which camera, what time), the car that just arrived, and who is already
home. With **body and clothes** (re-ID) it also knows the same person from behind.

- It never makes a sure name from these clues alone – only **probably Bo**, with the reasons ("clothes, height").
- Several people never get the same name.
- **Not Bo?** takes back everything that visit taught.
- **Eufy's names land on the right face.** Eufy only says who was there, not which face. EufyNest matches Eufy's picture to
  the faces in the clip. If that isn't clear, it says "Eufy: Bo – which face?" instead of guessing.

### Recognition: Light, Normal or High

One setting decides how hard EufyNest works. It picks the level your machine can carry by itself and marks it
**recommended**. You can always pick another.

| | Light | Normal | High |
|---|---|---|---|
| For | Raspberry Pi 4, HA Green | an ordinary mini PC | a strong machine (Intel i5/Ryzen 5 and up) |
| Detector | NanoDet | YOLOX-tiny on x64 (NanoDet on ARM) | YOLOX-tiny on x64 (NanoDet on ARM) |
| Frames read per clip | 17, spread over the clip | 2 a second, at most 40 | 2 a second, at most 60 |
| Faces | yes | yes | yes, more frames searched – the clearest kept |
| Body and clothes (re-ID) | OSNet | OSNet, plus SigLIP2 for who it looks like | SigLIP2 also to count and compare the people in a clip |
| Time per clip (Intel i5) | about 1 s | 1–3 s | 1–3 s, a few more on long clips |

Under **Advanced** you can turn each part on or off. The level then reads *Custom*. Nothing you taught is lost when you
change level. When the machine is busy, the heavy parts are skipped for that visit.

![Recognition: Light, Normal or High, and Advanced](docs/page-recognition.png)

### Several people, no face: who is who

When several people are seen and no face is clear, the picture gets a coloured frame round each person. The notification
asks **Who is in the red frame?**, then the blue one, and so on. The visit page has **Who is who?** with a name per colour.
Each name then learns its own person's height, clothes and body.

### Ask Assist

- "Who was at the door today?"
- "When did Bo come home?"
- "Has the post been?"
- "Is anyone at the door?"

In Danish too: "Hvem var ved døren i dag?", "Hvornår kom Bo hjem?", "Har postbudet været her?", "Er der nogen ved døren?"

### When the post comes

After 5 deliveries EufyNest knows when the post usually comes – "between 11 and 12" – by weekday when it can. You see it
on the Visits page, in a sensor and in Assist.

### The dashboard card

*Edit dashboard → Add card → EufyNest.* It uses only Home Assistant's own sensors, so it works through Nabu Casa too.

- `view: full` (the default): the latest visits with faces, who is home, and a live button per camera.
- `view: strip`: one line about the last visit, only while it's under an hour old – yellow when someone is unknown.

```yaml
type: custom:eufynest-card
view: strip
```

![The EufyNest card: strip and full](docs/card.png)

The camera cards are still there: *EufyNest – one camera* and *EufyNest – all cameras*.

### Sensors

- `sensor.eufynest_last_visit`: the time of the last visit, with who, unknown, cameras, kinds, saved cars, a picture and a
  link to the visit.
- `sensor.eufynest_visits`: the last 10 visits, and who is home.
- `sensor.eufynest_post_expected`: when the post usually comes ("11-12").
- `sensor.eufynest_last_driver`: who last drove a saved car, which car and when.

### Frigate and CompreFace – optional

EufyNest recognises people, cars, animals and faces itself. If you run Frigate or CompreFace, a guide connects them – and
says honestly when you don't need them.

![The Frigate guide](docs/page-frigate.png)

![The CompreFace guide](docs/page-compreface.png)

### A guide the first time

![The first-run guide](docs/page-guide.png)

### Status

The connection to Eufy and the HomeBase, and what the app itself uses.

![Status: the connection and what the app uses](docs/page-status.png)

## Install

1. Add this repository to Home Assistant's app store: *Settings → Apps → App store → ⋮ → Repositories* →
   `https://github.com/Clahen86/EufyNest`
2. Install **EufyNest**, fill in the Eufy login under *Configuration* and start it.
   Use a **separate Eufy account** that your HomeBase is shared with (see the FAQ).
3. The integration: the app puts it into Home Assistant by itself – **restart Home Assistant** when it says so. Or install
   **EufyNest** from HACS; both work, and the app never touches a copy from HACS.
4. *Devices & services* shows **EufyNest found**. If Eufy asks for a code (sent by e-mail), the form asks for it.
5. Open **EufyNest** in the sidebar. A short guide asks four things, with suggestions from your cameras: the Eufy connection,
   which phones get notifications, the household's names, and what to turn on.

Add a card: *Edit dashboard → Add card* → *EufyNest*, *EufyNest – one camera* or *EufyNest – all cameras*.

## Privacy

- **What is stored**: the last picture of each camera. With clips on, also the clips and each visit's picture, for the hours
  you choose and never over the size cap. You can delete a visit's clip, or all clips, on the page.
- **Faces**: only people you name are kept, as **prints** (128 numbers each), plus a small 96-pixel picture of each taught
  face so you can see and delete what was learnt. **An unknown face is never kept.** Deleting a person deletes their prints
  and pictures.
- **Eufy's picture** of a person it named is used in memory only, to find the right face, and deleted at once.
- **Number plates**: only the cars you save are kept. **An unknown plate is never kept** – not on disk, in a log or in Home
  Assistant's database. The car's VIN is never kept or shown.
- **Animals**: only the animals you name are kept (a print and a small picture each).
- **Body and clothes**: only numbers about how a named person looks – no pictures.
- **GDPR**: recognising the faces and cars of people who don't live with you is processing personal data. Point face
  recognition at your own door and garden only. Each camera has its own *Face recognition* switch: turn it off for cameras
  that see the pavement, the road or the neighbours.

## Performance

- Work happens **only after an event**, never all the time. A battery camera is never woken for it.
- Detection runs at the lowest priority on frames spread over the whole clip (see the table above, 416 px), plus its
  last moment. Light uses one core, Normal and High two. It is skipped when the machine is busy.
- On the test machine (Intel i5, native engine): about 45–50 ms a frame for detection with either detector, 60 ms a
  face, and 250 ms a frame for plates. A whole clip is usually read in 1–3 seconds.
- **Body and clothes**: OSNet is a few ms a person; SigLIP2 (Normal and High) about a second a person.
- The page shows what it measured on your machine under Settings → Recognition → Advanced. Heavy parts are skipped and
  logged when the machine is busy.
- **Animals**: about 0.4 s per animal.
- The models are small and run in the app (native onnxruntime, WebAssembly as a fallback). Licences are in [DOCS.md](eufy_nest/DOCS.md).

## Supported hardware

- **Tested**: HomeBase 3 (T8030), the T8173 camera and the T8224 doorbell.
- **Should work, untested**: HomeBase 1 and 2, cameras without a HomeBase, and mains cameras. **Testers wanted** – please
  open an issue with what works and what doesn't.

## FAQ

**Why a separate Eufy account?**
Eufy allows one login at a time. Your own account here would log out the Eufy app on your phone. Make a second account and
share the HomeBase with it: in the Eufy app, *Settings → Device sharing*.

**Why does live take a while?**
A battery camera is asleep and needs about 10 seconds to wake and send its first picture. Mains cameras start at once.

**Why does the clip come after the notification?**
The camera finishes recording first, then the clip is fetched from the HomeBase. It usually arrives 20–40 seconds after the
event, and the notification is updated when it does. A shorter clip length in the Eufy app makes it sooner.

**Can I run it next to another Eufy integration?**
Yes, while you try it, as long as it uses the separate account.

---

**Not made by, endorsed by or affiliated with Eufy or Anker.** "Eufy" and "Anker" are their trademarks, used only to say what
this works with.
