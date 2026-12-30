// 0.25.5: one came home through the door, 38 s later a car came with two others - all within the visit's gap (90 s), so one
// visit. Afterwards it is split where the doorbell saw the first one go in and nothing followed for 25 s.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { Visits } = require("../src/visits");
const { Pipeline } = require("../src/pipeline");
const { Faces } = require("../src/faces");
const { Animals } = require("../src/animals");
const { trackWay, wentIn } = require("../src/tracks");

const tick = () => new Promise((r) => setImmediate(r));
const T0 = Date.UTC(2026, 11, 29, 16, 0, 0);
const INFO = { A: { name: "Dørklokke", doorbell: true }, B: { name: "Fordør" } };
const ROLES = { A: "door", B: "outside_in" };
// coming towards the doorbell, the feet down the picture and cut off at the bottom: went in
const IN = [{ t: 0, box: [0.3, 0.4, 0.6, 0.5] }, { t: 3, box: [0.3, 0.35, 0.85, 0.55] }, { t: 6, box: [0.2, 0.3, 0.995, 0.6] }];
// walking away from it: smaller and up the picture
const OUT = [...IN].reverse().map((p, i) => ({ t: i * 3, box: p.box }));
const WALK = [{ t: 0, box: [0.4, 0.2, 0.6, 0.3] }, { t: 5, box: [0.35, 0.4, 0.7, 0.55] }];
const WALK2 = [{ t: 0, box: [0.4, 0.6, 0.6, 0.7] }, { t: 5, box: [0.35, 0.7, 0.7, 0.85] }];

/**
 * The real case with fake people: c1 Fordør (Anna, 15 s), c2 the doorbell (Anna goes in, 9 s), `gap` s later c3 Fordør
 * (the car, 13 s), c4 Fordør (Bo and Cy walk in, 20 s), c5 the doorbell (Bo, 7 s).
 */
function world({ gap = 38, roles = ROLES, door = IN, file = null, faces = null, animals = null } = {}) {
  const visits = new Visits({ info: (sn) => INFO[sn], setTimer: () => 0, clearTimer: () => {}, file });
  const bridge = Object.assign(new EventEmitter(), { device: () => null, snapshotFile: () => null });
  const queue = Object.assign(new EventEmitter(), { jobs: [], current: null, add() {} });
  const p = new Pipeline({ bridge, visits, queue, store: null, detector: null, faces });
  if (animals) p.animals = animals;
  if (faces) visits.faceSpots = (id) => faces.spotsOf(id);
  p.roles = () => roles;
  const told = [];
  visits.on("visit", (v) => told.push(v));
  const later = 14 + gap;  // c2 ends 14 s in
  const clips = [
    { id: "c1", sn: "B", at: 0, s: 15, kind: "person", res: { persons: [{}], people: [{ path: WALK }], labels: { person: { score: 0.9, area: 0.1, frame: 3, file: "c1-person", box: [0.3, 0.3, 0.7, 0.5] } } } },
    { id: "c2", sn: "A", at: 5, s: 9, kind: "person", res: { persons: [{}], people: [{ path: door }], labels: { person: { score: 0.9, area: 0.2, frame: 2, file: "c2-person", box: [0.2, 0.3, 0.9, 0.6] } } } },
    { id: "c3", sn: "B", at: later, s: 13, kind: "vehicle", res: { persons: [], people: [], labels: { car: { score: 0.8, area: 0.3, frame: 4, file: "c3-car", box: [0.3, 0.1, 0.8, 0.9] } } } },
    { id: "c4", sn: "B", at: later + 8, s: 20, kind: "person", res: { persons: [{}, {}], people: [{ path: WALK }, { path: WALK2 }],
      labels: { person: { score: 0.9, area: 0.12, frame: 5, file: "c4-person", box: [0.35, 0.4, 0.7, 0.55] } } } },
    { id: "c5", sn: "A", at: later + 23, s: 7, kind: "person", res: { persons: [{}], people: [{ path: IN }], labels: { person: { score: 0.9, area: 0.25, frame: 2, file: "c5-person", box: [0.2, 0.3, 0.995, 0.6] } } } },
  ];
  const id = visits.event({ sn: "B", kind: "person", state: true, at: T0 }).id;
  for (const c of clips) visits.event({ sn: c.sn, kind: c.kind, state: true, at: T0 + c.at * 1000 });
  return { visits, p, queue, told, clips, id,
    analyse(list = clips) {
      for (const c of list) {
        visits.clip(id, { id: c.id, sn: c.sn, seconds: c.s, bytes: 1, start: T0 + c.at * 1000 });
        visits.detected(id, c.sn, c.res, { id: c.id, start: T0 + c.at * 1000 });
      }
    } };
}

test("towards the door and gone at its border: went in; walking away, or only past: not", async () => {
  assert.equal(trackWay(IN), "towards");
  assert.equal(wentIn(IN), true);
  assert.equal(trackWay(OUT), "away");
  assert.equal(wentIn(OUT), false);
  assert.equal(wentIn(WALK), false, "towards, but never near the door");
  // a doorbell close up the whole time (cut off, 37-40 % of the picture, feet at the bottom): no growing - still gone in
  const CLOSE = [0, 1, 2].map((t) => ({ t, box: [0.36 - t * 0.01, 0.2, 1, 0.8] }));
  assert.equal(trackWay(CLOSE), null);
  assert.equal(wentIn(CLOSE), true);
  // small at the bottom edge (someone passing far below): not at the door
  assert.equal(wentIn([0, 1].map((t) => ({ t, box: [0.9, 0.4, 1, 0.5] }))), false);
});

test("the real case: five clips become two visits, each with its own clips, cameras and persons", async () => {
  const w = world();
  w.analyse();
  assert.equal(w.visits.recent.length, 1, "nothing split while the visit is open");
  w.told.length = 0;
  w.visits._close();
  await tick();
  assert.equal(w.visits.recent.length, 2);
  const [later, first] = w.visits.recent;  // (newest first)
  assert.equal(first.id, w.id);
  assert.deepEqual(first.clips.map((c) => c.id), ["c1", "c2"]);
  assert.deepEqual(later.clips.map((c) => c.id), ["c3", "c4", "c5"]);
  const a = w.visits.view(first), b = w.visits.view(later);
  assert.equal(a.crowd, 1);
  assert.equal(b.crowd, 2);
  assert.deepEqual(a.labels, ["person"], "the car came with the second visit");
  assert.deepEqual(b.labels.sort(), ["car", "person"]);
  assert.deepEqual(a.cameras.map((c) => c.sn), ["B", "A"]);
  assert.deepEqual(b.cameras.map((c) => c.sn), ["B", "A"]);
  assert.equal(b.start, T0 + 52e3);
  assert.equal(a.end, T0 + 5e3);
  assert.equal(a.detected, 2);
  assert.equal(b.detected, 3);
  assert.deepEqual([...new Set(a.person_tracks.map((t) => t.clip))], ["c1", "c2"]);
  assert.deepEqual([...new Set(b.person_tracks.map((t) => t.clip))].sort(), ["c4", "c5"]);
  assert.equal(first.personHits.length, 2);
  assert.equal(later.personHits.length, 2);
  // the new visit told first, then the first one with fewer clips
  const order = w.told.filter((v) => !v.open).map((v) => v.id);
  assert.deepEqual(order.slice(-2), [later.id, first.id]);
  assert.equal(w.told.find((v) => v.id === later.id).clips.length, 3);
  assert.equal(w.told.filter((v) => v.id === first.id).pop().clips.length, 2);
});

test("no split: under 25 s, without a door camera, without anyone going in, or with a clip still to come", async () => {
  const short = world({ gap: 20 });
  short.analyse();
  short.visits._close();
  await tick();
  assert.equal(short.visits.recent.length, 1, "20 s after the door clip: still the same visit");

  const noDoor = world({ roles: { A: "outside_in", B: "outside_in" } });
  noDoor.analyse();
  noDoor.visits._close();
  await tick();
  assert.equal(noDoor.visits.recent.length, 1, "no door camera");

  const out = world({ door: OUT });
  out.analyse();
  out.visits._close();
  await tick();
  assert.equal(out.visits.recent.length, 1, "the doorbell saw someone walk away, not go in");

  const pending = world();
  pending.analyse(pending.clips.slice(0, 4));
  pending.queue.jobs.push({ sn: "A", visit: pending.id });
  pending.visits._close();
  await tick();
  assert.equal(pending.visits.recent.length, 1, "a clip still waits on the HomeBase");
  pending.queue.jobs.length = 0;
  pending.queue.current = { sn: "A", visit: pending.id };
  pending.visits.touch(pending.id);
  await tick();
  assert.equal(pending.visits.recent.length, 1, "a clip being fetched");
  pending.analyse(pending.clips.slice(4));
  await tick();
  assert.equal(pending.visits.recent.length, 1, "(still fetching, as far as the queue says)");
  pending.queue.current = null;
  pending.visits.touch(pending.id);
  await tick();
  assert.equal(pending.visits.recent.length, 2, "all in, all analysed: split");
  assert.deepEqual(pending.visits.recent[0].clips.map((c) => c.id), ["c3", "c4", "c5"]);
});

test("faces, Eufy's names, names given by hand and animals go with their clips", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-split-"));
  const store = { file: (id, ext = "mp4") => path.join(dir, `${id}.${ext}`) };
  const faces = new Faces({ store });
  faces.configure({ enabled: true }, { keep: false });
  const animals = new Animals({ store });
  const w = world({ faces, animals });
  w.analyse();
  const box = WALK[1].box;
  faces.byVisit.set(w.id, {
    eufy: [], eufyAt: [], sent: 2, crops: ["c1-person-face", "c4-persons-face-400"], prints: [[1, 0], [0, 1]], openEufy: [],
    matches: [{ builtin: { name: "Anna", confidence: 0.7, maybe: false }, crop: "c1-person-face" },
              { builtin: { name: "Bo", confidence: 0.7, maybe: false }, crop: "c4-persons-face-400" }],
    faces: [{ crop: "c1-person-face", print: [1, 0], matched: "Anna", spots: [{ file: "c1-person", t: 5, box }] },
            { crop: "c4-persons-face-400", print: [0, 1], matched: "Bo", spots: [{ file: "c4-persons", t: 5, box }] }] });
  faces.eufy(w.id, "A", "Anna", T0 + 6e3);
  faces.eufy(w.id, "A", "Bo", T0 + 76e3);
  animals.visits.set(w.id, [{ crop: "c3-animal", print: null, species: "dog", name: "Rex", maybe: false }]);
  const raw = w.visits.raw(w.id);
  raw.ptracks.find((c) => c.clip === "c4").tracks[1].name = "Cy";  // (Cy named by hand on her own track before)
  w.visits.people(w.id, [{ name: "Cy", source: "manual", confidence: 1, maybe: false }, { name: "Dan", source: "manual", confidence: 1, maybe: false },
    ...faces.people(w.id)], { added: true });
  w.visits._close();
  await tick();
  const [later, first] = w.visits.recent;
  assert.equal(w.visits.recent.length, 2);
  assert.deepEqual(faces.facesOf(later.id).length, 0, "(no crop files here: nothing usable, but moved)");
  assert.deepEqual(faces.byVisit.get(later.id).faces.map((f) => f.crop), ["c4-persons-face-400"]);
  assert.deepEqual(faces.byVisit.get(first.id).faces.map((f) => f.crop), ["c1-person-face"]);
  assert.deepEqual(faces.byVisit.get(later.id).eufy, ["Bo"]);
  assert.deepEqual(faces.byVisit.get(first.id).eufy, ["Anna"]);
  const a = w.visits.view(first), b = w.visits.view(later);
  // Dan has no track: he stays on the first visit (one person seen there: the name given by hand is the one kept)
  assert.deepEqual(a.names, ["Dan"]);
  assert.deepEqual(faces.people(first.id).map((p) => p.name), ["Anna"], "Anna's face and Eufy's name stay with the first");
  assert.deepEqual(b.names.sort(), ["Bo", "Cy"]);
  assert.ok(b.person_tracks.some((t) => t.name === "Bo") && b.person_tracks.some((t) => t.name === "Cy"));
  assert.ok(!a.person_tracks.some((t) => t.name === "Bo" || t.name === "Cy"));
  assert.deepEqual(animals.of(later.id).map((x) => x.name), ["Rex"]);
  assert.deepEqual(animals.of(first.id), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the coloured frames and the car's plate go with their clip", async () => {
  const w = world();
  w.analyse();
  w.visits.group(w.id, { file: "c4-persons", marked: "c4-persons-marked", sn: "B", boxes: [WALK[1].box, WALK2[1].box] });
  w.visits.plate(w.id, "B", { plate: "AB12345", conf: 0.9 }, "c3");
  w.visits._close();
  await tick();
  const [later, first] = w.visits.recent;
  assert.ok(later.group && !first.group);
  assert.deepEqual(w.visits.view(later).cars.map((c) => c.plate), ["AB12345"]);
  assert.deepEqual(first.cars, []);
});

test("both visits are kept in visits.json, and a split visit isn't split again", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-split-"));
  const file = path.join(dir, "visits.json");
  const w = world({ file });
  w.analyse();
  w.visits._close();
  await tick();
  await new Promise((r) => setTimeout(r, 1200));
  const again = new Visits({ file, setTimer: () => 0, clearTimer: () => {} });
  assert.equal(again.recent.length, 2);
  assert.deepEqual(again.recent.map((v) => v.clips.map((c) => c.id)), [["c3", "c4", "c5"], ["c1", "c2"]]);
  assert.deepEqual(again.recent.map((v) => v.crowd), [2, 1]);
  assert.equal(again.splitAt(again.recent[1].id, ROLES), null);
  assert.equal(again.splitAt(again.recent[0].id, ROLES), null);
  w.visits.stop(); again.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

// 2026-12-30: one went to the mailbox and back (nobody seen going in at the door), 80 s later another left - one visit before.
// More than a minute with nothing at all between two clips: two visits, even without "went in".
test("over a minute with nothing seen between two clips: split, even without anyone going in", async () => {
  const w = world({ gap: 80, door: OUT });
  w.analyse();
  w.visits._close();
  await tick();
  assert.equal(w.visits.recent.length, 2);
  const [later, first] = w.visits.recent;
  assert.deepEqual(first.clips.map((c) => c.id), ["c1", "c2"]);
  assert.deepEqual(later.clips.map((c) => c.id), ["c3", "c4", "c5"]);
  assert.equal(w.visits.splitAt(first.id, ROLES), null, "(not split again)");

  const noDoor = world({ gap: 80, roles: { A: "outside_in", B: "outside_in" } });
  noDoor.analyse();
  assert.equal(noDoor.visits.splitAt(noDoor.id, {}), null, "(open: never)");
  noDoor.visits._close();
  await tick();
  assert.equal(noDoor.visits.recent.length, 2, "no door camera needed for the quiet gap");
});

test("no quiet split: under a minute, or a camera event in the gap (something seen without a clip)", async () => {
  const short = world({ gap: 55, door: OUT });
  short.analyse();
  short.visits._close();
  await tick();
  assert.equal(short.visits.recent.length, 1, "55 s: still the same visit");

  const busy = world({ gap: 80, door: OUT });
  busy.visits.event({ sn: "A", kind: "motion", state: true, at: T0 + 54e3 });  // (40 s after c2 ended, no clip of its own)
  busy.analyse();
  busy.visits._close();
  await tick();
  assert.equal(busy.visits.recent.length, 1, "an event 40 s into the 80 s gap: never a minute quiet");
});
