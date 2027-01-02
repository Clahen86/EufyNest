"use strict";
// The clearest face of each person, and the picture where everybody is seen best (bestface.js). The case: two came out at
// the door one after another - one's only clear face was the very first frame (half a second later larger, looking down),
// the other's largest picture showed the back of the head; the coloured frames sat on a back cut off by the border
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { clarity, trackOf, facePlan, frameQuality, airy } = require("../src/bestface");
const { Pipeline } = require("../src/pipeline");
const { Visits } = require("../src/visits");

const A = [{ t: 0, box: [0.29, 0, 1, 0.31] }, { t: 0.25, box: [0.25, 0.08, 0.99, 0.45] }, { t: 0.5, box: [0.24, 0.12, 0.99, 0.54] }, { t: 0.75, box: [0.29, 0.26, 0.99, 0.67] }];
const B = [{ t: 2.25, box: [0.33, 0, 1, 0.19] }, { t: 2.5, box: [0.33, 0, 0.98, 0.24] }, { t: 3, box: [0.31, 0, 0.99, 0.31] }, { t: 4, box: [0.3, 0.15, 0.99, 0.73] }];
const track = (path_, at) => ({ from: path_[0].t, to: path_.at(-1).t, at, box: path_.find((p) => p.t === at).box, area: 0.3, path: path_ });

test("clarity: the measured faces of the case in the right order; unknown numbers say nothing", () => {
  const clear = clarity({ score: 0.93, norm: 10.7, lm: true }), back = clarity({ score: 0.77, norm: 4.1, lm: false });
  assert.ok(clear > 10 && back < 2);
  assert.equal(clarity({ score: 0.9 }), null);
  assert.equal(clarity(null), null);
});

test("the frames tried: coming in and the largest first, then spread; never the tiny ones far off", () => {
  assert.deepEqual(facePlan(track(A, 0.5), 2).map((p) => p.t), [0, 0.5]);
  assert.deepEqual(facePlan(track(B, 4), 8).map((p) => p.t).sort(), [2.25, 2.5, 3, 4]);
  const far = [...B, { t: 9, box: [0.4, 0.5, 0.5, 0.52] }];
  assert.ok(!facePlan(track(far, 4), 8).some((p) => p.t === 9));
});

test("a frame's quality: two whole persons beat larger ones cut off or in front of each other; a seen face adds", () => {
  const whole = [[0.33, 0.5, 0.72, 0.59], [0.41, 0.79, 0.82, 0.9]];
  assert.ok(frameQuality(whole) > frameQuality([[0.34, 0, 1, 0.19], [0.63, 0.71, 1, 1]]));
  assert.ok(frameQuality(whole) > frameQuality([[0.3, 0.51, 0.99, 0.74], [0.46, 0.35, 0.99, 0.64]]));
  assert.ok(frameQuality(whole, [10.8, null]) > frameQuality(whole));
  assert.equal(frameQuality([]), 0);
});

test("the coloured frames get some air, never outside the picture", () => {
  const [y0, x0, y1, x1] = airy([0.3, 0.4, 0.8, 0.6]);
  assert.ok(y0 < 0.3 && x0 < 0.4 && y1 > 0.8 && x1 > 0.6);
  assert.deepEqual(airy([0, 0, 1, 1]), [0, 0, 1, 1]);
});

test("a box is tied to its track by second and place", () => {
  const ts = [track(B, 4), track(A, 0.5)];
  assert.equal(trackOf(ts, 0.5, [0.24, 0.12, 0.99, 0.54]), 1);
  assert.equal(trackOf(ts, 7, [0.24, 0.12, 0.99, 0.54]), -1);
});

function pipe({ look, res }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-best-"));
  const store = { file: (n, e = "mp4") => path.join(dir, `${n}.${e}`) };
  const got = [], saved = [], marked = [];
  const visits = new Visits({ info: () => ({ name: "x" }) });
  const v = visits.event({ sn: "BELL", kind: "person", state: true, at: 1000 });
  const detector = {
    faceTries: 8, detect: async () => res,
    frameShots: async (_f, times, fileOf) => { for (const t of times) fs.writeFileSync(fileOf(t), String(t)); return times; },
    saveFrame: async (_f, t, out) => { saved.push([path.basename(out), t]); fs.writeFileSync(out, String(t)); return true; },
    markFrame: async (_src, boxes, out) => { marked.push(boxes); fs.writeFileSync(out, "m"); return true; },
  };
  const faces = { useBuiltin: () => true, allowed: () => true, look: async (f, box) => look(Number(fs.readFileSync(f, "utf8")), box),
                  clip: async (_id, _sn, hits) => { got.push(hits); return null; }, people: () => [], teachable: () => true, facesOf: () => [] };
  const p = new Pipeline({ bridge: Object.assign(new EventEmitter(), { snapshotFile: () => null }), visits, store, detector, faces });
  return { p, v, got, saved, marked, dir, stop: () => { visits.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test("two one after another: each gets the clearest face, not the largest picture; the other tries are deleted", async () => {
  const people = [track(B, 4), track(A, 0.5)];
  const CLEAR = { 0: { score: 0.93, norm: 10.7, size: 118, lm: true }, 0.25: { score: 0.65, norm: 7.5, size: 174, lm: true },
                  2.5: { score: 0.92, norm: 9.8, size: 159, lm: true }, 3: { score: 0.9, norm: 9.1, size: 138, lm: true }, 4: { score: 0.77, norm: 4.1, size: 190, lm: false } };
  const s = pipe({ look: (t) => CLEAR[t] || null, res: { labels: { person: { score: 0.9, frame: 4, area: 0.39, box: B[3].box } }, people, persons: [{ frame: 4, area: 0.39, box: B[3].box }], ms: 1 } });
  await s.p._detectOne({ id: "c1", sn: "BELL", visit: s.v.id, start: 1000 }, "/nowhere.mp4");
  assert.deepEqual(s.got[0].map((h) => [h.frame, h.track]), [[4, "c1#0"]], "the quick name first, as before");
  assert.deepEqual(s.got[1].map((h) => [h.frame, h.track]), [[0, "c1#1"], [2.5, "c1#0"]]);
  assert.deepEqual(fs.readdirSync(s.dir).filter((f) => /-t\d+\.jpg$/.test(f)).sort(), ["c1-t0.jpg", "c1-t250.jpg"]);
  s.stop();
});

test("the group's picture: another camera's clearly better one takes over - not once somebody was named in it", async () => {
  const two = (boxes, frame) => ({ labels: { person: { score: 0.9, frame, area: 0.1, box: boxes[0] } }, people: [], persons: boxes.map((box) => ({ box, frame, area: 0.1 })), ms: 1 });
  const cut = two([[0.34, 0, 1, 0.19], [0.63, 0.71, 1, 1]], 2.25), whole = two([[0.33, 0.5, 0.72, 0.59], [0.41, 0.79, 0.82, 0.9]], 3.5);
  for (const named of [false, true]) {
    const s = pipe({ look: () => null, res: cut });
    await s.p._detectOne({ id: "c1", sn: "BELL", visit: s.v.id, start: 1000 }, "/nowhere.mp4");
    assert.equal(s.v.group.file, "c1-persons");
    if (named) s.v.group.names[0] = "Anna";
    s.p.detector.detect = async () => whole;
    await s.p._detectOne({ id: "c2", sn: "YARD", visit: s.v.id, start: 2000 }, "/nowhere.mp4");
    assert.equal(s.v.group.file, named ? "c1-persons" : "c2-persons");
    s.p.detector.detect = async () => cut;
    await s.p._detectOne({ id: "c3", sn: "BELL", visit: s.v.id, start: 3000 }, "/nowhere.mp4");
    assert.equal(s.v.group.file, named ? "c1-persons" : "c2-persons", "a worse one never takes it back");
    s.stop();
  }
});

test("within a clip: the candidate frame where a face is seen", async () => {
  const f = (frame, dx) => ({ frame, persons: [[0.3, 0.2 + dx, 0.7, 0.3 + dx], [0.3, 0.6 + dx, 0.7, 0.7 + dx]].map((box) => ({ box, frame, area: 0.04 })), animals: [] });
  const fs_ = [f(1, 0), f(3, 0.02)];
  const mk = (i) => track([1, 3].map((t, k) => ({ t, box: fs_[k].persons[i].box })), 1);
  const s = pipe({ look: (t) => (t === 3 ? { score: 0.9, norm: 9, size: 90, lm: true } : null),
                   res: { labels: { person: { score: 0.9, frame: 1, area: 0.04, box: fs_[0].persons[0].box } }, people: [mk(0), mk(1)], persons: fs_[0].persons, crowdFrames: fs_, ms: 1 } });
  await s.p._detectOne({ id: "c1", sn: "YARD", visit: s.v.id, start: 1000 }, "/nowhere.mp4");
  assert.deepEqual(s.saved.find((x) => x[0] === "c1-persons.jpg"), ["c1-persons.jpg", 3]);
  s.stop();
});
