"use strict";
// 0.26.0: brighter night crops, a harder look for Eufy's pet, and plates on every car within the camera's own view.
const test = require("node:test");
const assert = require("node:assert");
const { brighten, lightStats, cropFit, unfit, frameChange } = require("../src/image");
const { viewsOf, carTracks } = require("../src/tracks");
const { Detector, W, H } = require("../src/detect");
const { Pipeline } = require("../src/pipeline");

function out(list, ms = 10) {
  return { num: list.length, ms, classes: list.map((x) => x[0]), scores: list.map((x) => x[1]), boxes: list.flatMap((x) => x[2]) };
}
// a picture w x h whose pixels go from `a` to `b` (luma) - a crop with some contrast
function ramp(w, h, a, b) {
  const buf = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) buf.fill(Math.round(a + ((b - a) * (i % w)) / (w - 1)), 3 * i, 3 * i + 3);
  return buf;
}

// ---- 1. night crops ----

test("a dark crop (night, IR) comes out brighter; a bright one is the same buffer, untouched", () => {
  const dark = ramp(64, 48, 8, 70);
  const lit = brighten(dark);
  assert.notStrictEqual(lit, dark);
  assert.ok(lightStats(lit).mean > lightStats(dark).mean + 40, `${lightStats(dark).mean} -> ${lightStats(lit).mean}`);
  assert.ok(lightStats(lit).hi - lightStats(lit).lo > lightStats(dark).hi - lightStats(dark).lo, "more contrast too");
  const day = ramp(64, 48, 90, 200);
  assert.strictEqual(brighten(day), day, "daylight: never changed");
  // a dark picture with something already lit in it (the IR-lit face, the reflecting plate): left alone
  const ir = ramp(64, 48, 10, 60); ir.fill(250, 0, 64 * 3 * 4);
  assert.strictEqual(brighten(ir), ir);
});

test("the black padding round a fitted crop is left out of the light and stays black", () => {
  const day = ramp(32, 32, 100, 180), padded = Buffer.concat([day, Buffer.alloc(day.length * 3)]);
  assert.strictEqual(brighten(padded), padded, "a bright crop in a lot of black padding isn't 'dark'");
  const dark = Buffer.concat([ramp(32, 32, 10, 60), Buffer.alloc(32 * 32 * 3)]);
  const lit = brighten(dark);
  assert.ok(lit.subarray(32 * 32 * 3).every((x) => x === 0));
  const flat = Buffer.alloc(300, 40);
  assert.ok(brighten(flat)[0] > 40, "a flat dark crop gets lighter, never black");
});

test("a crop fitted into the model's picture keeps its shape, and a box found in it maps back", () => {
  const rgb = ramp(W, H, 0, 255);
  const fit = cropFit(rgb, W, H, [0.5, 0.25, 1, 0.5], W, H);  // 104 x 117 px -> taller than wide: padded at the sides
  assert.equal(fit.rgb.length, W * H * 3);
  assert.ok(fit.ox > 0 && fit.oy === 0, "padding left and right, not stretched");
  assert.ok(Math.abs(fit.nw / fit.nh - fit.cw / fit.ch) < 0.02);
  assert.equal(fit.rgb[0], 114, "grey padding");
  const back = unfit([0, fit.ox / W, 1, (fit.ox + fit.nw) / W], fit, W, H, W, H);
  assert.ok(back.every((v, i) => Math.abs(v - [0.5, 0.25, 1, 0.5][i]) < 0.01), JSON.stringify(back));
  assert.equal(unfit([0.4, 0, 0.6, 0.02], fit, W, H, W, H), null, "a box in the padding: nothing");
});

// ---- 3c. the camera switching its view ----

test("a view switch: the whole picture changes, or every box jumps at once - not a person walking", () => {
  const a = ramp(64, 36, 0, 255), b = Buffer.from(a).reverse();
  assert.ok(frameChange(a, b) > 0.65);
  const walk = Buffer.from(a); walk.fill(0, 0, Math.floor(walk.length / 15) * 3);
  assert.ok(frameChange(a, walk) < 0.3);
  assert.deepEqual(viewsOf([0, 0.1, 0.9, 0.1], []), [0, 0, 1, 1]);
  const car = [0.3, 0.0, 0.9, 0.5], other = [0.4, 0.6, 0.6, 0.8];
  const wide = [[0.5, 0.1, 0.7, 0.3], [0.55, 0.6, 0.65, 0.7]];
  assert.deepEqual(viewsOf([], [[car, other], [car, other], wide, wide]), [0, 0, 1, 1], "both boxes jumped");
  assert.deepEqual(viewsOf([], [[car], [[0.5, 0.1, 0.7, 0.3]]]), [0, 0], "one box alone: a car driving, maybe");
  assert.deepEqual(viewsOf([], [[car, other], [car, [0.4, 0.3, 0.6, 0.5]]]), [0, 0], "the parked car stayed: no switch");
});

test("every car followed within its view: the parked car shrinking at the switch is parked, not 'left'", () => {
  const close = { box: [0.2, 0.0, 0.95, 0.55], area: 0.41, score: 0.9 }, far = { box: [0.5, 0.1, 0.7, 0.3], area: 0.04, score: 0.8 };
  const at = [0, 1, 2, 3, 4, 5];
  const hits = [[close], [close], [close], [far], [far], [far]];
  const cars = carTracks(hits, at, [0, 0, 0, 1, 1, 1]);
  assert.equal(cars.length, 2, "the same car in each view: two tracks, never joined across the switch");
  assert.deepEqual(cars.map((c) => c.motion), ["parked", "parked"]);
  assert.deepEqual(cars.map((c) => [c.from, c.to]), [[0, 2], [3, Infinity]]);
  assert.equal(cars[0].cut, true, "touches the picture's edge in every frame");
  assert.equal(cars[1].cut, false);
  // without the view switch, the old reading of the same boxes: it "left"
  const { carMotion } = require("../src/tracks");
  assert.equal(carMotion(hits.map((h) => h[0].box)), "left");
  // a car really driving off within one view (its box moving while seen) still leaves
  const go = (k) => ({ ...far, box: [far.box[0], far.box[1] + 0.1 * k, far.box[2], far.box[3] + 0.1 * k] });
  const going = carTracks([[go(0)], [go(1)], [go(2)], [], [], []], at, [0, 0, 0, 0, 0, 0]);
  assert.equal(going[0].motion, "left");
  assert.equal(going[0].gone, 2);
});

test("detect gives every car (largest first) and the views when the picture switched", async () => {
  const big = [0.2, 0.0, 0.95, 0.55], small = [0.45, 0.6, 0.6, 0.8];
  const a = ramp(W, H, 0, 255), b = Buffer.from(a).reverse();
  let i = 0;
  const d = new Detector({ busy: () => false, dense: 0, frames: async () => [a, a, a, b, b],
    infer: async () => (i++ < 3 ? out([[2, 0.9, big], [2, 0.8, small]]) : out([[2, 0.9, [0.5, 0.1, 0.7, 0.3]]])) });
  const r = await d.detect("clip.mp4");
  assert.deepEqual(r.views, [0, 0, 0, 1, 1]);
  assert.equal(r.cars.length, 3);
  assert.deepEqual(r.cars[0].box, big);
  assert.deepEqual(r.cars.map((c) => [c.view, c.motion]), [[0, "parked"], [1, null], [0, "parked"]], "the far view's 2 frames: too little to tell");
  assert.deepEqual(r.labels.car.box, big, "the visit's car as before: the largest");
});

// ---- 2. Eufy's pet: a closer look at the feet ----

test("Eufy said pet and nothing was found: the persons' feet are read again upscaled - a small dog found there", async () => {
  const person = [0.2, 0.4, 0.9, 0.5];
  const frames = () => [0, 1, 2].map(() => ramp(W, H, 90, 170));
  const mk = () => {
    const calls = [];
    const d = new Detector({ busy: () => false, dense: 0, frames: async () => frames(),
      infer: async (rgb) => { calls.push(rgb); return calls.length <= 3 ? out([[0, 0.9, person]]) : out([[16, 0.5, [0.5, 0.4, 0.9, 0.6]]]); } });
    return { d, calls };
  };
  const no = mk();
  const r0 = await no.d.detect("clip.mp4");
  assert.equal(no.calls.length, 3, "without Eufy's pet: as before, no second look");
  assert.ok(!r0.labels.animal);
  const yes = mk();
  const r = await yes.d.detect("clip.mp4", { pet: true });
  assert.equal(yes.calls.length, 6, "the 3 largest persons' feet, one look each");
  assert.ok(r.labels.animal, "the dog at the feet");
  assert.equal(r.labels.animal.species, "dog");
  const [y0, x0, y1, x1] = r.labels.animal.box;
  assert.ok(y0 > 0.6 && y1 <= 1 && x0 > 0.3 && x1 < 0.6, `in the frame, by the feet: ${r.labels.animal.box}`);
  assert.ok(r.labels.animal.area < 0.02, "small, as it is in the frame");
});

test("an animal found in the first look: no second one, even with Eufy's pet", async () => {
  let n = 0;
  const d = new Detector({ busy: () => false, dense: 0, frames: async () => [0, 1].map(() => ramp(W, H, 90, 170)),
    infer: async () => { n += 1; return out([[0, 0.9, [0.2, 0.4, 0.9, 0.5]], [16, 0.8, [0.7, 0.6, 0.9, 0.7]]]); } });
  const r = await d.detect("clip.mp4", { pet: true });
  assert.equal(n, 2);
  assert.ok(r.labels.animal);
});

// ---- 3d. plates: the car at its own shape, within its view ----

test("plates: the car crop is padded to 640x384 (not stretched), dark ones brightened, frames kept within the car's view", async () => {
  const d = new Detector({ busy: () => false });
  const secs = [], sent = [];
  d._plateCrop = async (_f, sec) => { secs.push(sec); return { rgb: ramp(320, 384, 10, 60), w: 320, h: 384 }; };
  d._start = async () => {};
  // one real plate, and Eufy's logo top left of the frame (the box in the car's own pixels: 0..320 wide)
  d._ask = async (msg) => { sent.push(Buffer.from(msg.rgb, "base64")); return { ok: true, reads: [{ text: "AB12345", conf: 0.9, box: [100, 300, 80, 20] }, { text: "XY11111", conf: 0.9, box: [0, 0, 60, 20] }] }; };
  const reads = await d.readPlates("clip.mp4", 2, [0, 0, 0.5, 0.5], { from: 0, to: 2 });
  assert.deepEqual(secs.sort(), [0.5, 1, 1.5, 2].sort(), "never past the view switch (2.5, 3, 3.5 left out)");
  const rgb = sent[0];
  assert.equal(rgb.length, 640 * 384 * 3);
  assert.equal(rgb[3 * 400], 114, "grey beside the car - its shape kept");
  assert.ok(rgb[3 * 100] > 60, "the dark car brightened");
  assert.deepEqual([...new Set(reads.map((r) => r.text))], ["AB12345"], "the stamp corner mapped with the car's own size");
});

// ---- 3a/b/e. the pipeline: every car tried, parked ones per view ----

const mkPipe = () => {
  const plates = [];
  const p = new Pipeline({ bridge: { on() {} }, visits: { on() {}, plate: (_id, _sn, read) => plates.push(read) }, now: () => 1e12 });
  return { p, plates };
};

test("plates on every car, largest first: a car cut off by the edge is skipped, the one with no plate gives way", async () => {
  const { p, plates } = mkPipe();
  const tried = [];
  const side = { box: [0.2, 0, 0.95, 0.55], area: 0.41, frame: 1, cut: true, from: 0, to: 2 };
  const noPlate = { box: [0.4, 0.6, 0.6, 0.8], area: 0.04, frame: 1, cut: false, from: 0, to: 2 };
  const good = { box: [0.5, 0.3, 0.6, 0.45], area: 0.015, frame: 4, cut: false, from: 3, to: Infinity };
  const never = { box: [0.5, 0.8, 0.55, 0.9], area: 0.005, frame: 4, cut: false, from: 3, to: Infinity };
  p.detector = {
    readPlates: async (_f, frame, box, view) => { tried.push([box, view]); return box === good.box ? [{ text: "AB12345", conf: 0.9 }, { text: "AB12345", conf: 0.85 }] : []; },
    colourOf: async (_f, _s, box) => (box === good.box ? "blue" : "white"),
  };
  await p._plate({ id: "v1" }, "A", "c.mp4", side, false, "c1", [side, noPlate, good, never]);
  assert.deepEqual(tried.map((t) => t[0]), [noPlate.box, good.box], "the cut-off car not tried; stopped at the sure read");
  assert.deepEqual(tried[1][1], { from: 3, to: Infinity }, "each car's own view");
  assert.equal(plates[0].plate, "AB12345");
  assert.equal(plates[0].colour, "blue", "the colour of the car whose plate was read");
  // only cut-off cars: the largest is still tried (as before)
  tried.length = 0;
  await p._plate({ id: "v2" }, "A", "c.mp4", side, false, "c2", [side, { ...side, area: 0.2 }]);
  assert.equal(tried.length, 1);
  // no cars list (an older detector): the one car, as before
  tried.length = 0;
  await p._plate({ id: "v3" }, "A", "c.mp4", good, false, "c3");
  assert.deepEqual(tried.map((t) => t[0]), [good.box]);
});

test("parked cars per view: parked in both views is parked; a parked largest car gives way to the one that moved", () => {
  const { p } = mkPipe();
  const close = { box: [0.2, 0, 0.95, 0.55], area: 0.41, score: 0.9, frame: 1, motion: "parked" };
  const far = { box: [0.5, 0.1, 0.7, 0.3], area: 0.04, score: 0.8, frame: 4, motion: "parked" };
  const res = { labels: { car: { box: close.box, area: 0.41, frame: 1 } }, cars: [close, far], carFrames: [close.box, close.box, close.box, far.box, far.box, far.box] };
  assert.equal(p._parkedCar("A", res, false), true, "both views: the same parked car");
  // a picture later, in the wide view: its spot is known
  assert.equal(p._parkedCar("A", { labels: { car: { box: far.box } }, cars: [{ ...far, motion: null }] }, true), true);
  const moving = { box: [0.4, 0.6, 0.6, 0.8], area: 0.04, score: 0.7, frame: 2, motion: "arrived" };
  const res2 = { labels: { car: { box: close.box, area: 0.41, frame: 1 } }, cars: [{ ...close }, moving] };
  assert.equal(p._parkedCar("A", res2, false), false);
  assert.deepEqual(res2.labels.car.box, moving.box, "the visit's car is the one that came");
  assert.deepEqual(res2.cars, [moving]);
});

test("no false 'drove' at the view switch: the cars' own motion decides, not the largest box per frame", () => {
  const { p } = mkPipe();
  let drove = 0;
  p.visits.drove = () => { drove += 1; };
  p.context = () => ({ saved: ["AB12345"] });
  const car = [0.2, 0, 0.95, 0.55], far = [0.5, 0.1, 0.7, 0.3];
  const v = { id: "v", start: 1e12, cars: [{ plate: "AB12345" }], people: [{ name: "Bo" }] };
  p._drove(v, { sn: "A", start: 1e12 }, { carFrames: [car, car, car, far, null, null], cars: [] });
  assert.equal(drove, 0);
  p._drove(v, { sn: "A", start: 1e12 }, { carFrames: [car, car, car, far, null, null], cars: [{ box: far, motion: "left", gone: 4 }] });
  assert.equal(drove, 1, "a car leaving within its view still counts");
});
