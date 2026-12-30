"use strict";
/**
 * 0.26.3: a "dog" at 0.6 beside a person was a person (kept only when it is the household's own animal), and an unnamed
 * walk back after a named person went out (the bin taken out) - its body print against theirs, so they aren't set away.
 */
const test = require("node:test");
const assert = require("node:assert");
const { Detector } = require("../src/detect");
const { Animals } = require("../src/animals");
const { Visits } = require("../src/visits");
const { personTracks } = require("../src/tracks");
const { trackVerdict, TRACK } = require("../src/across");

function out(list, ms = 100) {
  return { num: list.length, ms, classes: list.map((x) => x[0]), scores: list.map((x) => x[1]), boxes: list.flatMap((x) => x[2] || [0.1, 0.1, 0.5, 0.3]) };
}
const unit = (v) => { const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };
const PERSON = [0, 0.8, [0.1, 0.5, 0.9, 0.7]], DOG = (s) => [16, s, [0.6, 0.1, 0.9, 0.3]];

// a clip of 3 frames: a person in each, a "dog" at `score` in each (pet as Eufy said)
function clip(score, { person = true, household = null, print = [1, 0, 0] } = {}) {
  const d = new Detector({ busy: () => false, frames: async () => [0, 1, 2].map(() => Buffer.alloc(3)),
                           infer: async () => out([...(person ? [PERSON] : []), DOG(score)]) });
  d.household = household;
  d.printed = 0;
  d.animalPrint = async (_f, _box, _out, o) => { d.printed += 1; assert.ok(o && o.force, "asked on purpose: not skipped when busy"); return print ? { print: unit(print) } : null; };
  return d;
}
const rex = (print = [1, 0, 0]) => { const a = new Animals({}); a.bank.Rex = { kind: "dog", prints: [{ id: "x", print: unit(print) }] }; return a; };

test("a low 'dog' beside a person, Eufy said no pet: kept only when it is the household's animal", async () => {
  // nothing taught: the low dog goes, the person stays
  let r = await clip(0.6).detect("c.mp4");
  assert.equal(r.labels.animal, undefined);
  assert.ok(r.labels.person, "the person is kept");
  assert.equal(r.lowAnimal.why, "none_learnt");
  // the household's dog (its print alike): kept, as before
  const own = clip(0.6, { household: rex() });
  r = await own.detect("c.mp4");
  assert.ok(r.labels.animal && r.labels.person);
  assert.equal(r.lowAnimal.keep, true);
  assert.equal(r.lowAnimal.name, "Rex");
  assert.equal(own.printed, 1, "the first match is enough");
  // unlike it (a person read as a dog: DINOv2 ~0.1): gone - the person stays
  const other = clip(0.6, { household: rex([1, 0, 0]), print: [0.1, 1, 0] });
  r = await other.detect("c.mp4");
  assert.equal(r.labels.animal, undefined);
  assert.ok(r.labels.person);
  assert.equal(r.lowAnimal.why, "not_own");
  assert.equal(other.printed, 3, "its largest boxes, at most 3");
  // no print could be made: not kept
  r = await clip(0.6, { household: rex(), print: null }).detect("c.mp4");
  assert.equal(r.labels.animal, undefined);
  assert.equal(r.lowAnimal.why, "no_print");
});

test("a match as animals.js names it (0.6 'maybe' or more): 0.33 alike - a person beside a taught picture - is not enough", async () => {
  const like = (c) => [c, Math.sqrt(1 - c * c), 0];
  assert.ok((await clip(0.57, { household: rex([1, 0, 0]), print: like(0.65) }).detect("c.mp4")).labels.animal, "0.65: maybe Rex - kept");
  const r = await clip(0.6, { household: rex([1, 0, 0]), print: like(0.33) }).detect("c.mp4");
  assert.equal(r.labels.animal, undefined);
  assert.ok(r.labels.person);
});

test("as before: a sure dog, Eufy's pet, and a low dog with nobody beside it", async () => {
  let d = clip(0.7);
  let r = await d.detect("c.mp4");
  assert.ok(r.labels.animal, "a sure dog");
  assert.equal(d.printed, 0, "never printed");
  d = clip(0.5);
  r = await d.detect("c.mp4", { pet: true });
  assert.ok(r.labels.animal, "Eufy said pet");
  assert.equal(d.printed, 0);
  d = clip(0.55, { person: false });
  r = await d.detect("c.mp4");
  assert.ok(r.labels.animal, "no person in the clip: two frames are enough, as before");
  assert.equal(d.printed, 0);
});

test("the household's animals: known() counts the taught ones", () => {
  assert.equal(rex([1, 0, 0]).known(), 1);
  assert.equal(new Animals({}).known(), 0);
  const a = new Animals({});
  a.bank.Rex = { kind: "dog", prints: [] };
  assert.equal(a.known(), 0, "a name without a picture is nothing to match");
});

const look = (v, o = {}) => ({ p: unit(v), area: 0.05, sn: "FRONT", cut: false, ...o });
const sim = (c) => [c, Math.sqrt(1 - c * c), 0];

test("trackVerdict: same clothes, clearly someone else, or unsure", () => {
  const anna = [look([1, 0, 0])];
  assert.equal(trackVerdict(look(sim(0.75)), anna).verdict, "same");
  assert.equal(trackVerdict(look(sim(0.75)), anna).sim, 0.75);
  assert.equal(trackVerdict(look(sim(0.3)), anna).verdict, "different", "the same camera, unlike");
  assert.equal(trackVerdict(look(sim(0.5)), anna).verdict, "unsure", "in between");
  // only on another camera (close-up against the whole body): different only far lower
  const bell = [look([1, 0, 0], { sn: "BELL" })];
  assert.equal(trackVerdict(look(sim(0.3)), bell).verdict, "unsure");
  assert.equal(trackVerdict(look(sim(0.2)), bell).verdict, "different");
  // a box cut off by the border never says different (only same)
  assert.equal(trackVerdict(look(sim(0.3)), [look([1, 0, 0], { cut: true })]).verdict, "unsure");
  assert.equal(trackVerdict(look(sim(0.3), { cut: true }), anna).verdict, "unsure");
  assert.equal(trackVerdict(look(sim(0.7)), [look([1, 0, 0], { cut: true })]).verdict, "same");
  // too small, or no print
  assert.equal(trackVerdict(look(sim(0.9), { area: TRACK.minArea / 2 }), anna).verdict, "unsure");
  assert.equal(trackVerdict(null, anna).verdict, "unsure");
  assert.equal(trackVerdict(look(sim(0.9)), []).sim, null);
  // the closest of their tracks counts: a poor one doesn't make it someone else
  assert.equal(trackVerdict(look(sim(0.3)), [look([1, 0, 0]), look(sim(0.3))]).verdict, "same");
});

test("the visit: an unnamed walk back gets like + reid against the named person's tracks (the name itself stays unset)", () => {
  const v = new Visits({ setTimer: () => 0, clearTimer: () => {}, info: (sn) => ({ name: sn }) });
  const id = v.event({ sn: "FRONT", kind: "person", state: true, at: 1e12 }).id;
  const b = (y0, x0, y1, x1) => [y0, x0, y1, x1];
  // clip 1: Anna walks away; clip 2, 20 s later: someone walks back (growing, feet going down)
  const out1 = personTracks([[b(0.3, 0.4, 0.8, 0.5)], [b(0.3, 0.4, 0.7, 0.48)], [b(0.3, 0.4, 0.6, 0.46)]], [0, 1, 2]);
  const out2 = personTracks([[b(0.3, 0.4, 0.5, 0.45)], [b(0.3, 0.4, 0.7, 0.5)], [b(0.3, 0.4, 0.9, 0.55)]], [0, 1, 2]);
  v.detected(id, "FRONT", { labels: {}, people: out1 }, { id: "c1", start: 1e12 });
  v.detected(id, "FRONT", { labels: {}, people: out2 }, { id: "c2", start: 1e12 + 20e3 });
  v.raw(id).ptracks[0].tracks[0].name = "Anna";
  assert.equal(v.trackLooks(id, "c1", "FRONT", out1, [unit([1, 0, 0])]), true);
  assert.equal(v.trackLooks(id, "nope", "FRONT", out1, [unit([1, 0, 0])]), false, "no such clip");
  // no print for the walk back yet: unsure, no like
  let back = v.view(v.raw(id)).person_tracks.find((t) => t.clip === "c2");
  assert.equal(back.name, null);
  assert.deepEqual(back.reid, [{ name: "Anna", verdict: "unsure", sim: null }]);
  assert.equal(back.like, undefined);
  v.trackLooks(id, "c2", "FRONT", out2, [unit(sim(0.75))]);
  back = v.view(v.raw(id)).person_tracks.find((t) => t.clip === "c2");
  assert.equal(back.like, "Anna");
  assert.equal(back.name, null, "no face: the name is not given");
  assert.equal(back.reid[0].verdict, "same");
  v.trackLooks(id, "c2", "FRONT", out2, [unit(sim(0.2))]);
  back = v.view(v.raw(id)).person_tracks.find((t) => t.clip === "c2");
  assert.equal(back.like, undefined);
  assert.equal(back.reid[0].verdict, "different");
  // the prints are never saved with the visit
  assert.ok(!JSON.stringify(v.raw(id)).includes("\"p\":"), "no print in the saved visit");
  assert.ok(!("_src" in back));
  v.stop();
});

test("the pipeline prints a clip's one track too and keeps it beside the visit's tracks", async () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const { Pipeline } = require("../src/pipeline");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-walk-"));
  const visits = new Visits({ setTimer: () => 0, clearTimer: () => {}, info: (sn) => ({ name: sn }) });
  const id = visits.event({ sn: "FRONT", kind: "person", state: true, at: 1e12 }).id;
  const b = (y0, x0, y1, x1) => [y0, x0, y1, x1];
  const people = personTracks([[b(0.3, 0.4, 0.5, 0.45)], [b(0.3, 0.4, 0.7, 0.5)], [b(0.3, 0.4, 0.9, 0.55)]], [0, 1, 2]);
  const asked = [];
  const detector = {
    detect: async () => ({ labels: { person: { score: 0.8, frame: 1, area: 0.1, box: people[0].box } }, persons: [{ box: people[0].box, frame: 1, area: 0.1 }], people }),
    saveFrame: async (_f, _s, o) => { fs.writeFileSync(o, "j"); return true; },
    reidPrints: async () => null,
    reidAt: async (_file, tracks) => { asked.push(tracks.length); return tracks.map(() => unit([1, 0, 0])); },
  };
  const faces = { clip: async () => null, facesOf: () => [], people: () => [], teachable: () => true };
  const store = { file: (x, ext = "mp4") => path.join(dir, `${x}.${ext}`) };
  const bridge = new (require("node:events").EventEmitter)();
  bridge.device = () => null; bridge.snapshotFile = () => null;
  const p = new Pipeline({ bridge, visits, store, detector, faces });
  p.reidOn = () => true;
  p._place = () => {}; p._clues = async () => {};
  await p._detectOne({ id: "c1", sn: "FRONT", visit: id, start: 1e12 }, path.join(dir, "c1.mp4"));
  assert.deepEqual(asked, [1], "one track alone is printed too");
  visits.raw(id).ptracks[0].tracks[0].name = "Anna";
  // a second clip's unnamed track is now compared with it
  await p._detectOne({ id: "c2", sn: "FRONT", visit: id, start: 1e12 + 20e3 }, path.join(dir, "c2.mp4"));
  const back = visits.view(visits.raw(id)).person_tracks.find((t) => t.clip === "c2");
  assert.equal(back.like, "Anna");
  visits.stop();
});
