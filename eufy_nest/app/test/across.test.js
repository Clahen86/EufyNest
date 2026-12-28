// Ukendt person beside a chosen name, people counted across cameras, and coloured frames for an earlier visit.
const test = require("node:test");
const assert = require("node:assert");
const { Visits, trimUnknown } = require("../src/visits");
const { countAcross } = require("../src/across");

const INFO = { A: { name: "Dør", type: 8 }, B: { name: "Fordør", type: 8 } };
const visit = () => {
  const v = new Visits({ info: (sn) => INFO[sn] });
  const x = v.event({ sn: "A", kind: "person", state: true, at: 1 });
  v.event({ sn: "B", kind: "person", state: true, at: 2 });
  return [v, x.id];
};
const unknown = { name: null, source: "eufy", confidence: 0, maybe: false };
const named = (n) => ({ name: n, source: "manual", confidence: 1, maybe: false });
// unit prints: e(0) and e(1) are unlike (cosine 0), mix(0, 1, w) leans to the first
const e = (i) => Array.from({ length: 8 }, (_v, k) => (k === i ? 1 : 0));
const mix = (i, j, w) => { const a = e(i).map((x, k) => x * w + e(j)[k] * (1 - w)); const n = Math.hypot(...a); return a.map((x) => x / n); };

test("a name chosen for Eufy's unknown person replaces it (no 'A og Ukendt person')", () => {
  const [v, id] = visit();
  v.people(id, [unknown]);
  assert.equal(v.view(v.raw(id)).people.length, 1);
  v.people(id, [...v.raw(id).people, named("A")], { added: true });
  assert.deepEqual(v.view(v.raw(id)).people.map((p) => p.name), ["A"]);
  v.stop();
});

test("the unknown stays when more people were seen than are named", () => {
  const [v, id] = visit();
  v.detected(id, "B", { persons: [{}, {}, {}], labels: {} });
  v.people(id, [unknown, named("A")], { added: true });
  assert.deepEqual(v.view(v.raw(id)).people.map((p) => p.name), [null, "A"]);
  v.people(id, [...v.raw(id).people, named("B"), named("C")], { added: true });
  assert.deepEqual(v.view(v.raw(id)).people.map((p) => p.name), ["A", "B", "C"]);
  v.stop();
});

test("an older visit kept with both shows only the name", () => {
  assert.deepEqual(trimUnknown([unknown, named("A")], 0).map((p) => p.name), ["A"]);
  assert.deepEqual(trimUnknown([named("A"), { name: null }, named("B")], 0).map((p) => p.name), ["A", "B"]);
  assert.deepEqual(trimUnknown([unknown], 0).map((p) => p.name), [null], "nobody named: Ukendt person");
  const [v, id] = visit();
  v.raw(id).people = [unknown, named("A")];  // (as saved by an earlier version)
  assert.deepEqual(v.view(v.raw(id)).people.map((p) => p.name), ["A"]);
  assert.deepEqual(v.view(v.raw(id)).names, ["A"]);
  v.stop();
});

test("across cameras: the same person once, someone unlike everyone else counts", () => {
  // the doorbell's close-up of the adult against the drive's three (0.40-0.57 for the same person): still three
  assert.equal(countAcross([{ sn: "A", n: 1, looks: [mix(0, 5, 0.5)] }, { sn: "B", n: 3, looks: [e(0), e(1), e(2)] }]), 3);
  // two different people, one on each camera
  assert.equal(countAcross([{ sn: "A", n: 1, looks: [e(0)] }, { sn: "B", n: 1, looks: [e(1)] }]), 2);
  // the same one on two clips of one camera and on the doorbell
  assert.equal(countAcross([{ sn: "A", n: 1, looks: [e(0)] }, { sn: "A", n: 1, looks: [mix(0, 1, 0.8)] }, { sn: "B", n: 1, looks: [mix(0, 2, 0.7)] }]), 1);
  // one person can't be two people of one frame: two in a frame stay two
  assert.equal(countAcross([{ sn: "A", n: 2, looks: [e(0), mix(0, 1, 0.9)] }]), 2);
  // without prints on every clip: the most at once (as before)
  assert.equal(countAcross([{ sn: "A", n: 1, looks: null }, { sn: "B", n: 2, looks: [e(0), e(1)] }]), 2);
  // more than 4 at once: those past the prints count on top
  assert.equal(countAcross([{ sn: "A", n: 6, looks: [e(0), e(1), e(2), e(3)] }, { sn: "B", n: 1, looks: [e(4)] }]), 7);
});

test("crowdAcross only ever raises the count", () => {
  const [v, id] = visit();
  v.detected(id, "B", { persons: [{}, {}], labels: {} });
  v.crowdAcross(id, 1);
  assert.equal(v.raw(id).crowd, 2);
  v.crowdAcross(id, 3);
  assert.equal(v.view(v.raw(id)).crowd, 3);
  v.stop();
});

test("an earlier visit with several people and no frames gets them once", async () => {
  const { EventEmitter } = require("events");
  const { Pipeline } = require("../src/pipeline");
  const visits = new Visits({ setTimer: () => 0, clearTimer: () => {} });
  const bridge = new EventEmitter();
  bridge.device = () => null; bridge.snapshotFile = () => null;
  const fs = require("fs"), os = require("os"), path = require("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grp-"));
  fs.writeFileSync(path.join(dir, "c1.mp4"), "x");
  let runs = 0;
  const detector = {
    detect: async () => { runs += 1; return { labels: {}, persons: [{ box: [0, 0, 0.5, 0.5], frame: 2 }, { box: [0.5, 0.5, 1, 1], frame: 2 }] }; },
    saveFrame: async (_f, _s, out) => { fs.writeFileSync(out, "j"); return true; },
    markFrame: async (_f, _b, out) => { fs.writeFileSync(out, "m"); return true; },
  };
  const store = { file: (id, ext = "mp4") => path.join(dir, `${id}.${ext}`) };
  const p = new Pipeline({ bridge, visits, store, detector, faces: null });
  const x = visits.event({ sn: "B", kind: "person", state: true, at: 1 });
  const v = visits.raw(x.id);
  v.crowd = 2; v.clips = [{ id: "c1", sn: "B" }];
  assert.equal(await p.groupLater(v), true);
  assert.equal(v.group.boxes.length, 2);
  assert.equal(await p.groupLater(v), false, "once");
  assert.equal(runs, 1);
  visits.stop();
});
