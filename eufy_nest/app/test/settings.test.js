"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { Settings } = require("../src/settings");
const { install, newer, MARKER } = require("../src/installer");
const { Runtime } = require("../src/runtime");
const { Bridge } = require("../src/bridge");
const { Live } = require("../src/live");
const { Api } = require("../src/api");
const { FakeClient } = require("./fakeclient");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-set-"));

test("settings: the old add-on options count until the integration sends its own; then those, kept in /data", () => {
  const d = tmp();
  const s = new Settings(d, { clips: true, clip_hours: 48, detect: false, username: "x" });
  assert.equal(s.hasSaved(), false);
  assert.equal(s.get().clips, true);
  assert.equal(s.get().clip_hours, 48);
  assert.equal(s.get().visit_gap_seconds, 90, "defaults for what the options didn't have");
  const { changed } = s.set({ detect: true, clip_hours: 12, unknown: 1 });
  assert.deepEqual(changed, { clip_hours: 12, detect: true });
  const again = new Settings(d, { clips: false, clip_hours: 1 });
  assert.equal(again.hasSaved(), true);
  assert.equal(again.get().clips, true, "the integration's settings win over the old options");
  assert.equal(again.get().clip_hours, 12);
  assert.throws(() => s.set({ clip_hours: 999 }), /invalid: clip_hours/);
  assert.throws(() => s.set({ clips: false }), (e) => e.code === "needed" && e.blocked.clips.includes("detect"),
    "detection runs on the clips: they can't be turned off while it's on - and why is said");
  s.set({ clips: false, detect: false });
  assert.equal(s.get().clips, false, "both off together is fine");
});

test("installer: missing -> copied with a marker; our own and older -> updated; HACS/by hand -> untouched", () => {
  const root = tmp(), src = path.join(root, "image"), dst = path.join(root, "ha", "custom_components", "eufy_nest");
  fs.mkdirSync(path.join(src, "translations"), { recursive: true });
  fs.writeFileSync(path.join(src, "manifest.json"), "{}");
  fs.writeFileSync(path.join(src, "translations", "da.json"), "{}");
  fs.mkdirSync(path.join(src, "__pycache__"));
  assert.equal(install(src, dst, "0.11.0"), "installed");
  assert.equal(fs.readFileSync(path.join(dst, MARKER), "utf8"), "0.11.0");
  assert.ok(fs.existsSync(path.join(dst, "translations", "da.json")) && !fs.existsSync(path.join(dst, "__pycache__")));
  assert.equal(install(src, dst, "0.11.0"), "current");
  fs.writeFileSync(path.join(dst, "old_file.py"), "x");
  assert.equal(install(src, dst, "0.11.1"), "updated");
  assert.ok(!fs.existsSync(path.join(dst, "old_file.py")), "a fresh copy");
  assert.equal(fs.readFileSync(path.join(dst, MARKER), "utf8"), "0.11.1");
  const hacs = path.join(root, "ha2", "eufy_nest");
  fs.mkdirSync(hacs, { recursive: true });
  fs.writeFileSync(path.join(hacs, "manifest.json"), "{\"version\":\"0.9.0\"}");
  assert.equal(install(src, hacs, "0.11.1"), "foreign");
  assert.equal(fs.readFileSync(path.join(hacs, "manifest.json"), "utf8"), "{\"version\":\"0.9.0\"}", "never touched");
  assert.ok(newer("0.11.0", "0.10.12") && !newer("0.10.1", "0.10.1") && !newer("0.9.9", "0.10.0"));
});

function fakeBridge() {
  const b = new EventEmitter();
  b.devices = new Map();
  b.device = () => null;
  b.stations = () => [];
  b.snapshotFile = () => null;
  b.client = { setCameraMaxLivestreamDuration(s) { b.maxLive = s; } };
  return b;
}

test("the add-on applies new settings at once - no restart", () => {
  const d = tmp();
  const settings = new Settings(d, {});
  const stops = [];
  const rtsps = [];
  const rt = new Runtime(fakeBridge(), { dataDir: d, settings, log: () => {},
    makeDetector: () => ({ stop() { stops.push(1); }, faceprint: async () => null }),
    makeRtsp: () => { const r = { stop() { r.stopped = true; }, setCameras() {}, start() {}, creds: { fresh: false } }; rtsps.push(r); return r; } });
  assert.deepEqual(rt.capabilities(), { clips: false, detect: false, face_builtin: false, face_crops: false, plates: false, rtsp: false });
  assert.equal(rt.queue.enabled, false);
  settings.set({ clips: true, detect: true, clip_hours: 6, visit_gap_seconds: 60, live_max_seconds: 200, frigate: true });
  rt.apply(settings.get());
  assert.equal(rt.queue.enabled, true);
  assert.equal(rt.store.hours, 6);
  assert.equal(rt.visits.gapMs, 60e3);
  assert.equal(rt.live.maxSeconds, 200);
  assert.equal(rt.bridge.maxLive, 200, "Eufy's own live limit too");
  assert.equal(rt.capabilities().face_builtin, true);
  assert.equal(rtsps.length, 1, "Frigate's RTSP server started");
  settings.set({ detect: false, frigate: false });
  rt.apply(settings.get());
  assert.equal(rt.capabilities().detect, false);
  assert.equal(stops.length, 1, "the detector's worker stopped");
  assert.equal(rtsps[0].stopped, true, "and the RTSP server");
  rt.stop();
});

test("round trip over the API: PUT /settings -> kept -> applied -> told to Home Assistant", async () => {
  const d = tmp();
  const fake = new FakeClient();
  const bridge = new Bridge({ username: "u", password: "p", dataDir: d }, async () => fake);
  const settings = new Settings(d, { clips: false });
  const rt = new Runtime(bridge, { dataDir: d, settings, log: () => {}, makeDetector: () => ({ stop() {}, faceprint: async () => null }) });
  const api = new Api({ bridge, live: rt.live, token: "t".repeat(48), runtime: rt, settings, visits: rt.visits, store: rt.store, queue: rt.queue,
                        faces: rt.faces, pipeline: rt.pipeline, methods: rt.methods });
  const port = await api.listen(0, "127.0.0.1");
  const H = { authorization: `Bearer ${"t".repeat(48)}`, "content-type": "application/json" };
  assert.equal((await fetch(`http://127.0.0.1:${port}/settings`, { method: "PUT", body: "{}" })).status, 401);
  const before = await (await fetch(`http://127.0.0.1:${port}/settings`, { headers: H })).json();
  assert.equal(before.saved, false);
  const r = await (await fetch(`http://127.0.0.1:${port}/settings`, { method: "PUT", headers: H, body: JSON.stringify({ clips: true, detect: true }) })).json();
  assert.deepEqual(r.changed, { clips: true, detect: true });
  assert.equal(r.capabilities.detect, true);
  assert.equal(rt.queue.enabled, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, "settings.json"), "utf8")).detect, true);
  const bad = await fetch(`http://127.0.0.1:${port}/settings`, { method: "PUT", headers: H, body: JSON.stringify({ clip_max_mb: 1 }) });
  assert.equal(bad.status, 400);
  await api.close();
  rt.stop();
});

test("the Frigate password is logged only the first time it's made - not on each toggle, not after a restart", () => {
  const d = tmp();
  const settings = new Settings(d, {});
  const lines = [];
  const { Rtsp } = require("../src/rtsp");
  const mk = () => new Runtime(fakeBridge(), { dataDir: d, settings, log: (l) => lines.push(l), makeDetector: () => ({ stop() {}, faceprint: async () => null }),
    makeRtsp: (dir) => { const r = new Rtsp({ dir, spawnFn: () => ({ on() {}, kill() {}, stdout: { on() {} }, stderr: { on() {} } }) }); r.start = () => {}; r.stop = () => {}; return r; } });
  const rt = mk();
  for (const on of [true, false, true, false, true]) { settings.set({ frigate: on }); rt.apply(settings.get()); }
  rt.stop();
  const rt2 = mk();
  rt2.apply(settings.get(), true);
  rt2.stop();
  assert.equal(lines.filter((l) => /password/.test(l)).length, 1, lines.join("\n"));
});

test("regression 0.12.1: the same values again are no change (not written, not told); types like Home Assistant's are the same", () => {
  const d = tmp();
  const s = new Settings(d, {});
  s.set({ clip_hours: 12 }, { from: "integration" });
  assert.equal(s.lastChange().by, "integration");
  const before = fs.statSync(path.join(d, "settings.json")).mtimeMs;
  assert.deepEqual(s.set({ clip_hours: 12.0, face_threshold: "0.85", household: [] }, { from: "integration" }).changed, {});
  assert.equal(fs.statSync(path.join(d, "settings.json")).mtimeMs, before, "not even written");
  assert.deepEqual(s.set({ clip_hours: 6 }, { from: "ui" }).changed, { clip_hours: 6 });
  assert.equal(s.lastChange().by, "ui");
  assert.equal(s.get()._by, undefined, "(kept out of the settings themselves)");
});

test("the log level is a setting like the others (the page, synced) and is applied at once", () => {
  const d = tmp();
  const settings = new Settings(d, { log_level: "info" });
  const log = require("../src/log");
  const rt = new Runtime(fakeBridge(), { dataDir: d, settings, log: () => {}, makeDetector: () => ({ stop() {}, faceprint: async () => null }) });
  assert.throws(() => settings.set({ log_level: "loud" }), (e) => e.code === "invalid");
  settings.set({ log_level: "debug" });
  rt.apply(settings.get());
  assert.equal(log.isDebug(), true);
  settings.set({ log_level: "info" });
  rt.apply(settings.get());
  assert.equal(log.isDebug(), false);
  rt.stop();
});
