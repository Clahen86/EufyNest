"use strict";
// 0.14.1: clips only in Eufy's cloud, the event picture searched for a face and a car, Eufy's faces taught, a name without a face
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { ClipFetcher } = require("../src/fetch");
const { isImage } = require("../src/detect");
const { Faces } = require("../src/faces");
const { FaceBank } = require("../src/facebank");
const { ClipStore } = require("../src/clips");
const { normalize } = require("../src/faceprint");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-cloud-"));
const print = (seed) => normalize(Array.from({ length: 128 }, (_v, i) => Math.sin(seed * 7 + i)));

test("a clip only in Eufy's cloud is picked, downloaded and copied into an mp4", async () => {
  const T = Date.UTC(2026, 11, 27, 10, 0, 0);
  const asked = [];
  const bridge = {
    stationOf: () => "ST", hasDatabase: () => true,
    queryClips: async () => [],  // the HomeBase has no rows for today (what the real log showed)
    eventClips: async () => [{ device_sn: "CAM", start_time: new Date(T).toISOString(), end_time: new Date(T + 20e3).toISOString(),
                               storage_path: null, cloud_path: "https://cloud.example/v.mp4", cipher_id: 0, ai_faces: [] }],
    cloudDownload: async (sn, url) => { asked.push(url); return Buffer.from("VIDEO"); },
  };
  const spawnFn = (bin, args) => {  // a stand-in ffmpeg: copies the input to the output
    const p = new EventEmitter();
    setImmediate(() => { fs.copyFileSync(args[args.indexOf("-i") + 1], args.at(-1)); p.emit("exit", 0); });
    return p;
  };
  const f = new ClipFetcher(bridge, null, { spawnFn });
  const row = await f.find("CAM", T - 30e3, T + 30e3);
  assert.equal(row.cloud_path, "https://cloud.example/v.mp4");
  const dir = tmp(), file = path.join(dir, "c.mp4");
  const r = await f.save("CAM", row, file);
  assert.deepEqual(asked, ["https://cloud.example/v.mp4"]);
  assert.equal(fs.readFileSync(file, "utf8"), "VIDEO");
  assert.equal(r.cloud, true);
  assert.deepEqual(fs.readdirSync(dir), ["c.mp4"], "nothing left behind");
});

test("a failing cloud download fails the clip cleanly (it's retried, then given up like a missing one)", async () => {
  const bridge = { cloudDownload: async () => { throw new Error("cloud: 403"); } };
  const f = new ClipFetcher(bridge, null, { spawnFn: () => { throw new Error("never"); } });
  const dir = tmp();
  await assert.rejects(f.save("CAM", { cloud_path: "https://x/v", start_time: 0, end_time: 0 }, path.join(dir, "c.mp4")), /403/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("regression 0.14.1: a still picture is read as its one frame (the fps filter gave none)", () => {
  assert.equal(isImage("/data/clips/v1.jpg"), true);
  assert.equal(isImage("/data/clips/c1.mp4"), false);
});

function faces({ printer, enabled = true } = {}) {
  const dir = tmp();
  const store = new ClipStore(dir);
  const bank = new FaceBank(dir);
  const f = new Faces({ store, bank, printer: printer || (async () => ({ print: print(1), size: 90, score: 0.9, norm: 9 })), clipFace: async (_c, out) => { fs.writeFileSync(out, "f"); return { print: print(2), size: 90, score: 0.9, norm: 9 }; } });
  f.configure({ enabled });
  return { f, bank, store, dir };
}

test("why a face from the picture was or wasn't found is kept for the log", async () => {
  const { f, store } = faces();
  fs.writeFileSync(store.file("v-0001", "jpg"), "pic");
  assert.equal(await f.fromClip("v-0001", "CAM", store.file("v-0001", "jpg"), "v-0001-pic"), true);
  assert.deepEqual(f.lastFrom, { result: "found", size: 90 });
  const small = faces();
  small.f.clipFace = async () => ({ print: print(3), size: 20 });
  fs.writeFileSync(small.store.file("v-0002", "jpg"), "pic");
  await small.f.fromClip("v-0002", "CAM", small.store.file("v-0002", "jpg"), "v-0002-pic");
  assert.deepEqual(small.f.lastFrom, { result: "too small", size: 20 });
  const off = faces();
  off.f.clipFace = null;
  await off.f.fromClip("v3", "CAM", "x", "v3");
  assert.equal(off.f.lastFrom.result, "skipped: detection is off");
});

test("Eufy's own known face teaches the built-in engine - once, at most N, only with faces on", async () => {
  const { f, bank, dir } = faces();
  const img = path.join(dir, "e.jpg");
  fs.writeFileSync(img, "jpg");
  assert.equal(await f.learnFromEufy("Anna", img), true);
  assert.equal(await f.learnFromEufy("Anna", img), false, "the same face again: not twice");
  assert.equal(bank.names().Anna, 1);
  const rnd = () => normalize(Array.from({ length: 128 }, () => Math.random() - 0.5));  // (different faces)
  const many = faces({ printer: async () => ({ print: rnd(), size: 90, score: 0.9, norm: 9 }) });
  for (let i = 0; i < 14; i++) await many.f.learnFromEufy("Bo", img, { max: 10 });
  assert.equal(many.bank.names().Bo, 10, "at most 10 per person");
  const off = faces({ enabled: false });
  assert.equal(await off.f.learnFromEufy("Anna", img), false, "faces off: nothing");
});

test("the visit's picture goes through the detection: a car and its plate without any clip", async () => {
  const { Visits } = require("../src/visits");
  const { Pipeline } = require("../src/pipeline");
  const bridge = Object.assign(new EventEmitter(), { device: () => ({ name: "Indkørsel" }), snapshotFile: () => null });
  const visits = new Visits({ info: () => ({ name: "Indkørsel" }) });
  const seen = [];
  const detector = {
    detect: async (file) => { seen.push(file); return { labels: { car: { score: 0.9, area: 0.2, frame: 0, box: [0.4, 0.2, 0.9, 0.8] } }, frames: 1, ms: 50 }; },
    readPlates: async (file, frame) => { seen.push(`plate ${frame}`); return [{ text: "AB12345", conf: 0.95 }, { text: "AB12345", conf: 0.93 }]; },
  };
  const p = new Pipeline({ bridge, visits, detector, setTimer: () => 0, clearTimer: () => {} });
  p.plates = true;
  const v = visits.event({ sn: "CAM", kind: "motion", state: true, at: Date.now() });
  await p._detectPicture(visits.recent[0], "CAM", "/data/clips/v.jpg");
  const view = visits.view(visits.recent[0]);
  assert.deepEqual(seen, ["/data/clips/v.jpg", "plate 0"]);
  assert.ok(view.labels.includes("car"));
  assert.equal(view.cars[0].plate, "AB12345");
  await p._detectPicture(visits.recent[0], "CAM", "/data/clips/v.jpg");
  assert.equal(seen.length, 2, "once per visit");
  p.detectOn = () => false;
  visits.stop();
  assert.ok(v);
});

test("nothing found on the picture never makes the visit a false alarm", async () => {
  const { Visits } = require("../src/visits");
  const { Pipeline } = require("../src/pipeline");
  const visits = new Visits({ info: () => ({}) });
  const p = new Pipeline({ bridge: Object.assign(new EventEmitter(), { device: () => null, snapshotFile: () => null }), visits,
    detector: { detect: async () => ({ labels: {}, frames: 1, ms: 5 }) }, setTimer: () => 0, clearTimer: () => {} });
  visits.event({ sn: "CAM", kind: "motion", state: true, at: Date.now() });
  await p._detectPicture(visits.recent[0], "CAM", "/x.jpg");
  assert.equal(visits.view(visits.recent[0]).none, false);
  visits.stop();
});

test("'Who is it?' without a face: the visit gets the name, nothing is taught", async () => {
  const { Api } = require("../src/api");
  const named = [];
  const raw = { id: "v-0001", kinds: ["person"], clips: [], personHits: [], people: [{ name: null }] };
  const api = Object.create(Api.prototype);
  Object.assign(api, {
    faces: { teach: async () => { throw Object.assign(new Error("no face found in the clip"), { code: "no_face" }); }, teachable: () => false },
    visits: { raw: () => raw, people: (id, p) => named.push([id, p]), teachable: () => {} }, store: null,
  });
  const r = await api._cmd({ cmd: "teach_face", visit: "v-0001", name: "Anna" });
  assert.deepEqual(r, { subject: "Anna", builtin: false, compreface: false, named: true });
  assert.deepEqual(named, [["v-0001", [{ name: "Anna", source: "manual", confidence: 1, maybe: false }]]]);
  raw.kinds = ["motion"]; raw.people = [];
  await assert.rejects(api._cmd({ cmd: "teach_face", visit: "v-0001", name: "Anna" }), /no face/, "nobody there: still the error");
});

test("regression 0.14.2: the face settings Home Assistant sent are kept across an add-on restart", () => {
  const dir = tmp();
  const store = new ClipStore(dir);
  const a = new Faces({ dataDir: dir, store, bank: new FaceBank(dir), printer: async () => null });
  a.configure({ enabled: true, cameras: { CAM1: true, CAM2: false }, engines: "builtin" });
  const b = new Faces({ dataDir: dir, store, bank: new FaceBank(dir), printer: async () => null });  // (restarted, no integration yet)
  assert.equal(b.allowed("CAM1"), true, "faces stay on for the camera that had them");
  assert.equal(b.allowed("CAM2"), false, "and off where they were off");
  assert.equal(fs.statSync(path.join(dir, "faces_config.json")).mode & 0o777, 0o600);
});

test("after a start: today's visits without a clip are queued again (normal queue) and each result logged", async () => {
  const { Runtime } = require("../src/runtime");
  const { Settings } = require("../src/settings");
  const dir = tmp();
  const now = Date.now();
  // the visits kept from before the restart: one without a clip today, one with a clip, one from two days ago
  fs.writeFileSync(path.join(dir, "visits.json"), JSON.stringify([
    { id: "20261227100000-3", start: now - 3600e3, end: now - 3590e3, cameras: ["CAMA0001"], kinds: ["person"], clips: [], best: {}, people: null, cars: [], personHits: [], tracks: [] },
    { id: "20261227090000-2", start: now - 7200e3, end: now - 7190e3, cameras: ["CAMB0002"], kinds: ["motion"], clips: [{ id: "c-1", sn: "CAMB0002" }], best: {}, cars: [], personHits: [], tracks: [] },
    { id: "20261225090000-1", start: now - 50 * 3600e3, end: now - 50 * 3600e3, cameras: ["CAMA0001"], kinds: ["motion"], clips: [], best: {}, cars: [], personHits: [], tracks: [] },
  ]));
  const settings = new Settings(dir, { clips: true });
  const b = new EventEmitter();
  Object.assign(b, { devices: new Map(), device: () => null, stations: () => [], snapshotFile: () => null, client: { setCameraMaxLivestreamDuration() {} } });
  const lines = [];
  const rt = new Runtime(b, { dataDir: dir, settings, log: (l) => lines.push(l), makeDetector: () => ({ stop() {}, faceprint: async () => null }) });
  rt.apply(settings.get(), true);
  assert.equal(rt.visits.recent.length, 3, "the visits were kept across the restart");
  const added = [];
  const origAdd = rt.queue.add.bind(rt.queue);
  rt.queue.add = (j) => { added.push(j); };
  assert.equal(rt.recheckAfterStart(), 1);
  assert.deepEqual(added.map((j) => [j.sn, j.visit, j.recheck]), [["CAMA0001", "20261227100000-3", true]], "only today's, only without a clip");
  rt.queue.emit("clip", { id: "x", sn: "CAMA0001", visit: "20261227100000-3" });
  assert.ok(lines.includes("re-check after start: clip found for visit 20261227100000-3"));
  rt.queue.emit("missing", { sn: "CAMA0001", visit: "20261227100000-3" });
  assert.equal(lines.filter((l) => /still no clip/.test(l)).length, 0, "one line per visit");
  rt.queue.add = origAdd;
  rt.stop();
});
