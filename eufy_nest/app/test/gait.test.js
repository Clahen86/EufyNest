"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const g = require("../src/gait");
const { Hints } = require("../src/hints");
const { Pipeline } = require("../src/pipeline");

/**
 * A made-up walker's 17 body points over time, in frame pixels: `leg` / `torso` lengths, a stride `period` (s), `speed`
 * (body heights a second), `arm` swing. Facing the camera a little (shoulders apart).
 */
function walker({ leg = 90, torso = 60, period = 1.0, speed = 0.8, arm = 0.08, x0 = 100 } = {}) {
  const head = 25, height = (head + torso + leg) * 1.0;
  return (t) => {
    const x = x0 + speed * height * t, ph = Math.sin((2 * Math.PI * t) / period);
    const yHead = 60, ySho = yHead + head, yHip = ySho + torso, yAnk = yHip + leg;
    const pts = Array.from({ length: 17 }, () => [0, 0, 0]);
    const set = (i, y, xx) => { pts[i] = [y, xx, 0.9]; };
    set(0, yHead, x); set(1, yHead - 3, x - 4); set(2, yHead - 3, x + 4);
    set(5, ySho, x - 0.12 * height); set(6, ySho, x + 0.12 * height);
    set(11, yHip, x - 0.07 * height); set(12, yHip, x + 0.07 * height);
    set(9, yHip, x - arm * height * ph); set(10, yHip, x + arm * height * ph);
    set(13, yHip + leg / 2, x + 0.1 * height * ph); set(14, yHip + leg / 2, x - 0.1 * height * ph);
    set(15, yAnk, x + 0.2 * height * ph); set(16, yAnk, x - 0.2 * height * ph);
    return pts;
  };
}
const posesOf = (w, n = 20, span = 2.5) => Array.from({ length: n }, (_v, i) => ({ t: (span * i) / (n - 1), pts: w((span * i) / (n - 1)) }));

test("gait: two people walking past each other stay two tracks (IoU and nearness)", () => {
  const frames = [0, 1, 2, 3].map((s) => [[0.2, 0.1 + s * 0.12, 0.8, 0.2 + s * 0.12], [0.25, 0.8 - s * 0.12, 0.85, 0.9 - s * 0.12]]);
  const tr = g.trackPersons(frames);
  assert.equal(tr.length, 2);
  assert.ok(tr.every((t) => t.boxes.length === 4));
  assert.equal(g.sampleTimes(tr[0]).length, 20, "~20 samples a track");
});

test("gait: a walker's print - build, stride rhythm, speed and arm swing; the same walker matches, another doesn't", () => {
  const a = g.gaitPrint(posesOf(walker({ period: 1.0 })));
  assert.ok(Math.abs(a.period - 1.0) <= 0.13, `period ${a.period}`);
  assert.ok(Math.abs(a.leg_torso - 1.5) < 0.1, `leg/torso ${a.leg_torso}`);
  assert.ok(a.speed > 0.6 && a.speed < 1.0 && a.arm > 0);
  const same = g.gaitPrint(posesOf(walker({ period: 1.02, x0: 300 })));
  const other = g.gaitPrint(posesOf(walker({ leg: 70, torso: 75, period: 0.7, speed: 1.3, arm: 0.02 })));
  assert.ok(g.similarity(a, same) > 0.8, `same ${g.similarity(a, same)}`);
  assert.ok(g.similarity(a, other) < 0.35, `other ${g.similarity(a, other)}`);
  // standing still: build only, no gait
  const still = g.gaitPrint(posesOf(walker({ speed: 0 })));
  assert.equal(still.period, undefined);
  assert.ok(still.leg_torso);
});

test("gait: names for several persons - the best assignment, never one name twice, only when clear", () => {
  const p = g.assign([
    [{ name: "Anna", score: 2.0, why: [] }, { name: "Bo", score: 1.9, why: [] }],
    [{ name: "Anna", score: 2.6, why: [] }, { name: "Bo", score: 0.4, why: [] }],
  ]);
  assert.deepEqual(p.map((x) => x && x.name), ["Bo", "Anna"], "Anna is clearly the second one: the first is Bo");
  assert.deepEqual(g.assign([[{ name: "Anna", score: 2, why: [] }, { name: "Bo", score: 1.8, why: [] }]]).map((x) => x && x.name), [null], "not clear: no name");
  assert.deepEqual(g.assign([[{ name: "Anna", score: 1.2, why: [] }]]), [null], "too weak");
});

test("gait in the vote: learnt under a sure name, it suggests 'sandsynligvis' with 'gait'; a correction takes the visit's clues back", () => {
  const h = new Hints({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "en-g-")), "hints.json") });
  const bo = g.gaitPrint(posesOf(walker())), cy = g.gaitPrint(posesOf(walker({ leg: 70, torso: 75, period: 0.7, speed: 1.3, arm: 0.02 })));
  ["v1", "v2", "v3"].forEach((v) => h.learn("Bo", { gait: bo, visit: v, sn: "DOOR", at: Date.now(), box: [0.1, 0.3, 0.8, 0.5] }));
  ["v4", "v5", "v6"].forEach((v) => h.learn("Cy", { gait: cy, visit: v }));
  const s = h.scores(["Bo", "Cy"], { gait: g.gaitPrint(posesOf(walker({ x0: 200 }))) });
  assert.equal(s[0].name, "Bo");
  assert.ok(s[0].why.includes("gait"));
  assert.ok(s[1].score < 0, "Cy walks differently");
  const home = h.scores(["Bo", "Cy"], { gait: g.gaitPrint(posesOf(walker({ x0: 200 }))), home: ["Bo"] });
  assert.ok(home[0].score < s[0].score, "already home: less likely the one arriving");
  assert.ok(h.unlearn("v1", "Bo"));
  assert.equal(h.d.gait.Bo.length, 2);
  assert.equal(h.d.height.Bo.DOOR.length, 2, "its height too");
  assert.equal(h.unlearn("v1", "Bo"), false, "once");
});

// ---- the pipeline's gait step ----

function pipe({ household = ["Anna", "Bo", "Cy"], perFrame = 70, home = [] } = {}) {
  const h = new Hints({});
  const visits = Object.assign(new EventEmitter(), { set: [], people(id, p) { this.set.push([id, p]); } });
  const p = new Pipeline({ bridge: new EventEmitter(), visits });
  p.hints = h;
  p.context = () => ({ household, home });
  const logs = [];
  const orig = console.log;
  p.detector = {
    tracksPoses: [],
    async poses(_file, tracks) {
      const out = tracks.map((_t, k) => ({ poses: this.tracksPoses[k] || [], ms: perFrame * 20, perFrame }));
      return perFrame > 250 ? { skipped: "slow", perFrame, tracks: out.slice(0, 1) } : { tracks: out };
    },
  };
  return { p, h, visits, logs, capture: () => { console.log = (m) => logs.push(m); return () => { console.log = orig; }; } };
}
const oneTrack = [[[0.2, 0.3, 0.8, 0.4]], [[0.2, 0.4, 0.8, 0.5]], [[0.2, 0.5, 0.8, 0.6]]];
const twoTracks = [0, 1, 2].map((s) => [[0.2, 0.1 + s * 0.1, 0.8, 0.2 + s * 0.1], [0.2, 0.8 - s * 0.1, 0.8, 0.9 - s * 0.1]]);

test("gait in the pipeline: learnt from a sure face; then a faceless visit is 'sandsynligvis Bo (gait)' - never sure; the log has the cost", async () => {
  const s = pipe();
  const restore = s.capture();
  const W = { bo: walker(), cy: walker({ leg: 70, torso: 75, period: 0.7, speed: 1.3, arm: 0.02 }) };
  for (const [i, who] of [["1", "Bo"], ["2", "Bo"], ["3", "Bo"], ["4", "Cy"], ["5", "Cy"], ["6", "Cy"]]) {
    s.p.detector.tracksPoses = [posesOf(who === "Bo" ? W.bo : W.cy)];
    await s.p._gait({ id: `v${i}`, start: 1e12, people: [{ name: who, source: "builtin" }] }, { sn: "DOOR", start: 1e12 }, "f.mp4", { personFrames: oneTrack });
  }
  assert.equal(s.h.d.gait.Bo.length, 3);
  s.p.detector.tracksPoses = [posesOf(walker({ x0: 250 }))];
  await s.p._gait({ id: "v9", start: 1e12, people: [{ name: null }] }, { sn: "DOOR", start: 1e12 }, "f.mp4", { personFrames: oneTrack });
  restore();
  const [, people] = s.visits.set[s.visits.set.length - 1];
  assert.deepEqual(people.map((x) => [x.name, x.maybe, x.source]), [["Bo", true, "hints"]], "the unknown person is probably Bo - not a sure name");
  assert.ok(people[0].why.includes("gait"));
  assert.ok(s.logs.some((l) => /^gait on clip of visit v9: 1 track, 20 poses, \+\d+ ms$/.test(l)), s.logs.join("\n"));
  assert.ok(!s.logs.some((l) => /Bo|Cy/.test(l)), "no names in the log");
});

test("gait in the pipeline: two faceless persons get two different names; a sure face on one camera is the same person on the next (30 s)", async () => {
  const s = pipe();
  const restore = s.capture();
  const W = { bo: walker(), cy: walker({ leg: 70, torso: 75, period: 0.7, speed: 1.3, arm: 0.02 }) };
  for (const [i, who] of [["1", "Bo"], ["2", "Bo"], ["3", "Bo"], ["4", "Cy"], ["5", "Cy"], ["6", "Cy"]]) {
    s.p.detector.tracksPoses = [posesOf(who === "Bo" ? W.bo : W.cy)];
    await s.p._gait({ id: `v${i}`, start: 1e12, people: [{ name: who, source: "builtin" }] }, { sn: "DOOR", start: 1e12 }, "f.mp4", { personFrames: oneTrack });
  }
  s.p.detector.tracksPoses = [posesOf(walker({ leg: 70, torso: 75, period: 0.7, speed: 1.3, arm: 0.02, x0: 50 })), posesOf(walker({ x0: 400 }))];
  await s.p._gait({ id: "v20", start: 1e12, people: [{ name: null }, { name: null }] }, { sn: "DOOR", start: 1e12 }, "f.mp4", { personFrames: twoTracks });
  const [, two] = s.visits.set[s.visits.set.length - 1];
  assert.deepEqual(two.map((x) => x.name).sort(), ["Bo", "Cy"]);
  // the same visit: Bo's face at the door, then a faceless person in the garden 10 s later who walks like him: no new guess
  const before = s.visits.set.length;
  s.p.detector.tracksPoses = [posesOf(walker())];
  await s.p._gait({ id: "v30", start: 2e12, people: [{ name: "Bo", source: "builtin" }] }, { sn: "DOOR", start: 2e12 }, "f.mp4", { personFrames: oneTrack });
  s.p.detector.tracksPoses = [posesOf(walker({ x0: 300 }))];
  await s.p._gait({ id: "v30", start: 2e12, people: [{ name: "Bo", source: "builtin" }] }, { sn: "GARDEN", start: 2e12 + 10e3 }, "f.mp4", { personFrames: oneTrack });
  restore();
  assert.equal(s.visits.set.length, before, "one visit, one name: nothing added");
  assert.equal(s.p._tracks.get("v30")[1].name, "Bo");
});

test("gait in the pipeline: too slow a frame - skipped and said in the log", async () => {
  const s = pipe({ perFrame: 400 });
  const restore = s.capture();
  s.p.detector.tracksPoses = [posesOf(walker())];
  await s.p._gait({ id: "v1", start: 1e12, people: [{ name: null }] }, { sn: "DOOR", start: 1e12 }, "f.mp4", { personFrames: twoTracks });
  restore();
  assert.ok(s.logs.some((l) => /^gait skipped on clip of visit v1: slow \(400 ms a frame\)$/.test(l)), s.logs.join("\n"));
});

// ---- 0.19.0: who drove the car ----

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
