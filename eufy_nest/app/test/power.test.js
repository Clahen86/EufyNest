"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { classify } = require("../src/power");
const { Live } = require("../src/live");

test("power source: every value Eufy has, and doubt is battery", () => {
  // eufy-security-client 4.1.0: powerSource 0 Battery, 1 Solar Panel - there is no "plugged in"
  assert.equal(classify(true, { battery: 80, powerSource: 0 }), "battery");
  assert.equal(classify(true, { battery: 80, powerSource: 1 }), "solar");
  assert.equal(classify(true, { battery: 80 }), "battery", "a battery doorbell without powerSource");
  assert.equal(classify(true, { battery: 100, chargingStatus: 1 }), "battery", "charging all the time is still a battery");
  assert.equal(classify(false, {}), "mains", "a camera type without a battery");
  assert.equal(classify(false, { battery: 50 }), "battery", "no battery by type, but a battery level: not sure - battery");
  assert.equal(classify(false, { chargingStatus: 0 }), "battery");
  assert.equal(classify(null, {}), "battery", "hasBattery unknown");
  assert.equal(classify(undefined, undefined), "battery");
  assert.equal(classify(false, { powerSource: 1 }), "solar");
});

test("the user's own cameras come out battery or solar (T8173 solar, T8224 battery)", () => {
  const T8173 = { battery: 100, batteryTemperature: 7, chargingStatus: 1, powerSource: 1, rtspStream: true };
  const T8224 = { battery: 43, batteryTemperature: 7, chargingStatus: 0 };
  assert.equal(classify(true, T8173), "solar");
  assert.equal(classify(true, T8224), "battery");
});

function clock() {
  let t = 0; const timers = [];
  return {
    now: () => t,
    setTimer: (fn, ms) => { const h = { at: t + ms, fn }; timers.push(h); return h; },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const h = timers[0];
        if (!h || h.at > end) break;
        timers.shift(); t = h.at; await h.fn(); for (let i = 0; i < 5; i++) await new Promise(setImmediate);
      }
      t = end;
    },
  };
}

function bridge(power) {
  const b = new EventEmitter();
  b.starts = []; b.stops = [];
  b.device = (sn) => ({ sn, power: power[sn] });
  b.startLive = async (sn) => { b.starts.push(sn); };
  b.stopLive = async (sn) => { b.stops.push(sn); };
  return b;
}
const reader = () => { const r = new EventEmitter(); r.write = () => {}; r.end = () => {}; return r; };
const fakeSpawn = () => { const p = new EventEmitter(); p.stdio = [null, null, null, new (require("node:stream").PassThrough)(), null]; p.stdout = new EventEmitter(); p.kill = () => {}; return p; };

test("always live: no time limit and no pause - but it still stops when nobody watches", async () => {
  const b = bridge({ M: "mains" });
  const live = new Live(b, { maxSeconds: 0.05, idleMs: 30, startMs: 200, spawnFn: fakeSpawn });
  live.setAlways("M", true);
  const r = reader();
  const p = live.open("M", r);
  await new Promise(setImmediate);
  b.emit("live_start", "M", { videoCodec: 0 }, new (require("node:stream").PassThrough)(), null);
  await p;
  await new Promise((res) => setTimeout(res, 120));
  assert.ok(live.running().includes("M"), "past maxSeconds: still live");
  r.emit("close");
  await new Promise((res) => setTimeout(res, 80));
  assert.ok(!live.running().includes("M"), "nobody watching: stopped");
  assert.ok(!live.paused.has("M"), "no pause: it may start again at once");
  live.stopAll();
});

test("keep ready: a mains camera's stream is kept and restarted by itself", async () => {
  const c = clock();
  const b = bridge({ M: "mains" });
  const live = new Live(b, { keepReady: true, startMs: 50, ...c, spawnFn: fakeSpawn });
  live.setAlways("M", true);
  await new Promise(setImmediate);
  assert.deepEqual(b.starts, ["M"], "started without anyone watching");
  b.emit("live_start", "M", { videoCodec: 0 }, new (require("node:stream").PassThrough)(), null);
  await new Promise(setImmediate);
  b.emit("live_stop", "M");  // the camera dropped it
  await c.advance(11e3);
  assert.equal(b.starts.length, 2, "started again after 10 s");
  live.setAlways("M", false);
  await new Promise(setImmediate);
  assert.ok(!live.kept.has("M"), "switch off: not kept any more");
  live.stopAll();
});

test("a battery or solar camera never streams by itself - also with always live and keep ready on", async () => {
  const c = clock();
  const b = bridge({ S: "solar", B: "battery" });
  const live = new Live(b, { keepReady: true, ...c });
  live.setAlways("S", true);
  live.setAlways("B", true);
  live.keepUpdate();
  await c.advance(3600e3);
  assert.deepEqual(b.starts, [], "nothing started");
  assert.deepEqual([...live.kept.keys()], []);
  b.device = () => null;  // a camera not known (yet): battery
  live.setAlways("X", true);
  await c.advance(60e3);
  assert.deepEqual(b.starts, []);
});

test("keep ready is off by default: a mains camera with always live waits for someone to watch", async () => {
  const c = clock();
  const b = bridge({ M: "mains" });
  const live = new Live(b, { ...c });
  live.setAlways("M", true);
  await c.advance(3600e3);
  assert.deepEqual(b.starts, []);
});
