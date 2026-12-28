"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const g = require("../src/tracks");
const { Pipeline } = require("../src/pipeline");

test("two people walking past each other stay two tracks (IoU and nearness)", () => {
  const frames = [0, 1, 2, 3].map((s) => [[0.2, 0.1 + s * 0.12, 0.8, 0.2 + s * 0.12], [0.25, 0.8 - s * 0.12, 0.85, 0.9 - s * 0.12]]);
  const tr = g.trackPersons(frames);
  assert.equal(tr.length, 2);
  assert.ok(tr.every((t) => t.boxes.length === 4));
});

test("names for several persons - the best assignment, never one name twice, only when clear", () => {
  const p = g.assign([
    [{ name: "Anna", score: 2.0, why: [] }, { name: "Bo", score: 1.9, why: [] }],
    [{ name: "Anna", score: 2.6, why: [] }, { name: "Bo", score: 0.4, why: [] }],
  ]);
  assert.deepEqual(p.map((x) => x && x.name), ["Bo", "Anna"], "Anna is clearly the second one: the first is Bo");
  assert.deepEqual(g.assign([[{ name: "Anna", score: 2, why: [] }, { name: "Bo", score: 1.8, why: [] }]]).map((x) => x && x.name), [null], "not clear: no name");
  assert.deepEqual(g.assign([[{ name: "Anna", score: 1.2, why: [] }]]), [null], "too weak");
});

test("a car through a clip: left, arrived, parked", () => {
  const car = (a) => [0.4, 0.3, 0.4 + a, 0.3 + a];
  assert.equal(g.carMotion([car(0.3), car(0.3), car(0.3), null, null, null]), "left");
  assert.equal(g.carMotion([null, null, car(0.2), car(0.3), car(0.3)]), "arrived");
  assert.equal(g.carMotion([car(0.3), car(0.3), car(0.3), car(0.3)]), "parked");
  assert.equal(g.carMotion([car(0.4), car(0.4), car(0.3), car(0.2), car(0.15)]), "left", "driving away: smaller and smaller");
});

test("who drove the car: a saved car leaves - the sure name on the visit; else the one seen just before on that camera", () => {
  const drove = [];
  const recent = [];
  const visits = Object.assign(new EventEmitter(), { recent, drove(id, d) { drove.push([id, d]); } });
  const p = new Pipeline({ bridge: new EventEmitter(), visits });
  p.context = () => ({ saved: ["AB12345"] });
  const car = [0.4, 0.3, 0.7, 0.6];
  const leaving = { carFrames: [car, car, car, null, null, null] };
  p._drove({ id: "v1", start: 1e12, cars: [{ plate: "AB12345" }], people: [{ name: "Bo", source: "builtin" }] }, { sn: "DRIVE", start: 1e12 }, leaving);
  assert.deepEqual(drove[0], ["v1", { plate: "AB12345", names: ["Bo"], maybe: false, at: 1e12 + 2000 }]);
  // no one on the leaving clip: Anna walked out to it on the same camera 3 minutes before ("probably" stays probably)
  recent.push({ id: "v0", start: 2e12 - 200e3, end: 2e12 - 180e3, cameras: ["DRIVE"], people: [{ name: "Anna", maybe: true, source: "hints" }] });
  p._drove({ id: "v2", start: 2e12, cars: [{ plate: "AB12345" }], people: [] }, { sn: "DRIVE", start: 2e12 }, leaving);
  assert.deepEqual(drove[1][1].names, ["Anna"]);
  assert.equal(drove[1][1].maybe, true);
  // an unknown car, or a car that stays: nothing
  p._drove({ id: "v3", start: 3e12, cars: [{ plate: "XY99999" }], people: [{ name: "Bo" }] }, { sn: "DRIVE" }, leaving);
  p._drove({ id: "v4", start: 3e12, cars: [{ plate: "AB12345" }], people: [{ name: "Bo" }] }, { sn: "DRIVE" }, { carFrames: [car, car, car, car] });
  assert.equal(drove.length, 2);
});
