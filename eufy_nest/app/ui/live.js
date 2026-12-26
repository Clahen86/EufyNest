/* EufyNest page: live through Home Assistant's own camera stream - the same as the dashboard card: WebRTC (Home Assistant's
 * go2rtc, which waits patiently while a battery camera wakes), HLS only for a camera without WebRTC. Started with
 * eufy_nest.start_live, stopped with stop_live. The page is opened inside Home Assistant (same origin), so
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
   * @param {object} o  hass, sn, maxSeconds (null: no limit), play(url) -> Promise<stop()> (HLS),
   *                    playWebRtc(entity) -> Promise<stop()> (null: no WebRTC here), onState(state, info), setTimer/clearTimer
   */
  constructor(o) {
    // (wrapped: a browser's setTimeout called as this.setTimer() throws "Illegal invocation" - live never started in 0.12.1/0.12.2)
    Object.assign(this, { setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h), ...o });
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
      // WebRTC like the card when the camera offers it (Home Assistant's capabilities), HLS otherwise
      let types = [];
      try { types = ((await this.hass.callWS({ type: "camera/capabilities", entity_id: this.entity })) || {}).frontend_stream_types || []; } catch (_e) { types = []; }
      if (!this.active) return;
      this.how = types.includes("web_rtc") && this.playWebRtc ? "webrtc" : "hls";
      const playing = this.how === "webrtc" ? this.playWebRtc(this.entity)
        : this.hass.callWS({ type: "camera/stream", entity_id: this.entity, format: "hls" }).then((r) => (this.active ? this.play(r.url) : () => {}));
      // (a battery camera wakes in ~10 s; nothing after this long: said, not waited for forever)
      let guard;
      const timeout = new Promise((_ok, fail) => { guard = this.setTimer(() => fail(new Error("timeout")), (this.startSeconds || 45) * 1000); });
      playing.then((stopIt) => { if (!this.active || this.state === "failed") stopIt(); }, () => {});  // (a late answer: stopped)
      try { this._stopPlay = await Promise.race([playing, timeout]); } finally { this.clearTimer(guard); }
      if (!this.active) return;  // (closed meanwhile: the late stream was stopped above)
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

/**
 * WebRTC through Home Assistant (what its own camera player does): its ICE servers (camera/webrtc/get_client_config), our
 * offer (receive video and sound only) on a subscription (camera/webrtc/offer) that answers with the session, the answer
 * and its candidates; ours go back with camera/webrtc/candidate. Ending the subscription ends the session. -> stop()
 */
async function playWebRtc(hass, entity, video, { RTC = (typeof RTCPeerConnection !== "undefined" ? RTCPeerConnection : null), log = () => {} } = {}) {
  if (!RTC) throw new Error("no WebRTC in this browser");
  let cfg = {};
  try { cfg = (await hass.callWS({ type: "camera/webrtc/get_client_config", entity_id: entity })) || {}; } catch (_e) { cfg = {}; }
  const pc = new RTC(cfg.configuration || {});
  if (cfg.dataChannel) pc.createDataChannel(cfg.dataChannel);
  pc.addTransceiver("video", { direction: "recvonly" });
  pc.addTransceiver("audio", { direction: "recvonly" });
  const stream = new (typeof MediaStream !== "undefined" ? MediaStream : class { constructor() { this.t = []; } addTrack(x) { this.t.push(x); } })();
  let session = null;
  const early = [];  // our candidates before the session id is known
  let unsub = null;
  let done = false;
  const stop = () => {
    if (done) return;
    done = true;
    // (subscribeMessage gives a promise of the function that ends it)
    if (unsub) Promise.resolve(unsub).then((u) => (typeof u === "function" ? u() : null)).catch(() => {});
    try { pc.close(); } catch (_e) { /* gone */ }
    try { video.pause && video.pause(); video.srcObject = null; } catch (_e) { /* gone */ }
  };
  const sendCandidate = (c) => hass.callWS({ type: "camera/webrtc/candidate", entity_id: entity, session_id: session, candidate: c }).catch(() => {});
  pc.onicecandidate = (ev) => {
    if (!ev.candidate) return;
    const c = ev.candidate.toJSON ? ev.candidate.toJSON() : { candidate: ev.candidate.candidate, sdpMid: ev.candidate.sdpMid, sdpMLineIndex: ev.candidate.sdpMLineIndex };
    if (session) sendCandidate(c); else early.push(c);
  };
  const first = new Promise((ok, fail) => {
    pc.ontrack = (ev) => {
      stream.addTrack(ev.track);
      if (video.srcObject !== stream) video.srcObject = stream;
      log("track", ev.track && ev.track.kind);
      if (ev.track && ev.track.kind === "video") ok();
    };
    pc.onconnectionstatechange = () => { if (pc.connectionState === "failed") fail(new Error("WebRTC failed")); };
    pc._fail = fail;
  });
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  unsub = hass.connection.subscribeMessage(async (m) => {
    if (done) return;
    log("message", m.type);
    if (m.type === "session") {
      session = m.session_id;
      for (const c of early.splice(0)) sendCandidate(c);
    } else if (m.type === "answer") {
      await pc.setRemoteDescription({ type: "answer", sdp: m.answer });
    } else if (m.type === "candidate") {
      try { await pc.addIceCandidate(m.candidate); } catch (_e) { /* a candidate it can't use */ }
    } else if (m.type === "error") {
      pc._fail(new Error(m.message || m.code || "WebRTC error"));
    }
  }, { type: "camera/webrtc/offer", entity_id: entity, offer: offer.sdp });
  try {
    await first;
  } catch (e) {
    stop();
    throw e;
  }
  if (video.play) await video.play().catch(() => {});
  return stop;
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

if (typeof module !== "undefined") module.exports = { LiveSession, parentHass, cameraEntity, waitForPlaylist, playWebRtc };
