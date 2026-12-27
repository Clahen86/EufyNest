"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { Visits } = require("../src/visits");
const { ClipQueue, ClipStore } = require("../src/clips");
const { ClipFetcher } = require("../src/fetch");
const { Pipeline } = require("../src/pipeline");

function clock(start = 1_000_000) {
  let t = start; const timers = [];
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
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-clips-"));
const INFO = { A: { name: "Garden", snapshot_at: 1 }, B: { name: "Front", snapshot_at: 5 }, D: { name: "Doorbell", doorbell: true } };

test("events close together from several cameras are one visit, in the order they were seen", async () => {
  const c = clock();
  const v = new Visits({ gapMs: 90e3, info: (sn) => INFO[sn], ...c });
  const told = [];
  v.on("visit", (x) => told.push(x));
  v.event({ sn: "A", kind: "motion", state: true, at: c.now() });
  await c.advance(30e3);
  v.event({ sn: "B", kind: "person", state: true, at: c.now() });
  await c.advance(30e3);
  v.event({ sn: "D", kind: "ring", state: true, at: c.now() });
  const last = told.at(-1);
  assert.equal(new Set(told.map((x) => x.id)).size, 1, "one visit, told again on each change");
  assert.deepEqual(last.cameras.map((x) => x.name), ["Garden", "Front", "Doorbell"]);
  assert.equal(last.rang, true);
  assert.equal(last.picture, "D", "the doorbell's picture first");
  await c.advance(91e3);
  assert.equal(told.at(-1).open, false, "closed after the gap");
  v.event({ sn: "A", kind: "motion", state: true, at: c.now() });
  assert.notEqual(told.at(-1).id, last.id, "a new visit after the gap");
});

test("without a doorbell, the newest picture is the visit's", () => {
  const v = new Visits({ info: (sn) => INFO[sn] });
  v.event({ sn: "A", kind: "motion", state: true, at: 1 });
  const x = v.event({ sn: "B", kind: "motion", state: true, at: 2 });
  assert.equal(v.view(x).picture, "B");
  v.stop();
});

test("the queue fetches one clip at a time, after the event, and asks again when it isn't there yet", async () => {
  const c = clock();
  const store = new ClipStore(tmp(), { now: c.now });
  let asked = 0, saving = 0, most = 0;
  const fetcher = {
    busy: () => false,
    async find() { asked += 1; return asked >= 3 ? { storage_path: "p", cipher_id: 0 } : null; },
    async save(_sn, _row, file) { saving += 1; most = Math.max(most, saving); fs.writeFileSync(file, "x"); saving -= 1; return { bytes: 1, seconds: 10 }; },
  };
  const q = new ClipQueue(fetcher, store, { retryMs: [15e3, 30e3], settleMs: 10e3, ...c });
  const got = [];
  q.on("clip", (x) => got.push(x));
  q.add({ sn: "T8173P0000000002", start: c.now(), end: c.now() + 5e3, visit: "v1" });
  await c.advance(9e3);
  assert.equal(asked, 0, "not before the HomeBase has written it");
  await c.advance(2e3);
  assert.equal(asked, 1);
  await c.advance(60e3);
  assert.equal(asked, 3);
  assert.equal(got.length, 1);
  assert.equal(got[0].visit, "v1");
  assert.ok(fs.existsSync(store.file(got[0].id)));
  assert.equal(most, 1);
});

test("gives up after its retries, and waits while the camera is live", async () => {
  const c = clock();
  let live = true;
  const q = new ClipQueue({ busy: () => live, async find() { return null; }, async save() {} }, new ClipStore(tmp(), { now: c.now }),
    { retryMs: [1e3], settleMs: 1e3, ...c });
  const missing = [];
  q.on("missing", (j) => missing.push(j));
  q.add({ sn: "T8173P0000000002", start: c.now(), end: c.now() });
  await c.advance(10e3);
  assert.equal(missing.length, 0, "still waiting: the camera is live");
  live = false;
  await c.advance(10e3);
  assert.equal(missing.length, 1);
});

test("clips go after their hours, and never take more than the cap - oldest first", () => {
  const dir = tmp();
  let now = Date.now();
  const store = new ClipStore(dir, { hours: 24, maxMb: 1, now: () => now });
  const put = (name, kb, hoursAgo) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, Buffer.alloc(kb * 1024));
    const t = (now - hoursAgo * 3600e3) / 1000;
    fs.utimesSync(f, t, t);
  };
  put("old.mp4", 10, 25);
  put("a.mp4", 400, 3);
  put("b.mp4", 400, 2);
  put("c.mp4", 400, 1);
  const gone = store.prune();
  assert.ok(gone.includes("old.mp4"), "older than 24 h");
  assert.ok(gone.includes("a.mp4"), "over 1 MB: the oldest went");
  assert.deepEqual(store.files().map((f) => f.name), ["b.mp4", "c.mp4"]);
  assert.ok(store.bytes() <= 1024 * 1024);
});

test("the clip of the event is the one overlapping it; the mp4 is made by copying video and sound", async () => {
  const bridge = new EventEmitter();
  const t0 = Date.parse("2026-12-25T20:50:44Z");
  bridge.queryClips = async () => [
    { device_sn: "X", start_time: "2026-12-25T20:40:00.000Z", end_time: "2026-12-25T20:40:20.000Z", storage_path: "old", cipher_id: 0 },
    { device_sn: "X", start_time: "2026-12-25T20:50:44.000Z", end_time: "2026-12-25T20:51:01.000Z", storage_path: "this", cipher_id: 0 },
  ];
  const video = new PassThrough(), audio = new PassThrough();
  let finish;
  bridge.download = async () => ({ meta: { videoCodec: 0, videoFPS: 15, audioCodec: 1 }, video, audio, finished: new Promise((r) => { finish = r; }) });
  bridge.cancelDownload = async () => {};
  let args;
  const spawnFn = (_cmd, a) => {
    args = a;
    const p = new EventEmitter();
    p.stdio = [null, null, new PassThrough(), new PassThrough(), new PassThrough()];
    p.stderr = p.stdio[2];
    p.stdio[3].on("finish", () => { fs.writeFileSync(a.at(-1), "mp4"); setImmediate(() => p.emit("exit", 0)); });
    p.kill = () => {};
    return p;
  };
  const f = new ClipFetcher(bridge, null, { spawnFn });
  const row = await f.find("X", t0 - 30e3, t0 + 20e3);
  assert.equal(row.storage_path, "this");
  const file = path.join(tmp(), "c.mp4");
  const p = f.save("X", row, file);
  await new Promise(setImmediate);
  video.end(Buffer.from([0, 0, 0, 1])); audio.end();
  finish();
  const got = await p;
  assert.equal(got.seconds, 17);
  assert.ok(fs.existsSync(file) && !fs.existsSync(`${file}.tmp`));
  assert.ok(args.includes("copy") && args.includes("aac_adtstoasc"), "copied, with sound");
  assert.ok(!args.includes("libx264"), "never re-encoded");
});

test("the pipeline: an event's end queues its clip with its visit; clips off queues nothing", async () => {
  const c = clock();
  const bridge = new EventEmitter();
  bridge.snapshotFile = () => null;
  const visits = new Visits({ info: (sn) => INFO[sn], ...c });
  const jobs = [];
  const queue = Object.assign(new EventEmitter(), { add: (j) => jobs.push(j) });
  new Pipeline({ bridge, visits, queue, store: null, ...c });
  bridge.emit("event", { sn: "A", kind: "motion", state: true, at: c.now() });
  await c.advance(8e3);
  bridge.emit("event", { sn: "A", kind: "motion", state: false, at: c.now() });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].visit, visits.list()[0].id);
  assert.equal(jobs[0].end - jobs[0].start, 8e3);
  bridge.emit("event", { sn: "B", kind: "motion", state: true, at: c.now() });
  await c.advance(61e3);
  assert.equal(jobs.length, 2, "an end Eufy never told is taken after a minute");

  const b2 = new EventEmitter(); b2.snapshotFile = () => null;
  const v2 = new Visits({ ...c });
  new Pipeline({ bridge: b2, visits: v2, queue: null, store: null, ...c });
  b2.emit("event", { sn: "A", kind: "motion", state: true, at: c.now() });
  b2.emit("event", { sn: "A", kind: "motion", state: false, at: c.now() });
  assert.equal(v2.list().length, 1, "basic mode still has visits");
});

test("regression: a visit never takes the previous event's snapshot - only one from its own start on", () => {
  const dir = tmp();
  const store = new ClipStore(dir);
  const snaps = { A: path.join(dir, "snapA.jpg") };
  fs.writeFileSync(snaps.A, "OLD");
  let snapAt = 1000;  // the camera's last picture: from an earlier visit
  const bridge = new EventEmitter();
  bridge.snapshotFile = (sn) => snaps[sn];
  bridge.device = (sn) => ({ sn, name: "Fordør", snapshot_at: snapAt });
  const c = clock(240000);
  const visits = new Visits({ info: (sn) => bridge.device(sn), ...c });
  new Pipeline({ bridge, visits, queue: null, store, ...c });
  const told = [];
  visits.on("visit", (v) => told.push({ ready: v.picture_ready }));
  bridge.emit("event", { sn: "A", kind: "person", state: true, at: c.now() });
  assert.equal(told.at(-1).ready, false, "the old picture isn't the visit's");
  assert.ok(!fs.existsSync(store.file(visits.list()[0].id, "jpg")), "and it isn't copied as the visit's picture");
  fs.writeFileSync(snaps.A, "NEW");
  snapAt = c.now() + 3000;  // Eufy fetched this event's picture
  bridge.emit("snapshot", "A", snapAt);
  assert.equal(told.at(-1).ready, true);
  assert.equal(fs.readFileSync(store.file(visits.list()[0].id, "jpg"), "utf8"), "NEW");
  visits.stop();
});

test("a face from the visit's own picture: no clip on the HomeBase, still \"Who is it?\"", async () => {
  const dir = tmp();
  const store = new ClipStore(dir);
  const snaps = { A: path.join(dir, "snapA.jpg") };
  fs.writeFileSync(snaps.A, "PIC");
  const bridge = new EventEmitter();
  bridge.snapshotFile = (sn) => snaps[sn];
  const c = clock(240000);
  bridge.device = (sn) => ({ sn, name: "Fordør", snapshot_at: c.now() + 1000 });
  const visits = new Visits({ info: (sn) => bridge.device(sn), ...c });
  let ok = false;
  const searched = [];
  const faces = {
    teachable: () => ok,
    fromClip: async (vid, sn, file) => { searched.push({ vid, sn, pic: fs.readFileSync(file, "utf8") }); ok = true; return true; },
    people: () => [{ name: null, source: "builtin" }],
  };
  new Pipeline({ bridge, visits, queue: null, store, faces, ...c });
  bridge.emit("event", { sn: "A", kind: "person", state: true, at: c.now() });
  bridge.emit("snapshot", "A");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(searched.length, 1, "the picture searched once");
  assert.deepEqual([searched[0].sn, searched[0].pic], ["A", "PIC"]);
  assert.equal(visits.list()[0].teachable, true);
  bridge.emit("snapshot", "A");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(searched.length, 1, "not again for the same visit");
  visits.stop();
});
