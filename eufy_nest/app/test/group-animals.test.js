"use strict";
// The household's dog taken for a person got a red frame and only person names to pick from. Animals in the coloured frames
// too, a person or an animal per frame, and fewer dogs read as persons in the first place.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Visits } = require("../src/visits");
const { Animals } = require("../src/animals");
const { Pipeline } = require("../src/pipeline");
const { Api } = require("../src/api");
const { Detector } = require("../src/detect");
const { frameHits, personOrAnimal, wide } = require("../src/labels");

const INFO = { A: { name: "Fordør", type: 8 } };
const ANNA = [0.1, 0.1, 0.9, 0.3], DOG = [0.6, 0.5, 0.9, 0.8], BO = [0.2, 0.6, 0.9, 0.75];
const unit = (k) => { const p = new Array(8).fill(0); p[k] = 1; return p; };

function visit(persons) {
  const v = new Visits({ info: (sn) => INFO[sn] });
  const x = v.event({ sn: "A", kind: "person", state: true, at: 1 });
  v.detected(x.id, "A", { persons: persons.map((box) => ({ box })), labels: { person: { score: 0.8, area: 0.1, box: persons[0] } } });
  return [v, x.id];
}

function setup(persons, group, { prints = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-grp-"));
  const store = { file: (id, ext = "mp4") => path.join(dir, `${id}.${ext}`) };
  fs.writeFileSync(store.file("c1-persons", "jpg"), "frame");
  const [v, id] = visit(persons);
  v.group(id, { file: "c1-persons", marked: "c1-persons-marked", sn: "A", ...group });
  const animals = new Animals({ store });
  animals.bank.Rex = { kind: "dog", prints: [{ id: "aaaaaaaaaaaa", visit: null, at: 1, print: unit(0) }] };
  const learnt = [], unlearnt = [], printed = [];
  const p = Object.create(Pipeline.prototype);
  Object.assign(p, { visits: v, animals, store, _clue: new Map(), _tracks: new Map(), context: () => ({}),
                     detector: { animalPrint: async (src, box, out) => { printed.push(box); fs.writeFileSync(out, "crop"); return { print: prints.box || unit(0) }; } },
                     hints: { learn: (name, c) => learnt.push({ name, ...c }), unlearn: (visit, name) => unlearnt.push([visit, name]) } });
  return { v, id, p, animals, learnt, unlearnt, printed, stop: () => { v.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test("a group keeps a kind per box; older groups (no kinds) load as all persons", () => {
  const [v, id] = visit([ANNA]);
  assert.equal(v.group(id, { file: "f", marked: "m", sn: "A", boxes: [ANNA, DOG], kinds: ["person", "animal"], hists: [[1], null], aprints: [null, unit(0)], crops: [null, "f-a1"] }), true);
  assert.deepEqual(v.view(v.raw(id)).group, { n: 2, names: [null, null], sn: "A", kinds: ["person", "animal"] });
  assert.equal(v.raw(id).group.crops[1], "f-a1");
  // only animals: no group
  const [w, wid] = visit([ANNA]);
  assert.equal(w.group(wid, { file: "f", marked: "m", sn: "A", boxes: [DOG, DOG], kinds: ["animal", "animal"] }), false);
  // a group saved before 0.26 (straight from visits.json): every box a person, and it names as before
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-old-"));
  const file = path.join(dir, "visits.json");
  fs.writeFileSync(file, JSON.stringify([{ id: "20261201120000-1", start: 1, end: 1, last: 1, cameras: ["A"], kinds: ["person"], clips: [], best: {}, crowd: 2,
    people: null, cars: [], group: { file: "f", marked: "m", sn: "A", boxes: [ANNA, BO], hists: [], looks: [], names: [null, null] } }]));
  const o = new Visits({ info: (sn) => INFO[sn], file });
  assert.deepEqual(o.view(o.raw("20261201120000-1")).group.kinds, ["person", "person"]);
  assert.equal(o.nameInGroup("20261201120000-1", 0, "Anna"), 1);
  assert.equal(o.view(o.raw("20261201120000-1")).crowd, 2);
  for (const x of [v, w, o]) x.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the dog in the red frame (taken for a person) named Rex: out of the people and the count, on the visit's animals, taught", async () => {
  const s = setup([ANNA, DOG], { boxes: [ANNA, DOG], hists: [[1], [2]] });
  s.v.people(s.id, [{ name: null, source: "builtin" }, { name: null, source: "builtin" }]);  // two "unknown persons"
  assert.equal(s.v.view(s.v.raw(s.id)).crowd, 2);
  const next = await s.p.pickInGroup(s.id, 1, "Rex", "animal");
  assert.equal(next, 0);  // the red one is still to be named - as a person
  const view = s.v.view(s.v.raw(s.id));
  assert.equal(view.crowd, 1);
  assert.equal(view.people.length, 1);  // never more unknowns than real persons
  assert.deepEqual(view.group.kinds, ["person", "animal"]);
  assert.ok(view.labels.includes("animal"));
  assert.deepEqual(s.animals.of(s.id), [{ name: "Rex", maybe: false, kind: "dog" }]);
  assert.equal(s.animals.bank.Rex.prints.filter((p) => p.visit === s.id).length, 1);  // taught from that box's crop
  assert.deepEqual(s.printed, [DOG]);
  assert.equal(s.learnt.length, 0);  // no person's height or clothes learnt from the dog
  // and the red one is Anna
  assert.equal(await s.p.pickInGroup(s.id, 0, "Anna", "person"), null);
  assert.deepEqual(s.v.view(s.v.raw(s.id)).names, ["Anna"]);
  assert.equal(s.learnt[0].name, "Anna");
  s.stop();
});

test("undo and changing the pick move it back", async () => {
  const s = setup([ANNA, DOG], { boxes: [ANNA, DOG], hists: [[1], [2]] });
  await s.p.pickInGroup(s.id, 1, "Rex", "animal");
  // it was Bo after all: Rex's lesson from this visit taken back, Bo a person again, the count back at 2
  await s.p.pickInGroup(s.id, 1, "Bo", "person");
  let view = s.v.view(s.v.raw(s.id));
  assert.equal(view.crowd, 2);
  assert.deepEqual(view.names, ["Bo"]);
  assert.deepEqual(s.animals.of(s.id), []);
  assert.equal(s.animals.bank.Rex.prints.filter((p) => p.visit === s.id).length, 0);
  assert.equal(s.learnt.at(-1).name, "Bo");
  // Rex again, then undone: Bo's clues taken back, nothing named
  await s.p.pickInGroup(s.id, 1, "Rex", "animal");
  assert.deepEqual(s.unlearnt.at(-1), [s.id, "Bo"]);
  assert.equal(s.v.view(s.v.raw(s.id)).crowd, 1);
  await s.p.pickInGroup(s.id, 1, "", "person");
  view = s.v.view(s.v.raw(s.id));
  assert.equal(view.crowd, 2);
  assert.deepEqual(view.group.names, [null, null]);
  assert.deepEqual(view.group.kinds, ["person", "person"]);
  assert.deepEqual(s.animals.of(s.id), []);
  s.stop();
});

test("an animal box named as a person (a child the model read as a dog) counts as a person; an animal box named Rex uses its own print", async () => {
  const s = setup([ANNA], { boxes: [ANNA, DOG], kinds: ["person", "animal"], hists: [[1], null], aprints: [null, unit(0)], crops: [null, "c1-persons-a1"], species: [null, "dog"] });
  assert.equal(s.v.view(s.v.raw(s.id)).crowd, 1);
  await s.p.pickInGroup(s.id, 1, "Bo", "person");
  let view = s.v.view(s.v.raw(s.id));
  assert.equal(view.crowd, 2);
  assert.deepEqual(view.names, ["Bo"]);
  assert.equal(s.learnt[0].name, "Bo");
  // no: Rex - from the print made with the group (no new crop read)
  await s.p.pickInGroup(s.id, 1, "Rex", "animal");
  view = s.v.view(s.v.raw(s.id));
  assert.equal(view.crowd, 1);
  assert.deepEqual(view.names, []);
  assert.deepEqual(s.printed, []);
  assert.deepEqual(s.animals.of(s.id), [{ name: "Rex", maybe: false, kind: "dog" }]);
  s.stop();
});

test("the dog already found on the clip is the same animal: named, not added twice", async () => {
  const s = setup([ANNA, DOG], { boxes: [ANNA, DOG] });
  s.animals.visits.set(s.id, [{ crop: "c1-animal", print: unit(0), species: "dog", name: null, maybe: false, score: 0 }]);
  await s.p.pickInGroup(s.id, 1, "Rex", "animal");
  assert.deepEqual(s.animals.of(s.id), [{ name: "Rex", maybe: false, kind: "dog" }]);
  await s.p.pickInGroup(s.id, 1, "", "person");  // undone: the clip's own animal stays, unknown again
  assert.deepEqual(s.animals.of(s.id), [{ name: null, maybe: false, kind: "dog" }]);
  s.stop();
});

test("the only 'person' was the dog: no person, no unknown left", async () => {
  const s = setup([DOG], { boxes: [DOG, DOG.map((x) => x * 0.9)], kinds: ["person", "animal"] });
  s.v.people(s.id, [{ name: null, source: "builtin" }]);
  await s.p.pickInGroup(s.id, 0, "Rex", "animal");
  const view = s.v.view(s.v.raw(s.id));
  assert.equal(view.crowd, 0);
  assert.deepEqual(view.people, []);
  assert.ok(!view.labels.includes("person") && view.labels.includes("animal"));
  s.stop();
});

test("the API: name_person with kind animal, and clear", async () => {
  const s = setup([ANNA, DOG], { boxes: [ANNA, DOG] });
  const api = Object.create(Api.prototype);
  Object.assign(api, { visits: s.v, pipeline: s.p });
  const r = await api._cmd({ cmd: "name_person", visit: s.id, index: 1, name: "Rex", kind: "animal" });
  assert.deepEqual(r, { next: 0, names: [null, "Rex"], kinds: ["person", "animal"] });
  await assert.rejects(api._cmd({ cmd: "name_person", visit: s.id, index: 1, name: "" }));
  const c = await api._cmd({ cmd: "name_person", visit: s.id, index: 1, name: "", clear: true });
  assert.deepEqual(c.kinds, ["person", "person"]);
  s.stop();
});

test("pipeline._group: animals in the same frame get frames too (persons first, max 4), each animal its print", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-grp2-"));
  const store = { file: (id, ext = "mp4") => path.join(dir, `${id}.${ext}`) };
  const [v, id] = visit([ANNA]);
  const marked = [];
  const p = Object.create(Pipeline.prototype);
  Object.assign(p, { visits: v, store, detector: {
    markFrame: async (_src, boxes) => { marked.push(boxes); return true; },
    personHist: async () => [7],
    animalPrint: async (_s, _b, out) => { fs.writeFileSync(out, "x"); return { print: unit(3) }; } } });
  await p._group(v.raw(id), "A", "c1-persons", [{ box: ANNA }], undefined, [{ box: DOG, species: "dog" }]);
  const g = v.raw(id).group;
  assert.deepEqual(g.kinds, ["person", "animal"]);
  assert.deepEqual(g.hists, [[7], null]);
  assert.deepEqual(g.aprints, [null, unit(3)]);
  assert.deepEqual(g.crops, [null, "c1-persons-a1"]);
  assert.deepEqual(g.species, [null, "dog"]);
  // one person alone: no group; four persons and a dog: the dog left out
  const [w, wid] = visit([ANNA, BO, ANNA, BO]);
  Object.assign(p, { visits: w });
  await p._group(w.raw(wid), "A", "c2-persons", [ANNA, BO, ANNA, BO].map((box) => ({ box })), undefined, [{ box: DOG }]);
  assert.deepEqual(w.raw(wid).group.kinds, ["person", "person", "person", "person"]);
  const [x, xid] = visit([ANNA]);
  Object.assign(p, { visits: x });
  await p._group(x.raw(xid), "A", "c3-persons", [{ box: ANNA }], undefined, []);
  assert.equal(x.raw(xid).group, undefined);
  for (const y of [v, w, x]) y.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

// --- detection: fewer dogs as persons ---

const hit = (label, score, box) => ({ label, score, box, area: (box[2] - box[0]) * (box[3] - box[1]) });

test("a person and an animal on the same spot: only the surer one stays", () => {
  const spot = [0.5, 0.4, 0.9, 0.7];
  assert.deepEqual(personOrAnimal([hit("person", 0.55, spot), hit("animal", 0.8, [0.52, 0.41, 0.9, 0.7])]).map((h) => h.label), ["animal"]);
  assert.deepEqual(personOrAnimal([hit("person", 0.9, spot), hit("animal", 0.7, [0.52, 0.41, 0.9, 0.7])]).map((h) => h.label), ["person"]);
  // the animal mostly inside the person's box and about its size: the same thing
  assert.deepEqual(personOrAnimal([hit("person", 0.6, [0.4, 0.4, 0.9, 0.7]), hit("animal", 0.75, [0.55, 0.42, 0.9, 0.68])]).map((h) => h.label), ["animal"]);
});

test("real people stay: a child next to a dog, a small dog in front of someone's legs, a dog carried", () => {
  // a child beside the dog: the boxes barely overlap
  const child = hit("person", 0.6, [0.4, 0.3, 0.9, 0.45]), dog = hit("animal", 0.8, [0.6, 0.42, 0.9, 0.65]);
  assert.deepEqual(personOrAnimal([child, dog]).map((h) => h.label), ["person", "animal"]);
  // a small dog inside a grown-up's box (in front of the legs, or carried): both stay
  const adult = hit("person", 0.7, [0.1, 0.3, 0.95, 0.5]), small = hit("animal", 0.9, [0.4, 0.33, 0.6, 0.45]);
  assert.deepEqual(personOrAnimal([adult, small]).map((h) => h.label), ["person", "animal"]);
});

test("a 'person' wider than tall needs a clearly higher score; a crouching person or one cut off by the picture doesn't", () => {
  const f = (list) => ({ num: list.length, classes: list.map(() => 0), scores: list.map((x) => x[0]), boxes: list.flatMap((x) => x[1]) });
  const dogShape = [0.6, 0.3, 0.9, 0.55];  // 0.25 x 16/9 = 0.44 wide, 0.3 tall: 1.5
  assert.ok(wide(dogShape));
  const n = (list) => { const r = f(list); return frameHits(r.classes, r.scores, r.boxes, r.num).length; };
  assert.equal(n([[0.6, dogShape]]), 0);
  assert.equal(n([[0.7, dogShape]]), 1);  // a clear person lying or bending over still counts
  const crouch = [0.5, 0.3, 0.9, 0.5];  // 0.36 wide, 0.4 tall: 0.9
  assert.ok(!wide(crouch));
  const r = f([[0.55, crouch]]);
  assert.equal(frameHits(r.classes, r.scores, r.boxes, r.num).length, 1);
  const close = [0.3, 0.1, 1, 0.9];  // head and shoulders right at the doorbell: cut off at the bottom
  const c = f([[0.55, close]]);
  assert.equal(frameHits(c.classes, c.scores, c.boxes, c.num).length, 1);
});

test("the detection: the dog read as person and dog on one spot is a dog; the frame's animals come with its persons", async () => {
  const frame = { num: 3, ms: 1, classes: [0, 0, 16], scores: [0.8, 0.55, 0.85],
                  boxes: [0.1, 0.1, 0.9, 0.3, 0.5, 0.5, 0.9, 0.75, 0.52, 0.5, 0.9, 0.76] };
  const d = new Detector({ busy: () => false, frames: async () => [Buffer.alloc(3), Buffer.alloc(3)], infer: async () => frame });
  const r = await d.detect("c.mp4");
  assert.equal(r.persons.length, 1);
  assert.equal(r.crowdAnimals.length, 1);
  assert.equal(r.crowdAnimals[0].species, "dog");
  assert.ok(r.labels.animal && r.labels.person);
});
