# EufyNest

<a href="https://ko-fi.com/clahen86"><img src="https://storage.ko-fi.com/cdn/kofi3.png?v=6" height="64" alt="Buy me a coffee at ko-fi.com"></a>

Eufy cameras, doorbells and HomeBase in Home Assistant - with a connection that keeps itself alive, and that is light on
the batteries.

**Not made by, endorsed by or affiliated with Eufy or Anker.** "Eufy" is their trademark, used only to say what it works with.

**Status: first test version - not released yet.**

## What it does (first version)

- Your cameras, doorbells and HomeBase in Home Assistant: motion, person, ring, battery, solar charging, Wi-Fi signal and
  the HomeBase's guard mode as an alarm panel.
- **A connection that checks itself.** Eufy's own client can say "connected" for days while nothing gets through. EufyNest
  asks the HomeBase a small question every 10 minutes (it never wakes a camera) and listens for the client's own
  warnings. When it's stuck, it reconnects by itself - and tells you once, in Home Assistant's repairs, only if that
  doesn't help.
- **Light on batteries.** Nothing is asked every few seconds: events come by themselves. The picture you see is the one the
  HomeBase took at the last event. Live video starts only when you press Live, runs only while the card is on screen, and
  stops after 60 seconds anyway.
- **One card per camera** - last picture, battery, last event and Live.

- **Clips and visits** (turn on when you want them): the clip of each event fetched from the HomeBase - no camera woken -
  and everything the cameras see close together as one visit, with **one notification per visit** that is updated
  instead of sent again. Clips are deleted after 24 hours and never take more than 500 MB. Works with HomeBase 3; HomeBase
  1/2 and cameras without a HomeBase are supported through Eufy's event list but untested - **testers wanted**.

- **Cameras on mains power always live** (an *Always live* switch per camera, on by itself only for mains cameras): live
  in the grid by itself while on screen, no time limit, straight from the camera's own RTSP when it has it. Battery and
  solar cameras are never streamed by themselves. *Not tested on mains cameras yet.*

- **Its own detection of person, car and animal** (turn on when you want it, needs clips): a few small frames of each
  clip, by a small model inside the add-on (SSD MobileNet v1 - MIT/Apache-2.0), at the lowest priority. Notifications only
  for what you pick - by default a person or a ring - and none for a false alarm.

- **Faces** (off by default): Eufy's own names, a built-in face recogniser (YuNet + SFace, keeps only number prints of the
  people you name - never pictures), and your own CompreFace if you have one - "Mor ved Fordør", "Ukendt person
  ved Fordør" - with a switch per camera and no notification for known people if you like. Recognising strangers is
  personal data under the GDPR: see the add-on's documentation before turning it on.

- **Who is home - from the cameras only** (off by default): a tracker per known person, home or away by which way they
  went past your cameras. Careful on purpose: an unsure name or direction changes nothing, and a door without a camera
  isn't seen.
- **Number plates** (off by default): "Ny bil – vil du gemme den?" once per new car; save it with a name, and it's looked
  up once in your country (DK, NL, NO, UK) - "Mors bil (hvid Tesla Model 3)". Only plates you save are kept.
- **Frigate, if you use it** (off by default): an RTSP server in the add-on - mains cameras live, battery cameras' clips
  played in after each visit (never a live battery camera) - and ready Frigate YAML from one action. Frigate's own findings
  can join the visits. Not needed: everything works without Frigate.
- **Teach faces from the notification**: "Det er Mor" / "Ukendt" buttons on a notification with an unknown face - no
  need to open CompreFace. Left off,
EufyNest is just your cameras in Home Assistant.

## Install

1. Add this repository to Home Assistant's app store: *Settings → Apps → App store → ⋮ → Repositories* →
   `https://github.com/Clahen86/EufyNest`
2. Install **EufyNest**, fill in the Eufy login under *Configuration* and start it.
   Best a **separate Eufy account** that your HomeBase is shared with - using your own account would log out the Eufy app on
   your phone.
3. The app puts its integration into Home Assistant by itself - **restart Home Assistant** when it says so. (Or install the
   integration from HACS - both work.)
4. *Devices & services* shows **EufyNest found**. If Eufy asks for a code (sent by e-mail) or a picture code, the form asks
   for it there.
5. Open **EufyNest** in Home Assistant's sidebar: a short guide asks four things, and everything else - cameras and live,
   visits, people, cars, settings, status, Frigate and CompreFace help - is on that one page, in Danish or English.
6. Add the card: *Edit dashboard → Add card → EufyNest camera*.

Using another Eufy integration today? Both can run side by side while you try it - with the separate account.
