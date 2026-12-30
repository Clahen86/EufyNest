"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { frameHits, best, labelsOf, THRESHOLDS } = require("../src/labels");
const { Detector } = require("../src/detect");
const { Visits } = require("../src/visits");

// one frame's model output: [class, score, box] -> the arrays onnxruntime gives
function out(list, ms = 100) {
  return { num: list.length, ms, classes: list.map((x) => x[0]), scores: list.map((x) => x[1]), boxes: list.flatMap((x) => x[2] || [0.1, 0.1, 0.5, 0.3]) };
}

test("COCO classes (0-79) become person / car / bicycle / motorcycle / animal; the rest is left out", () => {
  const P = [0.6, 0.8, 0.95, 0.9];  // (the person elsewhere in the picture)
  const f = out([[0, 0.9, P], [2, 0.9], [7, 0.9], [3, 0.9], [1, 0.9], [5, 0.9], [16, 0.9], [15, 0.9], [14, 0.9], [17, 0.9], [56, 0.99], [39, 0.99]]);
  const hits = frameHits(f.classes, f.scores, f.boxes, f.num);
  const n = (l) => hits.filter((h) => h.label === l).length;
  assert.equal(n("person"), 1);
  assert.equal(n("car"), 3, "car, truck, bus - never a bicycle or motorcycle (regression 0.15.0)");
  assert.equal(n("bicycle"), 1);
  assert.equal(n("motorcycle"), 1);
  assert.equal(n("animal"), 4, "dog, cat, bird, horse");
  assert.equal(hits.length, 10, "a chair and a bottle are nothing");
});

test("each label has its own threshold - an animal needs more (a crouching person read as a dog at 0.61)", () => {
  const f = out([[0, 0.5], [2, 0.54], [16, 0.61], [16, 0.66]]);
  const hits = frameHits(f.classes, f.scores, f.boxes, f.num);
  assert.deepEqual(hits.map((h) => [h.label, h.score]), [["person", 0.5], ["animal", 0.66]]);
  assert.ok(THRESHOLDS.animal > THRESHOLDS.person);
});

test("the best frame per label: the largest box, then the highest score", () => {
  const small = [0.1, 0.1, 0.2, 0.2], big = [0.1, 0.1, 0.6, 0.5];
  const frames = [out([[0, 0.95, small]]), out([[0, 0.6, big]]), out([[0, 0.7, big]])].map((f) => frameHits(f.classes, f.scores, f.boxes, f.num));
  const b = best(frames);
  assert.equal(b.person.frame, 2, "same big box: the higher score");
  assert.equal(b.person.score, 0.7);
});

test("Eufy's own person still counts when our model saw nothing (Eufy may see better at night)", () => {
  assert.deepEqual(labelsOf({}, ["motion", "person"]), ["person"]);
  assert.deepEqual(labelsOf({ car: {} }, ["motion"]), ["car"]);
  assert.deepEqual(labelsOf({}, ["motion"]), []);
});

test("a clip: at most 17 frames, its own time kept; nothing found is no labels", async () => {
  let n = 0;
  const d = new Detector({ busy: () => false, frames: async () => Array.from({ length: 24 }, () => Buffer.alloc(3)),
                           infer: async () => { n += 1; return out([], 50); } });
  const r = await d.detect("clip.mp4");
  assert.equal(n, 17, "never more than 17 frames (4 a second for 3 s, then 1 a second to 7 s)");
  assert.deepEqual(r.labels, {});
  assert.equal(r.frames, 17);
  assert.equal(d.stats.clips, 1);
  assert.equal(d.stats.per_frame_ms, 50);
});

test("skipped when the CPU is busy - nothing decoded, nothing run", async () => {
  let ran = false;
  const d = new Detector({ busy: () => true, frames: async () => { ran = true; return []; }, infer: async () => { ran = true; } });
  const r = await d.detect("clip.mp4");
  assert.equal(r.skipped, "busy");
  assert.equal(ran, false);
  assert.equal(d.stats.skipped, 1);
});

test("stops at its time limit per clip", async () => {
  const d = new Detector({ busy: () => false, limitMs: 60, frames: async () => Array.from({ length: 8 }, () => Buffer.alloc(3)),
                           infer: async () => { await new Promise((r) => setTimeout(r, 40)); return out([[0, 0.9]]); } });
  const r = await d.detect("clip.mp4");
  assert.equal(r.timeout, true);
  assert.ok(r.frames < 8);
  assert.ok(r.labels.person, "what it found before the limit is kept");
});

test("the visit: labels, 'ingen' when nothing was found, and a big enough detected frame becomes its picture", () => {
  const v = new Visits({ info: () => ({ name: "Garden" }) });
  const a = v.event({ sn: "A", kind: "motion", state: true, at: 1 });
  v.detected(a.id, "A", { labels: {}, ms: 900 });
  let view = v.view(a);
  assert.deepEqual(view.labels, []);
  assert.equal(view.none, true, "nothing on any frame, Eufy no person, no ring: ingen");
  v.detected(a.id, "A", { labels: { person: { score: 0.8, area: 0.04, frame: 5, file: "c1-person" } }, ms: 1300 });
  view = v.view(a);
  assert.deepEqual(view.labels, ["person"]);
  assert.equal(view.none, false);
  assert.equal(a.picture_frame, "c1-person");
  assert.equal(view.detect_ms, 2200);
  const b = v.event({ sn: "A", kind: "person", state: true, at: 10e6 });
  v.detected(b.id, "A", { labels: {}, ms: 1 });
  assert.equal(v.view(b).none, false, "Eufy said person: not 'ingen'");
  v.stop();
});

test("off by default: without a detector the queue only fetches clips", async () => {
  const { Pipeline } = require("../src/pipeline");
  const bridge = new EventEmitter(); bridge.snapshotFile = () => null;
  const queue = Object.assign(new EventEmitter(), { add() {} });
  new Pipeline({ bridge, visits: new Visits(), queue, store: null });
  assert.equal(queue.afterSave, undefined);
});

test("the person's size frame by frame is kept for the visit (growing = towards the camera)", async () => {
  let i = 0;
  const sizes = [null, 0.02, 0.04, 0.08];
  const d = new Detector({ busy: () => false, dense: 0, frames: async () => sizes.map(() => Buffer.alloc(3)),
    infer: async () => { const a = sizes[i++]; return a ? out([[0, 0.9, [0, 0, Math.sqrt(a), Math.sqrt(a)]]]) : out([]); } });
  const r = await d.detect("clip.mp4");
  assert.deepEqual(r.track.map((x) => (x == null ? null : Math.round(x * 100) / 100)), [null, 0.02, 0.04, 0.08]);
  const v = new Visits({ info: () => ({ name: "Garden" }) });
  const a = v.event({ sn: "A", kind: "person", state: true, at: 1 });
  v.detected(a.id, "A", r);
  assert.equal(v.view(a).tracks[0].sn, "A");
  v.stop();
});


test("the car sanity check: tiny or tall-and-narrow 'cars' are dropped, one under a rider is a bicycle", () => {
  const { carCheck } = require("../src/labels");
  const car = (box) => ({ label: "car", box, area: (box[2] - box[0]) * (box[3] - box[1]) });
  assert.equal(carCheck(car([0.5, 0.3, 0.8, 0.6]), []), "car", "a normal car");
  assert.equal(carCheck(car([0.5, 0.5, 0.55, 0.53]), []), null, "too small to be sure");
  assert.equal(carCheck(car([0.3, 0.45, 0.9, 0.55]), []), null, "much taller than wide: not a car");
  const rider = { label: "person", box: [0.2, 0.4, 0.8, 0.6] };
  assert.equal(carCheck(car([0.5, 0.42, 0.9, 0.62]), [rider]), "bicycle", "under a person riding it: a bicycle");
  assert.equal(carCheck(car([0.5, 0.1, 0.9, 0.9]), [rider]), "car", "a person next to a big car: still a car");
  // through frameHits: a bicycle the model called a car, with its rider
  const f = out([[0, 0.9, [0.2, 0.4, 0.8, 0.6]], [2, 0.8, [0.5, 0.42, 0.9, 0.62]]]);
  assert.deepEqual(frameHits(f.classes, f.scores, f.boxes, f.num).map((h) => h.label), ["person", "bicycle"]);
});

test("a dog far off: read at 0.5 in two frames, or at 0.45 when Eufy said pet - once at 0.55 alone it stays out", async () => {
  const mk = (scores) => {
    let i = 0;
    return new Detector({ busy: () => false, frames: async () => scores.map(() => Buffer.alloc(3)),
                          infer: async () => out(scores[i] == null ? [] : [[16, scores[i++]]]) });
  };
  assert.ok((await mk([0.55, 0.52]).detect("c.mp4")).labels.animal, "two frames");
  assert.ok(!(await mk([0.55]).detect("c.mp4")).labels.animal, "one frame under 0.65: a crouching person, maybe");
  assert.ok((await mk([0.7]).detect("c.mp4")).labels.animal, "one sure frame");
  assert.ok((await mk([0.47]).detect("c.mp4", { pet: true })).labels.animal, "Eufy said pet");
  assert.ok(!(await mk([0.47]).detect("c.mp4")).labels.animal);
});

test("frames: 4 a second for the first 3 s, then 1 a second; labels and the crowd give the second, tracks stay 1 a second", async () => {
  const { frameTime } = require("../src/detect");
  assert.deepEqual(Array.from({ length: 17 }, (_v, i) => frameTime(i, 3)),
    [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 4, 5, 6, 7]);
  assert.equal(frameTime(5, 0), 5, "dense 0: 1 a second, as before");
  // two persons from frame 3 (0.75 s) - between two whole seconds - to frame 4: found, their picture at 0.75 s
  let i = 0;
  const d = new Detector({ busy: () => false, frames: async () => Array.from({ length: 17 }, () => Buffer.alloc(3)),
    infer: async () => { const k = i++; return k === 3 || k === 4 ? out([[0, 0.8, [0.1, 0.1, 0.6, 0.3]], [0, 0.7, [0.1, 0.5, 0.6, 0.7]]]) : out([]); } });
  const r = await d.detect("clip.mp4");
  assert.equal(r.labels.person.frame, 0.75);
  assert.equal(r.persons.length, 2);
  assert.equal(r.persons[0].frame, 0.75);
  assert.equal(r.personFrames.length, 8, "0..7 s, 1 a second");
  assert.equal(r.track.length, 8);
  assert.equal(r.carFrames.length, 8);
});

test("a still picture is one frame, its second 0", async () => {
  let n = 0;
  const d = new Detector({ busy: () => false, frames: async () => [Buffer.alloc(3)], infer: async () => { n += 1; return out([[0, 0.9]]); } });
  const r = await d.detect("event.jpg");
  assert.equal(n, 1);
  assert.equal(r.labels.person.frame, 0);
  assert.deepEqual(r.personFrames.length, 1);
});

test("an animal read low: only a cat or a dog, never a box over most of the picture (a person at the door as a 'bird')", async () => {
  const mk = (cls, box) => new Detector({ busy: () => false, frames: async () => [0, 1, 2].map(() => Buffer.alloc(3)),
                                         infer: async () => out([[cls, 0.55, box]]) });
  assert.ok((await mk(16, [0.4, 0.4, 0.7, 0.6]).detect("c.mp4")).labels.animal, "a dog in three frames at 0.55");
  assert.ok(!(await mk(14, [0.4, 0.4, 0.7, 0.6]).detect("c.mp4")).labels.animal, "a bird at 0.55: no");
  assert.ok(!(await mk(16, [0.02, 0.05, 0.98, 0.9]).detect("c.mp4")).labels.animal, "a 'dog' filling the picture: no");
  const sure = new Detector({ busy: () => false, frames: async () => [Buffer.alloc(3)], infer: async () => out([[14, 0.8]]) });
  assert.ok((await sure.detect("c.mp4")).labels.animal, "a sure bird still counts");
});

test("a person walking in front of a car far behind is not riding it - still a car", () => {
  const { carCheck } = require("../src/labels");
  const car = { label: "car", box: [0.08, 0.39, 0.56, 0.73], area: 0.48 * 0.34 };
  assert.equal(carCheck(car, [{ label: "person", box: [0.19, 0.52, 1.0, 0.74] }]), "car");
});

test("0.25.3: the whole clip is read - Let spreads its 17 frames, Normal/Høj 2 a second (a second person at 12 s was missed)", async () => {
  const { frameTime, scanStep } = require("../src/detect");
  const recog = require("../src/recognition");
  assert.deepEqual(recog.clipScan({ level: "low", parts: {} }), { spread: true, max: 17 });
  assert.deepEqual(recog.clipScan({ level: "normal", parts: {} }), { step: 0.5, max: 40 });
  assert.deepEqual(recog.clipScan({ level: "high", parts: {} }), { step: 0.5, max: 60 });
  assert.deepEqual(recog.clipScan({ level: "custom", parts: { bodyplus: true } }), { step: 0.5, max: 40 });
  // Let: a 20 s clip - 12 frames in the first 3 s, then 5 spread to its end (every 4 s): 3, 7, 11, 15, 19
  const st = scanStep({ spread: true, max: 17 }, 3, 20);
  assert.equal(st, 4);
  assert.deepEqual(Array.from({ length: 17 }, (_v, i) => frameTime(i, 3, st)).slice(12), [3, 7, 11, 15, 19]);
  assert.equal(scanStep({ spread: true, max: 17 }, 3, 7), 1, "a short clip: 1 a second, as before");
  assert.equal(scanStep({ spread: true, max: 17 }, 3, null), 1, "length unknown: as before");
  // Normal: 2 a second - a 20 s clip is read to its end (12 + 34 frames, under 40 → 3 + 14 s … the cap at 40 reaches 17 s)
  assert.deepEqual(Array.from({ length: 16 }, (_v, i) => frameTime(i, 3, 0.5)).slice(12), [3, 3.5, 4, 4.5]);
  // the detector: Let with a 20 s clip asks ffmpeg for every 16th of 4 a second, and the person at 15 s is found at 15 s
  let asked = null, i = 0;
  const d = new Detector({ busy: () => false, frames: async () => Array.from({ length: 17 }, () => Buffer.alloc(3)),
    infer: async () => (i++ === 15 ? out([[0, 0.8, [0.1, 0.1, 0.6, 0.3]]]) : out([])) });
  d._duration = async () => 20;
  d.scan = { spread: true, max: 17 };
  const origFrames = d.frames.bind(d);
  d.frames = (file, step) => { asked = step; return origFrames(file, step); };
  const r = await d.detect("c.mp4");
  assert.equal(asked, 4);
  assert.equal(r.labels.person.frame, 15);
});
