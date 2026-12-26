# Changelog – EufyNest

## 0.2.0 – not released
- Clips after events (turn on "Fetch clips"): the clip the camera recorded is fetched from the HomeBase once the event has ended - no camera is woken. Video and sound copied into an mp4, one at a time, kept 24 hours and never more than 500 MB (both can be changed)
- Visits: what all cameras see within 90 seconds is one visit - the cameras in order, whether it rang, its best picture (the doorbell's first)
- A "Visit" event (started, rang, clip, ended) and a "Last visit" sensor on the HomeBase, for automations
- One notification per visit, to the phones you pick (off by default): picture, cameras in order and a tap for the clip - updated as more happens, not sent again. The links are signed by Home Assistant, never public

## 0.1.1 – 2026-12-26
- The app image is built (0.1.0's build stopped on a test setup), and the install steps include the integration from HACS

## 0.1.0 – 2026-12-26
- First version: cameras, doorbells and HomeBase in Home Assistant, a connection that checks itself and reconnects, live video only while watched
