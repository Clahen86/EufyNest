// Parked cars on a camera that turns (pan-tilt, follows people): a parked car sliding across the picture, or cut in two
// by a person walking in front of it, is no car that came or went - and its spot is remembered across a restart.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const T = require("../src/tracks");
const { Spots } = require("../src/spots");
const { Pipeline } = require("../src/pipeline");
const { Visits } = require("../src/visits");
const { Boundaries } = require("../src/boundary");

const DAY = 24 * 3600e3;
const hit = (box) => ({ box, area: (box[2] - box[0]) * (box[3] - box[1]), score: 0.8 });
const at = (n) => Array.from({ length: n }, (_v, i) => i);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-spots-"));
const mkPipe = (opts = {}) => {
  let t = 1798700000000;
  const drove = [];
  const p = new Pipeline({ bridge: { on() {} }, visits: { on() {}, plate() {}, drove: (id, d) => drove.push(d) }, now: () => t });
  if (opts.ptz !== undefined) p.boundaries = { ptzOf: () => opts.ptz, linesOf: () => opts.lines || [] };
  if (opts.file) p.spots = new Spots({ file: opts.file, now: () => t });
  return { p, drove, later: (ms) => { t += ms; }, now: () => t };
};
const res = (cars) => ({ labels: { car: { box: cars[0].box, area: cars[0].area } }, cars });

// ---- 1: one parked car in pieces ------------------------------------------------------------------------------

test("a person in front of a parked car: its two pieces are one car that stood parked, not 'left' + 'arrived'", () => {
  const car = [0.3, 0.2, 0.8, 0.6];
  const hits = at(10).map((i) => (i >= 4 && i <= 5 ? [] : [hit(car)]));
  const cars = T.carTracks(hits, at(10), null);
  assert.equal(cars.length, 1, "one car");
  assert.equal(cars[0].motion, "parked");
  // (the pieces alone, as before: a "left" one and an "arrived" one on the same spot)
  assert.equal(T.trackPersons(hits.map((h) => h.map((x) => x.box)), { gap: 1 }).length, 2);
});

test("pieces are joined only at the same size and colour, and never when they moved on their own", () => {
  const car = [0.3, 0.2, 0.8, 0.6];
  const hits = at(10).map((i) => (i >= 4 && i <= 5 ? [] : [hit(car)]));
  // another colour after the gap: another car on the same spot
  const colour = (i) => (i < 4 ? [200, 200, 200] : [30, 30, 30]);
  assert.equal(T.carTracks(hits, at(10), null, null, { colour }).length, 2);
  // the same colour: one car
  assert.equal(T.carTracks(hits, at(10), null, null, { colour: () => [90, 90, 90] }).length, 1);
  // a car driving off the spot, then another one driving onto it: two cars, each moving
  const mv = (k) => [0.3, 0.2 + 0.08 * k, 0.8, 0.6 + 0.08 * k];
  const twoCars = [[hit(car)], [hit(mv(1))], [hit(mv(2))], [hit(mv(3))], [], [], [hit(mv(3))], [hit(mv(2))], [hit(mv(1))], [hit(car)]];
  const cs = T.carTracks(twoCars, at(10), null);
  assert.equal(cs.length, 2);
  assert.deepEqual(cs.map((c) => c.motion).sort(), ["arrived", "left"]);
});

test("a box standing still in 2+ frames is parked; 'arrived' or 'left' only when it moved or changed size while seen", () => {
  const car = [0.3, 0.2, 0.8, 0.6];
  assert.equal(T.carTracks(at(6).map((i) => (i >= 3 ? [hit(car)] : [])), at(6), null)[0].motion, "parked", "came into view standing still");
  const grow = (k) => [0.4 - 0.05 * k, 0.3 - 0.05 * k, 0.6 + 0.05 * k, 0.5 + 0.05 * k];
  assert.equal(T.carTracks(at(6).map((i) => (i >= 2 ? [hit(grow(i - 2))] : [])), at(6), null)[0].motion, "arrived", "growing: driving in");
  assert.equal(T.carSteady([{ box: car, cut: [0, 0, 0, 0] }]), null, "once: too little seen");
  // the detector's box breathing a little is still standing
  const jit = [car, [0.31, 0.21, 0.79, 0.61], [0.29, 0.2, 0.81, 0.59]].map((b) => ({ box: b, cut: [false, false, false, false] }));
  assert.equal(T.carSteady(jit), true);
});

test("the camera settling as the clip starts is no car arriving; a car driving off in the last seconds still left", () => {
  const car = [0.35, 0.16, 0.87, 0.48];
  const settle = [[0.27, 0.16, 0.78, 0.41], [0.31, 0.16, 0.86, 0.45], ...Array(12).fill(car)];
  const hits = at(18).map((i) => (i >= 4 ? [hit(settle[i - 4])] : []));
  assert.equal(T.carTracks(hits, at(18), null)[0].motion, "parked");
  // standing still, then driving off: the box goes far in its last frames
  const off = (k) => [0.35, 0.16 + 0.12 * k, 0.87, 0.48 + 0.12 * k];
  const leaving = at(15).map((i) => (i < 10 ? [hit(car)] : i < 12 ? [hit(off(i - 9))] : []));
  assert.equal(T.carTracks(leaving, at(15), null)[0].motion, "left");
});

// ---- 2: a turning camera's pan, placed back on the line's picture ---------------------------------------------

test("a turning camera slides a parked car out of its picture: placed by the view's shift it stood still", () => {
  // the camera pans: the car's box moves right 0.1 a frame, cut off at the right edge, then gone
  const raw = (k) => [0.4, 0.3 + 0.1 * k, 0.8, Math.min(1, 0.6 + 0.1 * k)];
  const hits = at(8).map((i) => (i <= 4 ? [hit(raw(i))] : []));
  const offs = at(8).map((i) => [Math.round(0.1 * i * 1e4) / 1e4, 0]);
  const placed = T.carTracks(hits, at(8), null, null, { offs });
  assert.equal(placed[0].motion, "parked");
  assert.equal(placed[0].space, "line");
  assert.deepEqual(placed[0].place.map((n) => Math.round(n * 100) / 100), [0.4, 0.3, 0.8, 0.6], "its spot on the line's picture");
  assert.equal(placed[0].offs.length, 8, "the shifts kept for a car line");
  // without the shifts (no reference picture matched): as before - the box alone decides, nothing hidden on the shift
  const bare = T.carTracks(hits, at(8), null, null, { offs: at(8).map(() => null) });
  assert.equal(bare[0].motion, "left");
  assert.equal(bare[0].space, "raw0");
  assert.equal(T.carTracks(hits, at(8), null)[0].motion, "left");
});

test("a turning camera: a car only 'left' by its box as seen is no confirmed move - no 'drove', and kept, not hidden", () => {
  const raw = (k) => [0.4, 0.3 + 0.1 * k, 0.8, Math.min(1, 0.6 + 0.1 * k)];
  const hits = at(8).map((i) => (i <= 4 ? [hit(raw(i))] : []));
  const v = { id: "v1", start: 0, cars: [{ plate: "AB12345" }], people: [{ name: "Bo" }] };
  for (const ptz of [true, false]) {
    const { p, drove } = mkPipe({ ptz });
    p.context = () => ({ saved: ["AB12345"] });
    const r = { ...res(T.carTracks(hits, at(8), null)), carFrames: hits.map((h) => (h[0] ? h[0].box : null)) };
    assert.equal(p._parkedCars("A", r, false), false, "not on a spot: kept");
    assert.equal(r.carVerdict.kept[0].why, ptz ? "came" : "moved");
    p._drove(v, { sn: "A", start: 0 }, r);
    assert.equal(drove.length, ptz ? 0 : 1, ptz ? "a turning camera: the slide is no drive" : "a fixed camera: the box moved");
  }
});

test("the pan-tilt guess follows Eufy's motionTracking switch; the model's guess and the page's switch stay", () => {
  const b = new Boundaries({ dataDir: null, model: (sn) => (sn === "PTZ" ? "T8423" : "T8173"), tracking: (sn) => sn === "FOLLOW" });
  assert.equal(b.ptzGuess("PTZ"), true);
  assert.equal(b.ptzGuess("FOLLOW"), true, "a camera that follows people turns");
  assert.equal(b.ptzGuess("FIXED"), false);
  b.stop && b.stop();
});

// ---- 3: spots kept in /data, home spots ------------------------------------------------------------------------

test("a home spot (parked on 3 days) survives a restart and hides the car cut off, seen once, or in a picture", () => {
  const dir = tmp(), file = path.join(dir, "car_spots.json");
  let { p, later, now } = mkPipe({ ptz: true, file });
  const car = [0.4, 0.3, 0.8, 0.6];
  const parked = { box: car, place: car, space: "line", area: 0.12, score: 0.8, motion: "parked", steady: true, view: 0 };
  for (let d = 0; d < 3; d++) { assert.equal(p._parkedCars("A", res([{ ...parked }]), false), true); later(DAY); }
  p.spots.save();
  // the restart: a new pipeline, the spots read from the file
  const t0 = now();
  ({ p, later } = mkPipe({ ptz: true }));
  p.now = () => t0;
  p.spots = new Spots({ file, now: () => t0 });
  assert.equal(p.spots.list("A")[0].home, true, "a home spot after the restart");
  // cut off by the edge, seen once (no motion), placed on the line's picture
  const cut = { box: [0.4, 0, 0.8, 0.25], place: [0.4, 0.35, 0.8, 0.6], space: "line", area: 0.1, motion: null, steady: null, cut: true, view: 0 };
  assert.equal(p._parkedCars("A", res([cut]), false), true, "cut off and seen once: parked on its home spot");
  // a still picture (as seen, the camera at rest)
  assert.equal(p._parkedCars("A", res([{ box: car, area: 0.12, motion: null, view: 0 }]), true), true, "a still picture");
  // a single unconfirmed "arrived" (seen twice, its sides cut): still parked, the spot stays
  const once = { ...parked, motion: "arrived", steady: null };
  assert.equal(p._parkedCars("A", res([once]), false), true);
  assert.equal(p.spots.list("A")[0].hides, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a fresh spot (one day) is forgotten after a day; a home spot is kept 14 days from its last sighting", () => {
  let t = 1798700000000;
  const s = new Spots({ now: () => t });
  const car = [0.4, 0.3, 0.8, 0.6];
  s.seen("A", car, "line");
  assert.ok(s.find("A", car, "line"));
  t += DAY + 1;
  assert.equal(s.find("A", car, "line"), null, "one day only: gone after a day");
  s.seen("A", car, "line"); t += DAY; s.seen("A", car, "line"); t += DAY;
  assert.ok(s.list("A")[0].home);
  t += 10 * DAY;
  assert.ok(s.find("A", car, "line"), "a home spot 10 days later");
  t += 5 * DAY;
  assert.equal(s.find("A", car, "line"), null, "after 14 days without a sighting");
  // spaces never mix: a box as seen on a turning camera is not on the line's picture
  s.seen("B", car, "line");
  assert.equal(s.find("B", car, "raw0"), null);
  assert.ok(s.find("B", car, "raw0", { spaces: ["raw0", "line"] }));
});

// ---- 5: real moves kept ----------------------------------------------------------------------------------------

test("a confirmed move off a home spot counts, frees the spot, and a car seen standing there again takes it back", () => {
  const { p, later } = mkPipe({ ptz: true });
  const car = [0.4, 0.3, 0.8, 0.6];
  const parked = { box: car, place: car, space: "line", area: 0.12, score: 0.8, motion: "parked", steady: true, view: 0 };
  for (let d = 0; d < 3; d++) { p._parkedCars("A", res([{ ...parked }]), false); later(DAY); }
  // its box moved on the line's picture: it drove off the spot
  const away = [0.4, 0.6, 0.7, 0.85];
  const left = { box: car, place: car, placeFirst: car, placeLast: away, space: "line", area: 0.12, motion: "left", steady: false, view: 0 };
  const r = res([left]);
  assert.equal(p._parkedCars("A", r, false), false, "the car that drove off counts");
  assert.equal(r.cars[0].confirmed, true);
  assert.equal(p.spots.list("A")[0].hides, false, "its spot hides nothing now");
  assert.equal(p._parkedCars("A", res([{ box: car, area: 0.12, motion: null, view: 0, space: "line", place: car }]), false), false,
    "a car seen once there now counts");
  assert.equal(p._parkedCars("A", res([{ ...parked }]), false), true, "standing still there again");
  assert.equal(p.spots.list("A")[0].home, true, "a home spot again at once");
});

test("a car crossing a car line counts even on its home spot; driving onto the spot keeps the spot", () => {
  const car = [0.4, 0.3, 0.8, 0.6];
  const line = { id: "l1", kind: "car", points: [[0, 0.7], [1, 0.7]], out: 1 };
  const { p, later } = mkPipe({ ptz: false, lines: [line] });
  const parked = { box: car, area: 0.12, score: 0.8, motion: "parked", steady: true, view: 0, space: "line", place: car };
  for (let d = 0; d < 3; d++) { p._parkedCars("A", res([{ ...parked }]), false); later(DAY); }
  // its feet over the line (frames as seen; a fixed camera: no shift)
  const fr = [[0.2, 0.3, 0.6, 0.6], [0.22, 0.3, 0.62, 0.6], [0.38, 0.3, 0.78, 0.6], [0.4, 0.3, 0.8, 0.6]];
  const crossing = { ...parked, motion: "arrived", steady: null, frames: fr, ts: [0, 1, 2, 3], offs: fr.map(() => [0, 0]), placeLast: car,
                     placeFirst: fr[0] };
  const r = res([crossing]);
  assert.equal(p._parkedCars("A", r, false), false, "over the car line: it moved");
  assert.equal(r.carVerdict.kept[0].why, "moved");
  // it drove onto its own spot (its last box there): the spot stays
  assert.equal(p.spots.list("A")[0].hides, true);
});

// ---- 4: decided over the visit ---------------------------------------------------------------------------------

const mkVisit = () => {
  const vs = new Visits({ info: () => ({ name: "Fordør", type: 8 }), setTimer: () => 0, clearTimer: () => {} });
  const x = vs.event({ sn: "A", kind: "person", state: true, at: 1798700000000 });
  return { vs, id: x.id };
};
const place = [0.4, 0.3, 0.8, 0.6];

test("over the visit: a clip only keeping a car where another clip saw it parked shows no car, no car chip", () => {
  const { vs, id } = mkVisit();
  // clip 1: every car parked (the pipeline took the car off its labels)
  vs.detected(id, "A", { labels: { person: { area: 0.1, score: 0.9, frame: 0 } }, carVerdict: { kept: [], parked: [{ place, space: "line" }] } }, { id: "c1", start: 1 });
  // clip 2: a car kept, not sure it moved, on that same place - and its colour read (a car chip)
  vs.detected(id, "A", { labels: { car: { area: 0.12, score: 0.8, frame: 1, box: place } },
                         carVerdict: { kept: [{ place, space: "line", why: "came" }], parked: [] } }, { id: "c2", start: 2 });
  vs.plate(id, "A", { plate: null, conf: 0, colour: "white" }, "c2");
  const view = vs.view(vs.raw(id));
  assert.ok(!view.labels.includes("car"), JSON.stringify(view.labels));
  assert.deepEqual(view.cars, []);
  assert.ok(!view.best.car);
  vs.stop();
});

test("over the visit: a car that surely moved, a car line crossed, a drive or Eufy's 'vehicle' keep the car", () => {
  const run = (why, extra = () => {}) => {
    const { vs, id } = mkVisit();
    vs.detected(id, "A", { labels: {}, carVerdict: { kept: [], parked: [{ place, space: "line" }] } }, { id: "c1", start: 1 });
    vs.detected(id, "A", { labels: { car: { area: 0.12, score: 0.8, frame: 1, box: place } },
                           carVerdict: { kept: [{ place, space: "line", why }], parked: [] } }, { id: "c2", start: 2 });
    vs.plate(id, "A", { plate: null, conf: 0, colour: "white" }, "c2");
    extra(vs, id);
    const view = vs.view(vs.raw(id));
    vs.stop();
    return view.labels.includes("car") && view.cars.length === 1;
  };
  assert.equal(run("came"), false, "baseline: hidden");
  assert.equal(run("moved"), true, "its box moved");
  assert.equal(run("came", (vs, id) => vs.carMove(id, { line: "l1", dir: "out", at: 3, clip: "c2" })), true, "a car line crossed");
  assert.equal(run("came", (vs, id) => vs.drove(id, { plate: "AB12345", names: ["Bo"], at: 3 })), true, "a saved car drove");
  assert.equal(run("came", (vs, id) => vs.event({ sn: "A", kind: "vehicle", state: true, at: 1798700001000 })), true, "Eufy's own vehicle");
  // a kept car somewhere else than the parked one: a car of the visit
  const { vs, id } = mkVisit();
  vs.detected(id, "A", { labels: {}, carVerdict: { kept: [], parked: [{ place, space: "line" }] } }, { id: "c1", start: 1 });
  vs.detected(id, "A", { labels: { car: { area: 0.05, score: 0.8, frame: 1, box: [0.1, 0.7, 0.3, 0.9] } },
                         carVerdict: { kept: [{ place: [0.1, 0.7, 0.3, 0.9], space: "line", why: "came" }], parked: [] } }, { id: "c2", start: 2 });
  assert.ok(vs.view(vs.raw(id)).labels.includes("car"));
  vs.stop();
});

// ---- colour: the whole car's ----------------------------------------------------------------------------------

test("the largest car parked: the visit's car is a whole one that counts, not one cut off by the edge (its colour)", () => {
  const { p } = mkPipe({ ptz: false });
  const big = { box: [0.2, 0.3, 0.9, 0.9], area: 0.42, score: 0.9, motion: "parked", steady: true, view: 0 };
  const cutCar = { box: [0.3, 0, 0.7, 0.2], area: 0.08, score: 0.8, motion: null, view: 0, cut: true, frame: 1 };
  const whole = { box: [0.5, 0.05, 0.6, 0.15], area: 0.01, score: 0.7, motion: null, view: 0, frame: 2 };
  const r = { labels: { car: { box: big.box, area: big.area } }, cars: [big, cutCar, whole] };
  assert.equal(p._parkedCars("A", r, false), false);
  assert.deepEqual(r.labels.car.box, whole.box);
});
