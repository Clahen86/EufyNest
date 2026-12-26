"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { LiveSession, cameraEntity, parentHass } = require("../ui/live");

function fakeHass({ failStream = false, types = ["hls"] } = {}) {
  const calls = [];
  return {
    calls,
    connection: {},
    states: { "camera.have": { entity_id: "camera.have", attributes: { serial: "T8600AAAA0003" } }, "sensor.x": { entity_id: "sensor.x", attributes: {} } },
    async callService(d, s, data) { calls.push([`${d}.${s}`, data.entity_id]); },
    async callWS(m) {
      calls.push([m.type, m.entity_id]);
      if (m.type === "camera/capabilities") return { frontend_stream_types: types };
      if (failStream) throw new Error("no stream");
      return { url: "/api/hls/abc/master_playlist.m3u8" };
    },
  };
}

function timers() {
  const t = { list: [], set: (fn, ms) => { const h = { fn, ms }; t.list.push(h); return h; }, clear: (h) => { t.list = t.list.filter((x) => x !== h); } };
  return t;
}

test("live like the card: start_live, Home Assistant's HLS stream, played; stopped with stop_live", async () => {
  const hass = fakeHass(), tm = timers(), states = [];
  let stopped = 0;
  const s = new LiveSession({ hass, sn: "T8600AAAA0003", maxSeconds: 120, play: async (url) => { assert.equal(url, "/api/hls/abc/master_playlist.m3u8"); return () => { stopped += 1; }; },
    onState: (x) => states.push(x), setTimer: tm.set, clearTimer: tm.clear });
  await s.start();
  assert.deepEqual(hass.calls.slice(0, 3), [["eufy_nest.start_live", "camera.have"], ["camera/capabilities", "camera.have"], ["camera/stream", "camera.have"]],
    "no WebRTC on this camera: HLS");
  assert.deepEqual(states, ["starting", "live"]);
  assert.equal(tm.list.length, 1);
  assert.equal(tm.list[0].ms, 120e3, "a battery camera: at most live_max");
  s.stop();
  assert.equal(stopped, 1);
  assert.deepEqual(hass.calls.at(-1), ["eufy_nest.stop_live", "camera.have"]);
  assert.equal(tm.list.length, 0);
  s.stop();
  assert.equal(hass.calls.filter((c) => c[0] === "eufy_nest.stop_live").length, 1, "stopped once");
});

test("the time limit stops it; a mains camera has none", async () => {
  const hass = fakeHass(), tm = timers(), states = [];
  const s = new LiveSession({ hass, sn: "T8600AAAA0003", maxSeconds: 60, play: async () => () => {}, onState: (x) => states.push(x), setTimer: tm.set, clearTimer: tm.clear });
  await s.start();
  tm.list[0].fn();
  assert.equal(states.at(-1), "ended");
  assert.deepEqual(hass.calls.at(-1), ["eufy_nest.stop_live", "camera.have"]);
  const tm2 = timers();
  const m = new LiveSession({ hass, sn: "T8600AAAA0003", maxSeconds: null, play: async () => () => {}, setTimer: tm2.set, clearTimer: tm2.clear });
  await m.start();
  assert.equal(tm2.list.length, 0, "always live on mains: no limit");
  m.stop();
});

test("closed while the camera wakes: nothing plays afterwards, the camera is let go", async () => {
  const hass = fakeHass(), tm = timers();
  let release;
  let played = 0, stopped = 0;
  const s = new LiveSession({ hass, sn: "T8600AAAA0003", maxSeconds: 120, setTimer: tm.set, clearTimer: tm.clear,
    play: () => new Promise((ok) => { release = () => { played += 1; ok(() => { stopped += 1; }); }; }) });
  const p = s.start();
  await new Promise((r) => setImmediate(r));
  s.stop();
  release();
  await p;
  assert.equal(played, 1);
  assert.equal(stopped, 1, "the late stream is stopped at once");
  assert.equal(hass.calls.filter((c) => c[0] === "eufy_nest.stop_live").length, 1);
});

test("no Home Assistant around, no such camera, a failing stream: said at once - no endless wait", async () => {
  const states = [];
  await new LiveSession({ hass: null, sn: "X", play: async () => () => {}, onState: (x) => states.push(x) }).start();
  await new LiveSession({ hass: fakeHass(), sn: "NOPE", play: async () => () => {}, onState: (x) => states.push(x) }).start();
  const hass = fakeHass({ failStream: true });
  await new LiveSession({ hass, sn: "T8600AAAA0003", play: async () => () => {}, onState: (x) => states.push(x), setTimer: () => 0, clearTimer: () => {} }).start();
  assert.deepEqual(states, ["no_ha", "no_camera", "starting", "failed"]);
  assert.deepEqual(hass.calls.at(-1), ["eufy_nest.stop_live", "camera.have"], "a failed start lets the camera go");
});

test("a camera that never starts gives up after the wait", async () => {
  const hass = fakeHass(), tm = timers(), states = [];
  const s = new LiveSession({ hass, sn: "T8600AAAA0003", maxSeconds: 120, startSeconds: 45, play: () => new Promise(() => {}), onState: (x) => states.push(x),
    setTimer: tm.set, clearTimer: tm.clear });
  const p = s.start();
  await new Promise((r) => setImmediate(r));
  assert.equal(tm.list[0].ms, 45e3);
  tm.list[0].fn();
  await p;
  assert.equal(states.at(-1), "failed");
});

test("Home Assistant's connection from the parent window; the camera by its serial", () => {
  const hass = fakeHass();
  const parent = { document: { querySelector: () => ({ hass }) } };
  assert.equal(parentHass({ parent }), hass);
  assert.equal(parentHass({ get parent() { throw new Error("cross-origin"); } }), null);
  const self = {}; self.parent = self;
  assert.equal(parentHass(self), null, "not inside Home Assistant");
  assert.equal(cameraEntity(hass, "T8600AAAA0003"), "camera.have");
});

test("the page waits while Home Assistant's playlist isn't ready (a battery camera waking)", async () => {
  const { waitForPlaylist } = require("../ui/live");
  let n = 0;
  const fetchFn = async () => ({ ok: ++n >= 4 });
  assert.equal(await waitForPlaylist("/api/hls/x/master_playlist.m3u8", fetchFn, async () => {}), true);
  assert.equal(n, 4);
  await assert.rejects(waitForPlaylist("/x", async () => ({ ok: false }), async () => {}, 3), /timeout/);
});

// ---- WebRTC, as Home Assistant's own player does it ----
const { playWebRtc } = require("../ui/live");

class FakePC {
  constructor(cfg) { FakePC.last = this; this.cfg = cfg; this.trans = []; this.remote = null; this.added = []; this.closed = false; this.channels = []; }
  createDataChannel(n) { this.channels.push(n); }
  addTransceiver(kind, o) { this.trans.push([kind, o.direction]); }
  async createOffer() { return { type: "offer", sdp: "v=0 offer" }; }
  async setLocalDescription(d) { this.local = d; setImmediate(() => this.onicecandidate({ candidate: { toJSON: () => ({ candidate: "candidate:1 early", sdpMid: "0", sdpMLineIndex: 0 }) } })); }
  async setRemoteDescription(d) { this.remote = d; }
  async addIceCandidate(c) { this.added.push(c); }
  close() { this.closed = true; }
}

function rtcHass() {
  const calls = [];
  const h = {
    calls, sub: null, unsubbed: 0,
    async callWS(m) {
      calls.push(m);
      if (m.type === "camera/webrtc/get_client_config") return { configuration: { iceServers: [{ urls: "stun:stun.example:3478" }] }, dataChannel: "dc" };
      return null;
    },
    connection: {
      subscribeMessage(cb, msg) { h.sub = { cb, msg }; return Promise.resolve(() => { h.unsubbed += 1; }); },
    },
  };
  return h;
}

test("WebRTC: client config, recvonly offer on a subscription, session -> early candidates sent, answer and candidates taken", async () => {
  const hass = rtcHass();
  const video = { srcObject: null, played: 0, play: async () => { video.played += 1; }, pause() {} };
  const p = playWebRtc(hass, "camera.have", video, { RTC: FakePC });
  await new Promise((r) => setTimeout(r, 10));
  const pc = FakePC.last;
  assert.deepEqual(pc.cfg, { iceServers: [{ urls: "stun:stun.example:3478" }] }, "Home Assistant's ICE servers");
  assert.deepEqual(pc.channels, ["dc"]);
  assert.deepEqual(pc.trans, [["video", "recvonly"], ["audio", "recvonly"]], "receive only");
  assert.deepEqual(hass.sub.msg, { type: "camera/webrtc/offer", entity_id: "camera.have", offer: "v=0 offer" });
  assert.ok(!hass.calls.some((m) => m.type === "camera/webrtc/candidate"), "no candidate before the session is known");
  await hass.sub.cb({ type: "session", session_id: "S1" });
  assert.deepEqual(hass.calls.find((m) => m.type === "camera/webrtc/candidate"),
    { type: "camera/webrtc/candidate", entity_id: "camera.have", session_id: "S1", candidate: { candidate: "candidate:1 early", sdpMid: "0", sdpMLineIndex: 0 } });
  await hass.sub.cb({ type: "answer", answer: "v=0 answer" });
  assert.deepEqual(pc.remote, { type: "answer", sdp: "v=0 answer" });
  await hass.sub.cb({ type: "candidate", candidate: { candidate: "candidate:2 remote", sdpMid: "0", sdpMLineIndex: 0 } });
  assert.equal(pc.added[0].candidate, "candidate:2 remote");
  pc.ontrack({ track: { kind: "audio" } });
  pc.ontrack({ track: { kind: "video" } });
  const stop = await p;
  assert.ok(video.srcObject, "the stream is on the video");
  assert.equal(video.played, 1);
  stop();
  await new Promise((r) => setImmediate(r));
  assert.equal(pc.closed, true);
  assert.equal(hass.unsubbed, 1, "the subscription ends - Home Assistant closes the session");
});

test("WebRTC: an error from Home Assistant fails it and cleans up", async () => {
  const hass = rtcHass();
  const p = playWebRtc(hass, "camera.have", { play: async () => {}, pause() {} }, { RTC: FakePC });
  await new Promise((r) => setTimeout(r, 10));
  await hass.sub.cb({ type: "error", code: "webrtc_offer_failed", message: "camera asleep" });
  await assert.rejects(p, /camera asleep/);
  assert.equal(FakePC.last.closed, true);
});

test("the camera offers WebRTC: the page uses it, not HLS", async () => {
  const hass = fakeHass({ types: ["hls", "web_rtc"] });
  const used = [];
  const s = new LiveSession({ hass, sn: "T8600AAAA0003", maxSeconds: 120, setTimer: () => 0, clearTimer: () => {},
    play: async () => { used.push("hls"); return () => {}; }, playWebRtc: async (e) => { used.push(`webrtc ${e}`); return () => {}; } });
  await s.start();
  assert.deepEqual(used, ["webrtc camera.have"]);
  assert.ok(!hass.calls.some((c) => c[0] === "camera/stream"));
  s.stop();
});

test("regression 0.12.3: the default timers work when called as methods (a browser's setTimeout doesn't)", async () => {
  const realSet = global.setTimeout, realClear = global.clearTimeout;
  // like a browser: setTimeout refuses another `this`
  global.setTimeout = function (fn, ms) { if (this !== undefined && this !== global && this !== globalThis) throw new TypeError("Illegal invocation"); return realSet(fn, ms); };
  global.clearTimeout = function (h) { if (this !== undefined && this !== global && this !== globalThis) throw new TypeError("Illegal invocation"); return realClear(h); };
  try {
    const states = [];
    const s = new LiveSession({ hass: fakeHass(), sn: "T8600AAAA0003", maxSeconds: 120, play: async () => () => {}, onState: (x) => states.push(x) });
    await s.start();
    assert.equal(states.at(-1), "live");
    s.stop();
  } finally {
    global.setTimeout = realSet; global.clearTimeout = realClear;
  }
});
