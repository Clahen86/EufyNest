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

// ---- 0.24.1: people coming out one after another on one camera each count (tracks of the 4-a-second frames)
const { clipPeople } = require("../src/across");
const { personTracks } = require("../src/tracks");
const box = (x) => [0.2, x, 0.9, x + 0.15];

test("one clip: A then B at the door (never together) are two people; the same person lost for a moment is one", () => {
  const tracks = [{ from: 0, to: 1, area: 0.3 }, { from: 2, to: 3, area: 0.2 }];
  assert.equal(clipPeople(tracks, [e(0), e(1)]).n, 2);
  assert.equal(clipPeople(tracks, [e(0), mix(0, 1, 0.95)]).n, 1);  // (close prints, one after the other: one person)
  // no chaining: A~X and X~B close, A and B not - X joins one of them, the other stays
  assert.equal(clipPeople([{ area: 0.3 }, { area: 0.2 }, { area: 0.1 }], [e(0), mix(0, 1, 0.5), e(1)]).n, 2);
  assert.deepEqual(clipPeople([], null), { n: 0, looks: [], idx: [] });
});

test("A and B one after another on the doorbell, A on the drive: 2 people, and the unknown stays beside one name", () => {
  const door = clipPeople([{ from: 0, to: 1.5, area: 0.4 }, { from: 2, to: 4, area: 0.3 }], [e(0), e(1)]);
  const drive = { sn: "B", n: 1, looks: [mix(0, 2, 0.8)] };  // (A from further off: a lower but clear likeness)
  assert.equal(countAcross([{ sn: "A", ...door }, drive]), 2);
  const [v, id] = visit();
  v.crowdAcross(id, countAcross([{ sn: "A", ...door }, drive]));
  v.people(id, [unknown, named("A")], { added: true });
  assert.deepEqual(v.view(v.raw(id)).people.map((p) => p.name).sort(), ["A", null].sort());
});

test("personTracks: each person followed through the frames, a stray single box left out, largest first", () => {
  // (the second person 4 frames later: past the gap a track is kept open across - tracks.MAX_GAP)
  const frames = [[box(0.1)], [box(0.12)], [box(0.14)], [], [], [], [box(0.6)], [box(0.62), box(0.3)]];
  const at = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 2.5];
  const t = personTracks(frames, at);
  assert.equal(t.length, 2);
  assert.deepEqual(t.map((x) => [x.from, x.to]).sort(), [[0, 0.5], [2, 2.5]]);
});

test("who drove follows a corrected name ('Ikke Bo?' -> Anna)", () => {
  const [v, id] = visit();
  v.people(id, [named("Bo")]);
  v.drove(id, { plate: "AB12345", names: ["Bo"], maybe: false, at: 5 });
  v.people(id, [named("Anna")]);
  assert.deepEqual(v.view(v.raw(id)).drove.names, ["Anna"]);
  assert.equal(v.view(v.raw(id)).drove.maybe, false);
  v.stop();
});
