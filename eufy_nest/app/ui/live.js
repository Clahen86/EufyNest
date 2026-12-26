/* EufyNest page: live through Home Assistant's own camera stream - the same as the dashboard card (HLS from Home Assistant,
 * started with eufy_nest.start_live, stopped with stop_live). The page is opened inside Home Assistant (same origin), so
 * it reaches Home Assistant's connection in the parent window; opened anywhere else there is no live here (the page says to
 * open it from the card) - never an endless wait.
 * Rules as the card: only while it's looked at; a battery or solar camera at most live_max seconds; stopped at once when
 * closed or the page is hidden. */
"use strict";

/** Home Assistant's connection in the parent window, or null. */
function parentHass(win) {
  try {
    const el = win.parent && win.parent !== win && win.parent.document.querySelector("home-assistant");
    return (el && el.hass && el.hass.connection) ? el.hass : null;
  } catch (_e) {
    return null;  // (another origin: not reachable)
  }
}

/** The camera entity for a serial (the camera carries it as an attribute). */
function cameraEntity(hass, sn) {
  if (!hass || !hass.states) return null;
  const st = Object.values(hass.states).find((s) => s.entity_id.startsWith("camera.") && s.attributes && s.attributes.serial === sn);
  return st ? st.entity_id : null;
}

class LiveSession {
  /**
   * @param {object} o  hass, sn, maxSeconds (null: no limit), play(url) -> Promise<stop()>, onState(state, info),
   *                    setTimer/clearTimer (tests)
   */
  constructor(o) {
    Object.assign(this, { setTimer: setTimeout, clearTimer: clearTimeout, ...o });
    this.state = "idle";
    this.entity = cameraEntity(this.hass, this.sn);
  }

  async start() {
    if (!this.hass) return this._set("no_ha");
    if (!this.entity) return this._set("no_camera");
    this._set("starting");
    this.active = true;
    try {
      await this.hass.callService("eufy_nest", "start_live", { entity_id: this.entity });
      if (!this.active) return;
      const r = await this.hass.callWS({ type: "camera/stream", entity_id: this.entity, format: "hls" });
      if (!this.active) return;
      // (a battery camera wakes in ~10 s; nothing after this long: said, not waited for forever)
      let guard;
      const timeout = new Promise((_ok, fail) => { guard = this.setTimer(() => fail(new Error("timeout")), (this.startSeconds || 45) * 1000); });
      try { this._stopPlay = await Promise.race([this.play(r.url), timeout]); } finally { this.clearTimer(guard); }
      if (!this.active) { this._stopPlay(); return; }
      if (this.maxSeconds) this._max = this.setTimer(() => this.stop("max"), this.maxSeconds * 1000);
      this._set("live");
    } catch (e) {
      this.stop("failed");
      this._set("failed", { error: String((e && e.message) || e) });
    }
  }

  stop(why = "closed") {
    if (!this.active) return;
    this.active = false;
    if (this._max) this.clearTimer(this._max);
    try { if (this._stopPlay) this._stopPlay(); } catch (_e) { /* gone */ }
    this._stopPlay = null;
    if (this.hass && this.entity) Promise.resolve(this.hass.callService("eufy_nest", "stop_live", { entity_id: this.entity })).catch(() => {});
    if (why !== "failed") this._set(why === "max" ? "ended" : "stopped");
  }

  _set(state, info = {}) {
    this.state = state;
    if (this.onState) this.onState(state, info);
  }
}

/** Plays an HLS address in a <video>: natively (iPhone, Safari) or with hls.js (bundled, loaded the first time). -> stop() */
/** Home Assistant answers 404 on a stream's playlist until the camera's first pictures are there - a battery camera takes
 * ~10 s to wake. Its own player waits for it; so does this one (it gave up at the first 404: "the camera didn't answer"). */
async function waitForPlaylist(url, fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetchFn(url, { cache: "no-store" });
      if (r.ok) return true;
    } catch (_e) { /* not yet */ }
    await sleep(1000);
  }
  throw new Error("timeout");
}

async function playHls(video, url, loadScript) {
  await waitForPlaylist(url);
  if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = url;
    await video.play().catch(() => {});
    return () => { video.pause(); video.removeAttribute("src"); video.load(); };
  }
  if (!window.Hls) await loadScript("hls.light.min.js");
  if (!window.Hls || !window.Hls.isSupported()) throw new Error("this browser can't play the stream");
  const hls = new window.Hls({ lowLatencyMode: true, backBufferLength: 10, manifestLoadingMaxRetry: 10, manifestLoadingRetryDelay: 1000,
                               levelLoadingMaxRetry: 10, fragLoadingMaxRetry: 10 });
  await new Promise((ok, fail) => {
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => ok());
    hls.on(window.Hls.Events.ERROR, (_e, d) => { if (d && d.fatal) fail(new Error(d.details || "stream error")); });
    hls.loadSource(url);
    hls.attachMedia(video);
  });
  await video.play().catch(() => {});
  return () => { hls.destroy(); video.pause(); video.removeAttribute("src"); video.load(); };
}

if (typeof module !== "undefined") module.exports = { LiveSession, parentHass, cameraEntity, waitForPlaylist };
