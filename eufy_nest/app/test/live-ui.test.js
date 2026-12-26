"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { LiveSession, cameraEntity, parentHass } = require("../ui/live");

function fakeHass({ failStream = false } = {}) {
  const calls = [];
  return {
    calls,
    connection: {},
    states: { "camera.have": { entity_id: "camera.have", attributes: { serial: "T8600AAAA0003" } }, "sensor.x": { entity_id: "sensor.x", attributes: {} } },
    async callService(d, s, data) { calls.push([`${d}.${s}`, data.entity_id]); },
    async callWS(m) { calls.push([m.type, m.entity_id]); if (failStream) throw new Error("no stream"); return { url: "/api/hls/abc/master_playlist.m3u8" }; },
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
  assert.deepEqual(hass.calls.slice(0, 2), [["eufy_nest.start_live", "camera.have"], ["camera/stream", "camera.have"]]);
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
