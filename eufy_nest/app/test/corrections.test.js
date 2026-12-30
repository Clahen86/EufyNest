"use strict";
// 0.27: the corrections log - what the automatic answer was each time a name was given by hand. Made-up names
// (Anna, Bo, Cy, Rex) only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Corrections, priorGuess, addedGuess, asGuess, kindOf, noteFix } = require("../src/corrections");
const { combine } = require("../src/faces");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-fix-"));
const DAY = 24 * 3600e3;

test("the guess before: the name taken away, the one person's name, or none - several names can't be told", () => {
  const people = [{ name: "Bo", source: "builtin", confidence: 0.62, score: 0.452, maybe: false }];
  assert.deepEqual(priorGuess(people, { name: "Bo" }), { was: "Bo", src: "builtin", score: 0.452, maybe: false });
  assert.deepEqual(priorGuess(people, { crowd: 1 }), { was: "Bo", src: "builtin", score: 0.452, maybe: false });
  assert.equal(priorGuess([...people, { name: "Cy", source: "eufy" }], { crowd: 2 }), null, "two names: which one?");
  assert.deepEqual(priorGuess([{ name: null, source: "compreface" }]), { was: null, src: "compreface", score: null, maybe: false });
  assert.deepEqual(priorGuess([]), { was: null, src: "none", score: null, maybe: false });
  // the body's clues, and secondary prints, named in the source
  const h = asGuess({ name: "Bo", source: "hints", maybe: true, confidence: 0, score: 2.4, why: ["height", "clothes"] });
  assert.deepEqual(h, { was: "Bo", src: "hints", score: 2.4, maybe: true, clues: ["height", "clothes"] });
  assert.equal(asGuess({ name: "Bo", source: "builtin", second: true, maybe: true, match_why: "second" }).src, "builtin_second");
  // the face's own name, not in the visit's list: where the face got it
  assert.deepEqual(priorGuess([], { name: "Cy", faceSrc: "eufy" }), { was: "Cy", src: "eufy", score: null, maybe: false });
  // a name added beside: confirmed when an automatic answer had it; given by hand already: nothing new
  assert.equal(addedGuess([{ name: "Bo", source: "hints", maybe: true }], "Bo").was, "Bo");
  assert.equal(addedGuess([{ name: "Bo", source: "manual" }], "Bo"), null);
  assert.deepEqual(addedGuess([{ name: "Bo", source: "eufy" }, { name: null, source: "eufy" }], "Anna"), { was: null, src: "eufy", score: null, maybe: false });
  assert.deepEqual([kindOf("Bo", "Anna"), kindOf("Bo", null), kindOf(null, "Anna"), kindOf("Bo", "Bo"), kindOf(null, null)],
                   ["wrong", "wrong", "no_name", "confirmed", null]);
});

test("the log: kept as lines in DATA_DIR, read again, the newest 2000 within 60 days", () => {
  const dir = tmp();
  let now = 1e12;
  const c = new Corrections(dir, { now: () => now });
  c.record({ visit: "v1", how: "correct", prior: { was: "Bo", src: "builtin", score: 0.45, maybe: false }, to: "Anna" });
  c.record({ visit: "v2", how: "add_name", prior: { was: null, src: "none", score: null, maybe: false }, to: "Cy" });
  c.record({ visit: "v3", how: "correct", prior: { was: "Bo", src: "hints", score: 2, maybe: true, clues: ["height"] }, to: null });
  c.record({ visit: "v4", how: "teach", prior: { was: "Rex", src: "eufy", maybe: false }, to: "Rex" });
  assert.equal(c.record({ visit: "v5", how: "teach", prior: null, to: "Anna" }), null, "can't be told: not kept");
  assert.equal(fs.readFileSync(path.join(dir, "corrections.jsonl"), "utf8").trim().split("\n").length, 4);
  const s = new Corrections(dir, { now: () => now }).summary({ last: 2 });
  assert.equal(s.total, 4);
  assert.deepEqual(s.kinds, { wrong: 2, no_name: 1, confirmed: 1 });
  assert.deepEqual(s.by_source.builtin, { wrong: 1, no_name: 0, confirmed: 0 });
  assert.deepEqual(s.by_source.none, { wrong: 0, no_name: 1, confirmed: 0 });
  assert.deepEqual(s.by_source.hints, { wrong: 1, no_name: 0, confirmed: 0 });
  assert.deepEqual(s.by_clue.height, { wrong: 1, no_name: 0, confirmed: 0 });
  assert.deepEqual(s.last.map((x) => x.visit), ["v4", "v3"], "newest first");
  assert.equal(s.last[1].to, null, "taken away: nobody");
  // 60 days later the old ones are gone, also from the file
  now += 61 * DAY;
  const later = new Corrections(dir, { now: () => now });
  assert.equal(later.summary().total, 0);
  assert.equal(fs.readFileSync(path.join(dir, "corrections.jsonl"), "utf8").trim(), "");
  // the cap
  const small = new Corrections(tmp(), { max: 10, now: () => now });
  for (let i = 0; i < 25; i++) small.record({ visit: `v${i}`, how: "teach", prior: { was: null, src: "none" }, to: "Anna" });
  assert.ok(small.list.length <= 11);
  assert.equal(new Corrections(small.file ? path.dirname(small.file) : null, { max: 10, now: () => now }).list.length, 10);
  assert.equal(small.summary().last[0].visit, "v24");
});

test("the visit keeps its own last corrections (visits.json)", async () => {
  const { Visits } = require("../src/visits");
  const dir = tmp();
  const file = path.join(dir, "visits.json");
  const visits = new Visits({ info: () => ({}), file });
  visits.event({ sn: "CAM1", kind: "person", state: true, at: Date.now() });
  const raw = visits.recent[0];
  const c = new Corrections(dir);
  const e = noteFix({ corrections: c, visits, raw, how: "correct", prior: { was: "Bo", src: "eufy", maybe: false }, to: "Anna" });
  assert.equal(e.sn, "CAM1");
  assert.deepEqual(raw.fixes.map((f) => [f.was, f.src, f.to, f.kind]), [["Bo", "eufy", "Anna", "wrong"]]);
  assert.equal(raw.fixes[0].visit, undefined, "(the visit's own id isn't repeated)");
  await new Promise((r) => setTimeout(r, 1200));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8"))[0].fixes.map((f) => f.was), ["Bo"]);
  assert.equal(noteFix({ corrections: null, visits, raw, how: "x", prior: {}, to: "Anna" }), null, "no log: nothing, no error");
  visits.stop();
});

test("the automatic names carry what the log needs: the builtin's cosine, why it was maybe, secondary prints", () => {
  const [p] = combine([], [{ builtin: { name: "Bo", cosine: 0.43, confidence: 0.52, maybe: true, why: "low_score", second: true } }]);
  assert.deepEqual([p.source, p.score, p.match_why, p.second], ["builtin", 0.43, "low_score", true]);
});

test("'Det er …' (teach_face): the face's own name before, and where it came from", async () => {
  const { Api } = require("../src/api");
  const dir = tmp();
  const corrections = new Corrections(dir);
  const fixes = [];
  const raw = { id: "v-0001", kinds: ["person"], clips: [], personHits: [], cameras: ["CAM1"],
                people: [{ name: "Bo", source: "eufy+builtin", confidence: 0.9, maybe: false }] };
  const api = Object.create(Api.prototype);
  let guessed = { name: "Bo", src: "builtin" };
  Object.assign(api, {
    faces: { corrections, faceGuess: () => guessed, teach: async (v, name, _h, _c, _i, o) => { api.opts = o; guessed = { name, src: "manual" }; return { subject: name, builtin: true }; },
             namedPeople: (v, before) => before, teachable: () => true },
    visits: { raw: () => raw, people: () => {}, teachable: () => {}, noteFix: (id, e) => fixes.push([id, e]) }, store: null,
  });
  await api._cmd({ cmd: "teach_face", visit: "v-0001", name: "Anna" });
  assert.deepEqual(api.opts, { crowd: 0 }, "the visit's crowd goes to teach (secondary prints)");
  const e = corrections.summary().last[0];
  assert.deepEqual([e.how, e.kind, e.was, e.src, e.to, e.sn], ["teach", "wrong", "Bo", "eufy+builtin", "Anna", "CAM1"]);
  assert.equal(fixes.length, 1);
  // no face to learn from: the name still goes on the visit - and in the log (nobody had a name)
  raw.people = [{ name: null, source: "eufy" }];
  api.faces.teach = async () => { throw Object.assign(new Error("no face found in the clip"), { code: "no_face" }); };
  api.faces.faceGuess = () => null;
  await api._cmd({ cmd: "teach_face", visit: "v-0001", name: "Cy" });
  const n = corrections.summary().last[0];
  assert.deepEqual([n.kind, n.was, n.src, n.to], ["no_name", null, "eufy", "Cy"]);
});

test("one of several people named (name_person): the box's own name before, or the visit's automatic answer", async () => {
  const { Api } = require("../src/api");
  const corrections = new Corrections(tmp());
  const raw = { id: "v-0002", cameras: ["CAM1"], people: [{ name: "Bo", source: "hints", maybe: true, why: ["clothes"] }, { name: null }],
                group: { boxes: [[0, 0, 1, 1], [0, 0, 1, 1]], names: [null, null] } };
  const api = Object.create(Api.prototype);
  Object.assign(api, {
    faces: { corrections },
    visits: { raw: () => raw, nameInGroup: (id, i, name) => { raw.group.names[i] = name || null; return null; }, view: () => ({ group: {} }), noteFix: () => {} },
  });
  await api._cmd({ cmd: "name_person", visit: "v-0002", index: 0, name: "Bo" });
  await api._cmd({ cmd: "name_person", visit: "v-0002", index: 0, name: "Anna" });
  await api._cmd({ cmd: "name_person", visit: "v-0002", index: 1, name: "Rex", kind: "animal" });
  const s = corrections.summary();
  assert.deepEqual(s.last.map((x) => [x.kind, x.was, x.src, x.to]), [["wrong", "Bo", "manual", "Anna"], ["confirmed", "Bo", "hints", "Bo"]],
                   "newest first; an animal picked is no person's correction");
  assert.deepEqual(s.by_clue.clothes, { wrong: 0, no_name: 0, confirmed: 1 });
});

test("the page: 'Ikke Bo?' and a name added are logged; GET /api/corrections sums them up (read-only)", async () => {
  const { make } = require("./fake-ui");
  const dir = tmp();
  const f = make({ dir });
  f.rt.faces.corrections = new Corrections(dir);
  const noted = [];
  f.rt.visits.noteFix = (id, e) => noted.push(id);
  f.visits.find((v) => v.id === "v-0005").people = [{ name: "Bo", source: "hints", maybe: true, confidence: 0, score: 1.8, why: ["height", "clothes"] }];
  const port = await f.ui.listen(0, "127.0.0.1");
  const act = (action, args) => fetch(`http://127.0.0.1:${port}/api/action`, { method: "POST", body: JSON.stringify({ action, args }) });
  assert.equal((await act("correct", { visit: "v-0005", from: "Bo", to: "Anna" })).status, 200);
  assert.equal((await act("add_name", { visit: "v-0001", name: "Cy" })).status, 200);
  const r = await fetch(`http://127.0.0.1:${port}/api/corrections?last=5`);
  assert.equal(r.status, 200);
  const s = await r.json();
  assert.equal(s.total, 2);
  assert.deepEqual(s.by_source.hints, { wrong: 1, no_name: 0, confirmed: 0 });
  assert.deepEqual(s.by_clue.height, { wrong: 1, no_name: 0, confirmed: 0 });
  assert.equal(s.kinds.no_name, 1);
  assert.deepEqual(s.last.map((x) => [x.how, x.was, x.to]), [["add_name", null, "Cy"], ["correct", "Bo", "Anna"]]);
  assert.equal(s.last[1].score, 1.8);
  assert.deepEqual(noted, ["v-0005", "v-0001"], "each visit keeps its own too");
  assert.notEqual((await fetch(`http://127.0.0.1:${port}/api/corrections`, { method: "POST" })).status, 200, "read-only");
  await f.ui.close();
});
