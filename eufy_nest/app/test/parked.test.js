// A car that only stands parked isn't the visit's car (no "Bo / Familiebilen" every time someone walks past the drive).
const test = require("node:test");
const assert = require("node:assert");
const { Pipeline } = require("../src/pipeline");
const { Visits } = require("../src/visits");

const box = [0.5, 0.1, 0.9, 0.5];
const mk = () => { let t = 1e12; const p = new Pipeline({ bridge: { on() {} }, visits: new Visits({ setTimer: () => 0, clearTimer: () => {} }), now: () => t });
  return { p, later: (ms) => { t += ms; } }; };
const res = (frames) => ({ labels: { car: { box, area: 0.16, frame: 0 } }, carFrames: frames });

test("a car standing still the whole clip is parked; the same spot later (a picture) too", () => {
  const { p, later } = mk();
  assert.equal(p._parkedCar("A", res([box, box, box, box, box]), false), true);
  later(3600e3);
  assert.equal(p._parkedCar("A", res(null), true), true, "a picture: it stands where it stood");
  assert.equal(p._parkedCar("B", res(null), true), false, "another camera knows no spot");
});

test("a car driving away still counts, and frees its spot", () => {
  const { p } = mk();
  p._parkedCar("A", res([box, box, box, box, box]), false);
  assert.equal(p._parkedCar("A", res([box, box, null, null, null, null]), false), false);
  assert.equal(p._parkedCar("A", res(null), true), false, "the spot is free again");
});

test("Eufy's own vehicle flag doesn't make a parked-car visit a car visit", () => {
  const v = new Visits({ info: () => ({ name: "Fordør", type: 8 }) });
  const x = v.event({ sn: "A", kind: "vehicle", state: true, at: 1 });
  assert.ok(v.view(v.raw(x.id)).labels.includes("car"));
  v.parked(x.id);
  assert.ok(!v.view(v.raw(x.id)).labels.includes("car"));
  v.stop();
});
