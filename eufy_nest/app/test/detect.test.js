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

test("COCO classes become person / car / bicycle / motorcycle / animal; the rest is left out", () => {
  const P = [0.6, 0.8, 0.95, 0.9];  // (the person elsewhere in the picture)
  const f = out([[1, 0.9, P], [3, 0.9], [8, 0.9], [4, 0.9], [2, 0.9], [6, 0.9], [18, 0.9], [17, 0.9], [16, 0.9], [19, 0.9], [62, 0.99], [44, 0.99]]);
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
  const f = out([[1, 0.5], [3, 0.54], [18, 0.61], [18, 0.66]]);
  const hits = frameHits(f.classes, f.scores, f.boxes, f.num);
  assert.deepEqual(hits.map((h) => [h.label, h.score]), [["person", 0.5], ["animal", 0.66]]);
  assert.ok(THRESHOLDS.animal > THRESHOLDS.person);
});

test("the best frame per label: the largest box, then the highest score", () => {
  const small = [0.1, 0.1, 0.2, 0.2], big = [0.1, 0.1, 0.6, 0.5];
  const frames = [out([[1, 0.95, small]]), out([[1, 0.6, big]]), out([[1, 0.7, big]])].map((f) => frameHits(f.classes, f.scores, f.boxes, f.num));
  const b = best(frames);
  assert.equal(b.person.frame, 2, "same big box: the higher score");
  assert.equal(b.person.score, 0.7);
});

test("Eufy's own person still counts when our model saw nothing (Eufy may see better at night)", () => {
  assert.deepEqual(labelsOf({}, ["motion", "person"]), ["person"]);
  assert.deepEqual(labelsOf({ car: {} }, ["motion"]), ["car"]);
  assert.deepEqual(labelsOf({}, ["motion"]), []);
});

test("a clip: at most 8 frames, its own time kept; nothing found is no labels", async () => {
  let n = 0;
  const d = new Detector({ busy: () => false, frames: async () => Array.from({ length: 12 }, () => Buffer.alloc(3)),
                           infer: async () => { n += 1; return out([], 50); } });
  const r = await d.detect("clip.mp4");
  assert.equal(n, 8, "never more than 8 frames");
  assert.deepEqual(r.labels, {});
  assert.equal(r.frames, 8);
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
                           infer: async () => { await new Promise((r) => setTimeout(r, 40)); return out([[1, 0.9]]); } });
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
  const d = new Detector({ busy: () => false, frames: async () => sizes.map(() => Buffer.alloc(3)),
    infer: async () => { const a = sizes[i++]; return a ? out([[1, 0.9, [0, 0, Math.sqrt(a), Math.sqrt(a)]]]) : out([]); } });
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
  const f = out([[1, 0.9, [0.2, 0.4, 0.8, 0.6]], [3, 0.8, [0.5, 0.42, 0.9, 0.62]]]);
  assert.deepEqual(frameHits(f.classes, f.scores, f.boxes, f.num).map((h) => h.label), ["person", "bicycle"]);
});

test("a dog far off: read at 0.5 in two frames, or at 0.45 when Eufy said pet - once at 0.55 alone it stays out", async () => {
  const mk = (scores) => {
    let i = 0;
    return new Detector({ busy: () => false, frames: async () => scores.map(() => Buffer.alloc(3)),
                          infer: async () => out(scores[i] == null ? [] : [[18, scores[i++]]]) });
  };
  assert.ok((await mk([0.55, 0.52]).detect("c.mp4")).labels.animal, "two frames");
  assert.ok(!(await mk([0.55]).detect("c.mp4")).labels.animal, "one frame under 0.65: a crouching person, maybe");
  assert.ok((await mk([0.7]).detect("c.mp4")).labels.animal, "one sure frame");
  assert.ok((await mk([0.47]).detect("c.mp4", { pet: true })).labels.animal, "Eufy said pet");
  assert.ok(!(await mk([0.47]).detect("c.mp4")).labels.animal);
});
