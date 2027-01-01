"use strict";
/** "Det var forkert" (fixes.js): "Ikke Anna" takes the name back like the page's "Ikke X?", "Bilen holdt stille" learns the
 *  spot and takes the drive away, "Ikke et dyr" / "Ikke Felix", "Forkert" on a line crossing - each in the corrections
 *  log - and the add-on's `fix` command. Made-up names (Anna, Bo, Cy, Felix) only. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fix } = require("../src/fixes");
const { Visits } = require("../src/visits");
const { Spots } = require("../src/spots");
const { Corrections } = require("../src/corrections");
const { Boundaries } = require("../src/boundary");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-fx-"));
const CAM = "DRIVE00001";

function house() {
  const visits = new Visits({ setTimer: () => 0, clearTimer: () => {}, info: (x) => ({ name: x }) });
  const corrections = new Corrections(null);
  const taughtBack = [];
  const faces = {
    corrections,
    correct: async (vid, from, to) => { taughtBack.push([vid, from, to]); return { removed: 1, taught: null }; },
    faceGuess: () => ({ name: "Anna", src: "builtin" }),
    teachable: () => false,
  };
  const animals = {
    list: new Map(),
    of(id) { return this.list.get(id) || []; },
    correct(id, i, from) { const a = this.of(id)[i]; if (a && a.name === from) { a.name = null; } return true; },
    dropVisit(id) { this.list.delete(id); return true; },
  };
  const unlearnt = [];
  const pipeline = { spots: new Spots({}), unlearnHints: (v, n) => unlearnt.push([v, n]), learnHints: () => {} };
  const store = { file: () => null };
  const told = [];
  const api = { uiAction: async (a, args) => { told.push([a, args]); return {}; } };
  return { rt: { visits, faces, animals, pipeline, store }, api, taughtBack, unlearnt, told, corrections };
}

test("'Ikke Anna' from the notification: the same as the page's 'Ikke X?' - the name and its clues taken back, logged", async () => {
  const h = house();
  const raw = h.rt.visits.event({ sn: CAM, kind: "person", state: true, at: 1e12 });
  h.rt.visits.people(raw.id, [{ name: "Anna", source: "builtin", confidence: 0.9, maybe: false }]);
  const r = await fix(h.rt, h.api, { visit: raw.id, what: "not", name: "Anna" });
  assert.equal(r.removed, 1);
  assert.deepEqual(h.taughtBack, [[raw.id, "Anna", null]]);
  assert.deepEqual(h.unlearnt, [[raw.id, "Anna"]], "every clue the visit taught Anna");
  assert.deepEqual(h.rt.visits.view(raw).people.map((p) => p.name), [null]);
  const e = h.corrections.summary().last[0];
  assert.deepEqual([e.how, e.kind, e.was, e.to], ["fix_not", "wrong", "Anna", null]);
  assert.equal(h.rt.visits.raw(raw.id).fixes.length, 1, "on the visit too");
  assert.deepEqual(h.told[0], ["corrected", { from: "Anna", to: null }]);
  await assert.rejects(fix(h.rt, h.api, { visit: "nope", what: "not", name: "Anna" }), (e) => e.code === "no_visit");
  await assert.rejects(fix({ ...h.rt, faces: {} }, h.api, { visit: raw.id, what: "not", name: "Anna" }), (e) => e.code === "no_faces");
});

test("'Bilen holdt stille': the moving car's spot learnt as parked, its drive and car-line moves gone, no car visit", async () => {
  const h = house();
  const v = h.rt.visits;
  const raw = v.event({ sn: CAM, kind: "vehicle", state: true, at: 1e12 });
  const box = [0.4, 0.3, 0.8, 0.6];
  v.detected(raw.id, CAM, { labels: { car: { score: 0.9, area: 0.12, box, frame: 1 } },
                            carVerdict: { kept: [{ place: box, space: "raw0", cut: false, why: "moved" }], parked: [] } }, { id: "c1", start: 1e12 });
  v.drove(raw.id, { plate: "AB12345", names: ["Bo"], at: 1e12 + 5000 });
  v.carMove(raw.id, { line: "lc", dir: "out", at: 1e12 + 5000, clip: "c1" });
  assert.deepEqual(v.view(v.raw(raw.id)).labels, ["car"]);
  const r = await fix(h.rt, h.api, { visit: raw.id, what: "parked" });
  assert.equal(r.spots, 1);
  const spot = h.rt.pipeline.spots.find(CAM, box, "raw0");
  assert.ok(spot, "the spot is learnt: a car standing there next time is parked");
  const view = v.view(v.raw(raw.id));
  assert.ok(!view.drove, "no drive");
  assert.deepEqual(view.car_moves, []);
  assert.deepEqual(view.labels, [], "no car on the visit - not even Eufy's own 'vehicle'");
  assert.deepEqual(view.cars, []);
  const e = h.corrections.summary().last[0];
  assert.deepEqual([e.how, e.kind, e.was, e.to], ["fix_parked", "wrong", "drove", "parked"]);
  await assert.rejects(fix(h.rt, h.api, { visit: v.event({ sn: CAM, kind: "person", state: true, at: 2e12 }).id, what: "parked" }),
                       (e) => e.code === "no_car", "no car moved: nothing to fix");
});

test("'Ikke Felix': the animal unknown again - 'Ikke et dyr': no animal on the visit at all, not even Eufy's 'pet'", async () => {
  const h = house();
  const v = h.rt.visits;
  v.animalsOf = (id) => h.rt.animals.of(id);
  const a = v.event({ sn: CAM, kind: "pet", state: true, at: 1e12 });
  v.detected(a.id, CAM, { labels: { animal: { score: 0.9, area: 0.05, box: [0.5, 0.5, 0.7, 0.6], frame: 1 } } }, { id: "c1", start: 1e12 });
  h.rt.animals.list.set(a.id, [{ name: "Felix", maybe: false, kind: "cat" }]);
  assert.deepEqual((await fix(h.rt, h.api, { visit: a.id, what: "animal", i: 0, name: "Felix" })).none, false);
  assert.equal(h.rt.animals.of(a.id)[0].name, null);
  assert.deepEqual(v.view(v.raw(a.id)).labels, ["animal"], "still an animal, only not Felix");
  assert.equal(h.corrections.summary().last[0].was, "Felix");
  assert.deepEqual((await fix(h.rt, h.api, { visit: a.id, what: "animal", i: 0 })).none, true);
  assert.deepEqual(v.view(v.raw(a.id)).labels, [], "no animal");
  assert.deepEqual(v.view(v.raw(a.id)).animals, []);
});

test("'Forkert' on a line's notification: that crossing is none - the next time the visit is told it's gone", async () => {
  const h = house();
  const b = new Boundaries({ dataDir: tmp(), now: () => 1e12 });
  const l = b.create({ sn: CAM, kind: "alert", name: "Lågen", points: [[0.1, 0.6], [0.9, 0.6]], out: -1 });
  const v = h.rt.visits;
  v.boundaries = b;
  const raw = v.event({ sn: CAM, kind: "person", state: true, at: 1e12 });
  const pathOf = (ys) => ys.map((y, i) => ({ t: i, box: [y - 0.3, 0.45, y, 0.55] }));
  v.detected(raw.id, CAM, { labels: {}, people: [{ path: pathOf([0.9, 0.8, 0.7, 0.5, 0.4]) }] }, { id: "c1", start: 1e12 });
  const cr = v.view(v.raw(raw.id)).person_tracks[0].lines;
  assert.equal(cr.length, 1);
  await fix(h.rt, h.api, { visit: raw.id, what: "line", line: l.id, at: cr[0].at });
  assert.equal(v.view(v.raw(raw.id)).person_tracks[0].lines, undefined);
  assert.deepEqual(v.raw(raw.id).lineFixes, [{ line: l.id, at: cr[0].at }], "kept on the visit (visits.json)");
  const e = h.corrections.summary().last[0];
  assert.deepEqual([e.how, e.kind, e.src], ["fix_line", "wrong", `line_${l.id}`]);
  await assert.rejects(fix(h.rt, h.api, { visit: raw.id, what: "dance" }), (e) => e.code === "invalid");
  b.stop();
});

test("the add-on's `fix` command (from Home Assistant's button) reaches the same corrections", async () => {
  const { Api } = require("../src/api");
  const h = house();
  const raw = h.rt.visits.event({ sn: CAM, kind: "person", state: true, at: 1e12 });
  h.rt.visits.people(raw.id, [{ name: "Bo", source: "builtin", confidence: 0.9, maybe: false }]);
  const api = Object.create(Api.prototype);
  Object.assign(api, { visits: h.rt.visits, faces: h.rt.faces, store: h.rt.store, pipeline: { ...h.rt.pipeline, animals: h.rt.animals },
                       uiAction: h.api.uiAction });
  const r = await api._cmd({ cmd: "fix", visit: raw.id, what: "not", name: "Bo" });
  assert.equal(r.removed, 1);
  assert.deepEqual(h.taughtBack, [[raw.id, "Bo", null]]);
});
