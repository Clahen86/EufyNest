# EufyNest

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
- **Every Eufy setting** for your model as entities and on the page: Eufy's recognised person, battery details, motion /
  person / pet / vehicle detection, status LED, night vision, power mode, video quality, volumes, HomeBase reboot.
- **Detection**: person, car and animal on each clip – fewer false alarms from leaves and shadows.
- **Faces**: Eufy's own names, EufyNest's built-in recognition, and CompreFace if you run it. You teach a face with one tap
  on the notification.
- **Number plates**: a new car asks once whether to save it. Saved cars are looked up for make and model (DK, NL, NO, UK).
- **Home and away from the cameras**: which way known people pass the cameras.
- **Mains cameras always live**, and a battery camera's live only while you watch.
- **Frigate** (optional): the cameras shared over RTSP. Mains cameras are live, battery cameras send their clip after each
  visit.
- **EufyNest's own page** in Home Assistant's sidebar, in Danish and English, with a first-run guide.
- **Dashboard cards**: one camera with live, or a grid of all cameras.

### Faces, number plates and who is home – switched on in one place

Turning on faces or number plates turns on what they need (clips and detection) by itself.

![What the app does: clips, detection, faces, number plates, who is home](docs/page-features.png)

### Your household

The household's names, how many pictures each has taught, and a nudge when a night picture would help.

![People](docs/page-people.png)

### Notifications

Pick the phones and what is worth a notification. A visit by someone who lives here can be left out.

![Settings](docs/page-settings.png)

### Frigate and CompreFace – optional

EufyNest recognises people, cars, animals and faces itself. If you run Frigate or CompreFace, a guide connects them – and
says honestly when you don't need them.

![Advanced: share the cameras with Frigate](docs/page-advanced.png)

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

Add a card: *Edit dashboard → Add card* → *EufyNest – one camera* or *EufyNest – all cameras*.

## Privacy

- **What is stored**: the last picture of each camera. With clips on, also the clips and each visit's picture, for the hours
  you choose and never over the size cap. You can delete a visit's clip, or all clips, on the page.
- **Faces**: only people you name are kept, as **prints** (128 numbers each), plus a small 96-pixel picture of each taught
  face so you can see and delete what was learnt (under People). An unknown face is never kept. Deleting a person deletes
  their prints and pictures.
- **Number plates**: only the cars you save are kept. An unknown plate stays in memory only. It is never written to disk,
  a log or Home Assistant's database.
- **GDPR**: recognising the faces and cars of people who don't live with you is processing personal data. Point face
  recognition at your own door and garden only. Each camera has its own *Face recognition* switch: turn it off for cameras
  that see the pavement, the road or the neighbours.

## Performance

- Work happens **only after an event**, never all the time. A battery camera is never woken for it.
- Detection runs at the lowest priority, on at most 8 small frames per clip (480×270, one a second). It is skipped when the
  machine is busy.
- On the test machine: about 130 ms a frame for detection, 120 ms a face, and 300 ms a frame for plates.
- The models are small and run in the app (onnxruntime in WebAssembly). Licences are in [DOCS.md](eufy_nest/DOCS.md).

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
