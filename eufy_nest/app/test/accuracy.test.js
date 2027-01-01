"use strict";
/**
 * 0.27: more precise for people, animals and cars - low persons kept only when followed and moving, tracks kept across a
 * short gap, a second box inside another person's track dropped, prints never compared across the night picture (and
 * SigLIP2 on Høj), a second look for the household's own animal, parked cars on a turning camera, the car's colour from
 * its lookup (none at night), a car driving off while the camera turns, and the clip's last frame. Made-up boxes and
 * names (Anna, Bo, Cy, Rex) only.
 */
const test = require("node:test");
const assert = require("node:assert");
const { Detector, W, H } = require("../src/detect");
const T = require("../src/tracks");
const { clipPeople, trackVerdict, TRACK_STRONG, ONE_CLIP_STRONG } = require("../src/across");
const { isIR, movingBoxes } = require("../src/image");
const { Pipeline, colourWord } = require("../src/pipeline");
const { Visits } = require("../src/visits");
const { Animals } = require("../src/animals");

function out(list) {
  return { num: list.length, ms: 1, classes: list.map((x) => x[0]), scores: list.map((x) => x[1]), boxes: list.flatMap((x) => x[2]) };
}
/** A clip of frames: per frame a list of [class, score, box]; `rgb` the frames' pictures (default: tiny, nothing to measure). */
function clip(frames, { rgb = null, ...opts } = {}) {
  let i = 0;
  return new Detector({ busy: () => false, frames: async () => (rgb || frames.map(() => Buffer.alloc(3))), infer: async () => out(frames[i++] || []), ...opts });
}
const P = (s, b) => [0, s, b];
const walker = (k) => [0.3, 0.1 + k * 0.06, 0.8, 0.2 + k * 0.06];       // walking left to right, 0.06 a frame
const SPOT = [0.91, 0.68, 0.99, 0.73];                                  // the doorbell's fixed spot
const unit = (v) => { const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };

// ---- 1: low persons ----------------------------------------------------------------------------------------------

test("a low person (0.35-0.5) followed and moving counts; the doorbell's still spot never does", async () => {
  const r = await clip([0, 1, 2, 3, 4].map((k) => [P(0.42, walker(k))])).detect("c.mp4");
  assert.equal(r.persons.length, 1, "a person far off, scoring low but walking");
  assert.ok(r.labels.person);
  const still = await clip([0, 1, 2, 3, 4, 5].map((k) => [P(0.38 + (k % 2) * 0.02, SPOT.map((v, j) => v + (j === 2 && k % 2 ? 0.003 : 0)))])).detect("c.mp4");
  assert.equal(still.persons.length, 0);
  assert.equal(still.labels.person, undefined, "the still spot stays out");
});

test("low persons: too short, a strip at the side, on a surer box, inside a car, across a view switch - all out", () => {
  const run = (frames, views = null) => { const h = frames.map((f) => f.map((x) => ({ ...x }))); T.lowPersons(h, views, 0.5); return h.map((f) => f.filter((x) => x.label === "person").length); };
  const lo = (b, s = 0.4) => ({ label: "person", score: s, box: b });
  assert.deepEqual(run([0, 1].map((k) => [lo(walker(k))])), [0, 0], "two frames are not enough");
  assert.deepEqual(run([0, 1, 2, 3].map((k) => [lo(walker(k))])), [1, 1, 1, 1], "four moving frames: kept");
  const strip = (k) => [0.2 + k * 0.05, 0.9, 0.8 + k * 0.03, 1];
  assert.deepEqual(run([0, 1, 2, 3].map((k) => [lo(strip(k))])), [0, 0, 0, 0], "a narrow strip at the picture's side");
  const sure = (k) => ({ label: "person", score: 0.8, box: walker(k) });
  assert.deepEqual(run([0, 1, 2, 3].map((k) => [sure(k), lo(walker(k).map((v, j) => (j === 0 ? v + 0.1 : v)))])), [1, 1, 1, 1], "the same person's second box goes");
  const car = (k) => ({ label: "car", score: 0.8, box: [0.2, 0, 0.9, 0.6 + k * 0.06] });
  assert.deepEqual(run([0, 1, 2, 3].map((k) => [car(k), lo([0.35, 0.1 + k * 0.06, 0.5, 0.16 + k * 0.06])])), [0, 0, 0, 0], "the driver in a car");
  assert.deepEqual(run([0, 1, 2, 3].map((k) => [lo(walker(k))]), [0, 0, 1, 1]), [0, 0, 0, 0], "a track across a view switch");
  // two still spots NanoDet jumps between: a long way to get nowhere
  const a = [0.4, 0.12, 0.54, 0.18], b = [0.4, 0.17, 0.54, 0.23];
  assert.deepEqual(run([a, b, a, b, a].map((x) => [lo(x)])), [0, 0, 0, 0, 0]);
});

test("a low box never turns a car into a bicycle; the wide rule stays measured from 0.5", () => {
  const { frameHits, THRESHOLDS } = require("../src/labels");
  const th = { ...THRESHOLDS, person: 0.35, personFull: 0.5 };
  const car = [2, 0.8, [0.55, 0.25, 0.9, 0.5]], rider = [0, 0.4, [0.3, 0.24, 0.88, 0.52]];
  const h = frameHits(out([car, rider]).classes, out([car, rider]).scores, out([car, rider]).boxes, 2, th);
  assert.ok(h.some((x) => x.label === "car"), "still a car (the low rider isn't counted yet)");
  const wide = [0, 0.6, [0.3, 0.1, 0.5, 0.6]];  // (wider than tall: needs 0.65, as before)
  assert.equal(frameHits(out([wide]).classes, out([wide]).scores, out([wide]).boxes, 1, th).length, 0);
});

// ---- 2: tracks across a gap -------------------------------------------------------------------------------------

test("a walker missed for two frames stays one track; four frames apart are two", () => {
  const f = [[walker(0)], [walker(1)], [], [], [walker(4)], [walker(5)]];
  assert.equal(T.trackPersons(f).filter((t) => t.boxes.length >= 2).length, 1);
  const far = [[walker(0)], [walker(1)], [], [], [], [walker(5)], [walker(6)]];
  assert.equal(T.trackPersons(far).filter((t) => t.boxes.length >= 2).length, 2);
  assert.equal(T.MAX_GAP, 3);
  // the track seen in the frame before comes first (score divided by the gap)
  const two = T.trackPersons([[walker(0)], [walker(1), walker(3)], [walker(2)]]);
  assert.deepEqual(two.find((t) => t.boxes[0].frame === 0).boxes.map((b) => b.frame), [0, 1, 2]);
});

test("cars are tracked without gaps: a parked car NanoDet only now and then sees is no car that left", () => {
  // (a real PTZ clip: the parked car at 0 s and 1 s, never after - joined across the gap it read "left", a false "drove")
  const car = [0.08, 0, 0.99, 0.41];
  const at = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];
  const hits = at.map((_t, i) => (i === 0 || i === 2 ? [{ box: car, area: 0.37, score: 0.57 }] : []));
  const cars = T.carTracks(hits, at, null);
  assert.ok(!cars.some((c) => c.motion === "left"), JSON.stringify(cars.map((c) => c.motion)));
  // a car really driving off (moving while seen, then gone for good): still "left"
  const mv = (k) => [car[0], car[1] + 0.08 * k, car[2], car[3] + 0.08 * k];
  const off = T.carTracks([0, 1, 2, 3, 4, 5].map((i) => (i < 3 ? [{ box: mv(i), area: 0.16, score: 0.8 }] : [])), [0, 1, 2, 3, 4, 5], null);
  assert.equal(off[0].motion, "left");
  // the same box twice, then gone (the camera turned away, a person stepped in front): it stood still - parked
  const still = T.carTracks([0, 1, 2, 3, 4, 5].map((i) => (i < 2 ? [{ box: car, area: 0.16, score: 0.8 }] : [])), [0, 1, 2, 3, 4, 5], null);
  assert.equal(still[0].motion, "parked");
});

// ---- 5: a short track inside another person's ------------------------------------------------------------------

test("a 2-3 frame track inside another person's track is not a person; one beside them is", () => {
  const legs = (k) => [0.55, 0.12 + k * 0.06, 0.8, 0.18 + k * 0.06];  // (inside walker(k))
  const frames = [0, 1, 2, 3, 4].map((k) => (k >= 1 && k <= 2 ? [walker(k), legs(k)] : [walker(k)]));
  const set = T.followed(frames);
  assert.ok(!set.has(frames[1][1]) && !set.has(frames[2][1]), "the legs' box goes");
  assert.equal(T.personTracks(frames).length, 1);
  const beside = (k) => [0.3, 0.7, 0.8, 0.8];
  const two = [0, 1, 2, 3, 4].map((k) => (k >= 1 && k <= 2 ? [walker(k), beside(k)] : [walker(k)]));
  assert.ok(T.followed(two).has(two[1][1]), "someone else beside them stays");
});

// ---- 3: night pictures and SigLIP2 ------------------------------------------------------------------------------

test("isIR: the grey night picture, not a colour one", () => {
  const grey = Buffer.alloc(W * H * 3, 90);
  assert.equal(isIR(grey), true);
  const col = Buffer.alloc(W * H * 3);
  for (let i = 0; i < col.length; i += 3) { col[i] = 120; col[i + 1] = 90; col[i + 2] = 60; }
  assert.equal(isIR(col), false);
  assert.equal(isIR(Buffer.alloc(3)), null);
});

test("clipPeople: tracks before and after the switch to the night picture are never held against each other", () => {
  const a = unit([1, 0, 0]), b = unit([0, 1, 0]);
  // Anna in colour, then the same Anna in IR (her print changed completely): one person, not two
  const tracks = [{ area: 0.2 }, { area: 0.1, ir: true }];
  assert.equal(clipPeople(tracks, [a, b]).n, 1);
  // two people in the IR part: counted there
  assert.equal(clipPeople([{ area: 0.2 }, { area: 0.1, ir: true }, { area: 0.1, ir: true }], [a, a, b]).n, 2);
  assert.deepEqual(clipPeople([{ area: 0.2 }, { area: 0.3 }], [a, b]).idx.sort(), [0, 1]);
});

test("trackVerdict: only prints of the same model and the same light; SigLIP2's own thresholds", () => {
  const p = unit([1, 0.1, 0]);
  const named = [{ p, area: 0.1, sn: "A" }];
  assert.equal(trackVerdict({ p, area: 0.1, sn: "A" }, named).verdict, "same");
  assert.equal(trackVerdict({ p, area: 0.1, sn: "A", ir: true }, named).verdict, "unsure", "night against day: never compared");
  assert.equal(trackVerdict({ p, area: 0.1, sn: "A", model: "strong" }, named).verdict, "unsure", "SigLIP2 against OSNet: never");
  const s = (c) => [c, Math.sqrt(1 - c * c), 0];
  const strongNamed = [{ p: s(1), area: 0.1, sn: "A", model: "strong" }];
  assert.equal(trackVerdict({ p: s(0.62), area: 0.1, sn: "A", model: "strong" }, strongNamed).verdict, "same");
  assert.equal(trackVerdict({ p: s(0.45), area: 0.1, sn: "A", model: "strong" }, strongNamed).verdict, "unsure", "0.45 is the same person on SigLIP2");
  assert.equal(trackVerdict({ p: s(0.1), area: 0.1, sn: "A", model: "strong" }, strongNamed).verdict, "different");
  assert.ok(TRACK_STRONG.same < 0.62 + 1e-9 && ONE_CLIP_STRONG < 0.45);
});

test("Høj: each track's SigLIP2 print for one clip's people; any missing - OSNet's, never a mix; not on Normal", async () => {
  const p = new Pipeline({ bridge: { on() {} }, visits: new Visits({ setTimer: () => 0, clearTimer: () => {} }) });
  const asked = [];
  p.detector = { strongPrint: async (_f, { box }) => { asked.push(box); return box[0] === 9 ? null : [1, 0]; } };
  const tracks = [{ at: 1, box: [0.1, 0.1, 0.5, 0.2] }, { at: 2, box: [0.2, 0.5, 0.6, 0.6] }];
  p.highOn = () => false;
  assert.equal(await p._strongTracks("c.mp4", tracks), null);
  assert.equal(asked.length, 0, "Normal: never asked");
  p.highOn = () => true;
  assert.equal((await p._strongTracks("c.mp4", tracks)).length, 2);
  assert.equal(await p._strongTracks("c.mp4", [...tracks, { at: 3, box: [9, 0, 1, 1] }]), null, "one missing: none");
});

// ---- 4: the second look for the household's own animal ---------------------------------------------------------

const rex = (print = [1, 0, 0]) => { const a = new Animals({}); a.bank.Rex = { kind: "dog", prints: [{ id: "x", print: unit(print) }] }; return a; };
const PERSON = [0, 0.8, [0.1, 0.5, 0.9, 0.7]];
function petClip(frames, { household = null, print = [1, 0, 0], rgb = null } = {}) {
  const d = clip(frames, { rgb });
  d.household = household;
  d.printed = [];
  d.animalPrint = async (_f, box, _o, o) => { d.printed.push(box); assert.ok(o && o.force); return print ? { print: unit(print) } : null; };
  return d;
}

test("second look: a weak dog (0.3-0.5) beside a person is the household's Rex only when its print matches", async () => {
  const dog = [16, 0.4, [0.6, 0.1, 0.9, 0.3]];
  let d = petClip([0, 1, 2].map(() => [PERSON, dog]), { household: rex() });
  let r = await d.detect("c.mp4");
  assert.ok(r.labels.animal, "Rex, found again");
  assert.equal(r.secondLook.name, "Rex");
  assert.equal(d.printed.length, 1, "the first match is enough");
  assert.ok(r.labels.person, "the person stays");
  // a child read as a dog (unlike Rex): never an animal
  d = petClip([0, 1, 2].map(() => [PERSON, dog]), { household: rex([1, 0, 0]), print: [0.1, 1, 0] });
  r = await d.detect("c.mp4");
  assert.equal(r.labels.animal, undefined);
  assert.ok(d.printed.length <= 3, "at most 3 crops");
  // nothing taught: no second look at all
  d = petClip([0, 1, 2].map(() => [PERSON, dog]));
  r = await d.detect("c.mp4");
  assert.equal(r.labels.animal, undefined);
  assert.equal(d.printed.length, 0);
  assert.equal(r.secondLook, undefined);
  // no person: no second look either (a weak dog alone stays out, as before)
  d = petClip([0, 1, 2].map(() => [dog]), { household: rex() });
  assert.equal((await d.detect("c.mp4")).labels.animal, undefined);
  assert.equal(d.printed.length, 0);
});

test("second look: something moving at a person's feet where NanoDet gave no box, matched with Rex", async () => {
  // real-size pictures: grey, with a bright block (the dog) moving at the person's feet
  const pic = (x) => { const b = Buffer.alloc(W * H * 3, 60); for (let y = 190; y < 225; y++) for (let k = x; k < x + 40; k++) b.fill(200, 3 * (y * W + k), 3 * (y * W + k) + 3); return b; };
  const rgb = [170, 200, 230, 230].map(pic);
  const person = [0, 0.8, [0.2, 0.2, 0.97, 0.4]];
  const d = petClip(rgb.map(() => [person]), { household: rex(), rgb });
  const r = await d.detect("c.mp4");
  assert.ok(r.labels.animal, JSON.stringify(r.secondLook));
  assert.equal(r.secondLook.from, "moving");
  assert.ok(d.printed.length >= 1 && d.printed.length <= 3);
});

test("the feet looked at without Eufy's pet when an animal is taught - what is found only a candidate", async () => {
  const d = petClip([0, 1, 2].map(() => [PERSON]), { household: rex(), rgb: [0, 1, 2].map(() => Buffer.alloc(W * H * 3, 80)) });
  let feet = 0;
  d._petsAtFeet = async (_fr, _h, _t0, sink) => { feet += 1; assert.ok(sink, "a candidate list, not the frame's hits"); return { ms: 0, timeout: false }; };
  await d.detect("c.mp4");
  assert.equal(feet, 1);
  const nobody = petClip([0, 1, 2].map(() => [PERSON]), { rgb: [0, 1, 2].map(() => Buffer.alloc(W * H * 3, 80)) });
  nobody._petsAtFeet = async () => { feet += 1; return { ms: 0, timeout: false }; };
  await nobody.detect("c.mp4");
  assert.equal(feet, 1, "nothing taught, no pet: no look at the feet");
});

test("movingBoxes: one moving block -> one region where it is", () => {
  const a = Buffer.alloc(W * H * 3, 50), b = Buffer.alloc(W * H * 3, 50);
  for (let y = 100; y < 140; y++) for (let x = 200; x < 260; x++) b.fill(220, 3 * (y * W + x), 3 * (y * W + x) + 3);
  const m = movingBoxes(a, b, W, H);
  assert.equal(m.length, 1);
  assert.ok(Math.abs(m[0].box[1] - 200 / W) < 0.05 && Math.abs(m[0].box[0] - 100 / H) < 0.08, JSON.stringify(m[0].box));
  assert.deepEqual(movingBoxes(a, a, W, H), []);
});

// ---- 6: cars --------------------------------------------------------------------------------------------------

const mkPipe = () => {
  let t = 1e12;
  const plates = [];
  const p = new Pipeline({ bridge: { on() {} }, visits: { on() {}, plate: (_id, _sn, read) => plates.push(read) }, now: () => t });
  return { p, plates, later: (ms) => { t += ms; } };
};

test("a turning camera: a large whole car too briefly seen to tell, where a car stood parked today, stands parked", () => {
  const { p, later } = mkPipe();
  const spot = { box: [0.5, 0.1, 0.9, 0.5], area: 0.16, score: 0.8, frame: 1, motion: "parked" };
  assert.equal(p._parkedCars("A", { labels: { car: { box: spot.box } }, cars: [spot] }, false), true);
  later(3600e3);
  const elsewhere = { box: [0.2, 0.5, 0.8, 0.95], area: 0.27, score: 0.8, frame: 1, motion: null, cut: false };
  assert.equal(p._parkedCars("A", { labels: { car: { box: elsewhere.box } }, cars: [elsewhere] }, false), true, "PTZ: the same car at another spot");
  assert.equal(p._parkedCars("B", { labels: { car: { box: elsewhere.box } }, cars: [{ ...elsewhere }] }, false), false, "no parked car on that camera today");
  const small = { ...elsewhere, box: [0.4, 0.6, 0.6, 0.8], area: 0.04 };
  assert.equal(p._parkedCars("A", { labels: { car: { box: small.box } }, cars: [small] }, false), false, "small: maybe a car driving past");
  const cut = { ...elsewhere, box: [0.1, 0, 0.6, 0.3], cut: true };
  assert.equal(p._parkedCars("A", { labels: { car: { box: cut.box } }, cars: [cut] }, false), false, "cut off by the edge: as before");
  const came = { ...elsewhere, motion: "arrived" };
  assert.equal(p._parkedCars("A", { labels: { car: { box: came.box } }, cars: [came] }, false), false, "a car that arrived counts");
  later(25 * 3600e3);
  assert.equal(p._parkedCars("A", { labels: { car: { box: elsewhere.box } }, cars: [{ ...elsewhere }] }, false), false, "a day later: forgotten");
});

test("the car's colour: a saved car's from its lookup; none in the night picture; else the picture's", async () => {
  assert.equal(colourWord("Hvid"), "white");
  assert.equal(colourWord("SØLV"), "grey");
  assert.equal(colourWord("Grå metal"), "grey");
  assert.equal(colourWord("Lilla"), null);
  const { p, plates } = mkPipe();
  p.context = () => ({ saved: ["AB12345"], colours: { AB12345: "Hvid" } });
  const car = { box: [0.5, 0.3, 0.6, 0.45], area: 0.015, frame: 1, cut: false };
  let measured = 0;
  p.detector = { readPlates: async (_f, _fr, box) => (box === car.box || box === night.box ? [{ text: "AB12345", conf: 0.9 }, { text: "AB12345", conf: 0.9 }] : []),
                 colourOf: async () => { measured += 1; return "blue"; } };
  const night = { ...car, box: [0.5, 0.3, 0.6, 0.46], ir: true };
  await p._plate({ id: "v1" }, "A", "c.mp4", car, false, "c1", [car]);
  assert.equal(plates[0].colour, "white", "the lookup's colour");
  assert.equal(measured, 0);
  p.context = () => ({ saved: [] });
  await p._plate({ id: "v2" }, "A", "c.mp4", night, false, "c2", [night]);
  assert.equal(plates[1].colour, null, "the night picture: no colour");
  await p._plate({ id: "v3" }, "A", "c.mp4", car, false, "c3", [car]);
  assert.equal(plates[2].colour, "blue", "an unknown car in daylight: the picture's colour");
});

test("a car driving off while the camera turns counts as left; a zoom out alone doesn't", () => {
  const at = [0, 1, 2, 3, 4, 5, 6, 7];
  const views = [0, 0, 0, 0, 1, 1, 1, 1];
  const h = (b, a) => [{ box: b, area: a, score: 0.8 }];
  const near = (s) => [0.2, 0.1, 0.2 + s, 0.1 + s];
  // shrinking up to the switch, no car at all after it
  let cars = T.carTracks([h(near(0.6), 0.36), h(near(0.58), 0.34), h(near(0.55), 0.3), h(near(0.5), 0.25), [], [], [], []], at, views);
  assert.equal(cars.find((c) => c.view === 0).motion, "left");
  assert.ok(cars.find((c) => c.view === 0).across);
  // much smaller after the switch and still shrinking
  cars = T.carTracks([h(near(0.5), 0.25), h(near(0.5), 0.25), h(near(0.5), 0.25), h(near(0.5), 0.25), h(near(0.3), 0.09), h(near(0.25), 0.06), h(near(0.2), 0.04), []], at, views);
  assert.equal(cars.find((c) => c.view === 0).motion, "left");
  // zoomed out: smaller after the switch, then the same size - parked
  cars = T.carTracks([h(near(0.5), 0.25), h(near(0.5), 0.25), h(near(0.5), 0.25), h(near(0.5), 0.25), h(near(0.3), 0.09), h(near(0.3), 0.09), h(near(0.3), 0.09), h(near(0.3), 0.09)], at, views);
  assert.ok(!cars.some((c) => c.motion === "left"), JSON.stringify(cars.map((c) => c.motion)));
  // the camera turned away from a parked car (gone in the next view, but it never got smaller): not left
  cars = T.carTracks([h(near(0.5), 0.25), h(near(0.5), 0.25), h(near(0.5), 0.25), h(near(0.5), 0.25), [], [], [], []], at, views);
  assert.ok(!cars.some((c) => c.motion === "left"));
});

test("a car's track in the night picture is marked ir (for no colour)", () => {
  const c = T.carTracks([[{ box: [0.4, 0.1, 0.8, 0.5], area: 0.16, score: 0.8 }]], [0], null, [true]);
  assert.equal(c[0].ir, true);
  assert.equal(T.carTracks([[{ box: [0.4, 0.1, 0.8, 0.5], area: 0.16, score: 0.8 }]], [0], null, [false])[0].ir, undefined);
});

// ---- 7: the clip's last frame -----------------------------------------------------------------------------------

test("the clip's last frame is read too, at its own second: someone at the door at the very end", async () => {
  const frames = [[], [], [], []];
  let i = 0;
  const d = new Detector({ busy: () => false, dense: 0, frames: async () => frames.map(() => Buffer.alloc(3)),
                           infer: async () => out(i++ === 4 ? [P(0.9, walker(0))] : []) });
  d._last = async () => ({ rgb: Buffer.alloc(3), at: 21.5 });
  const r = await d.detect("c.mp4");
  assert.equal(r.frames, 5);
  assert.equal(r.labels.person.frame, 21.5);
  // ffmpeg ran to the clip's end (fewer frames than the most read): nothing more to read
  const e = new Detector({ busy: () => false });
  e.scan = { step: 0.5, max: 40 };
  assert.equal(await e._lastFrame("c.mp4", 20, 0.5, 13), null);
  assert.equal(await e._lastFrame("c.mp4", 40, 0.5, 17.1), null, "the end already read");
});
