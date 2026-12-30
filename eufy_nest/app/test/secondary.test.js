"use strict";
// 0.27: secondary face prints - a hand-named face under the gate (side, hat, night) learnt apart, never sure alone.
// Made-up prints and names (Anna, Bo, Cy) only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { FaceBank, SECOND_PER_PERSON } = require("../src/facebank");
const fp = require("../src/faceprint");
const { Faces } = require("../src/faces");
const { ClipStore } = require("../src/clips");

const { matchPrint, voteMatch, normalize, secondLearnable, SECOND_SCORE, SECOND_NORM, LEARN_SCORE, LEARN_NORM } = fp;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-second-"));
const e = (k) => Array.from({ length: 128 }, (_v, i) => (i === k ? 1 : 0));
const at = (c, k) => normalize(e(0).map((x, i) => c * x + Math.sqrt(1 - c * c) * e(k)[i]));
const Q = e(0);

test("the secondary gate: YuNet 0.70 and raw norm 5.5 - the normal gate stays 0.85 / 7", () => {
  assert.equal(SECOND_SCORE, 0.7);
  assert.equal(SECOND_NORM, 5.5);
  assert.equal(LEARN_SCORE, 0.85);
  assert.equal(LEARN_NORM, 7);
  assert.equal(secondLearnable({ score: 0.7, norm: 5.5 }), true);
  assert.equal(secondLearnable({ score: 0.69, norm: 9 }), false);
  assert.equal(secondLearnable({ score: 0.9, norm: 5.4 }), false);
  assert.equal(secondLearnable({ score: 0.9 }), false, "an unknown norm: never");
});

test("secondary prints alone give at most 'maybe' - however close", () => {
  const m = matchPrint(Q, {}, 0.4, 0.07, { score: 0.95, second: { Anna: [at(0.95, 1), at(0.9, 2)] } });
  assert.equal(m.name, "Anna");
  assert.equal(m.maybe, true);
  assert.equal(m.why, "second");
  assert.equal(m.second, true);
  assert.ok(m.confidence < 0.5);
  // under the threshold: nothing from them
  assert.equal(matchPrint(Q, {}, 0.4, 0.07, { score: 0.95, second: { Anna: [at(0.38, 1)] } }), null);
  // another person's normal prints further off than Anna's secondary ones: still only a maybe, for Anna
  const two = matchPrint(Q, { Bo: [at(0.36, 3), at(0.35, 4)] }, 0.4, 0.07, { score: 0.95, second: { Anna: [at(0.6, 1)] } });
  assert.deepEqual([two.name, two.maybe, two.why], ["Anna", true, "second"]);
});

test("with a normal print's answer for the same person they make it sure: just under, a turned face, one print", () => {
  const second = { Anna: [at(0.5, 5), at(0.48, 6)] };
  // just under the threshold on the normal prints (the maybe band)
  const under = matchPrint(Q, { Anna: [at(0.38, 1), at(0.37, 2)] }, 0.4, 0.07, { score: 0.9, second });
  assert.deepEqual([under.name, under.maybe, under.why, under.second], ["Anna", false, undefined, true]);
  assert.ok(under.confidence >= 0.5);
  // a face under 0.85 (but at least 0.70) the normal prints know
  const low = matchPrint(Q, { Anna: [at(0.6, 1), at(0.55, 2)] }, 0.4, 0.07, { score: 0.75, second });
  assert.deepEqual([low.maybe, low.second], [false, true]);
  // a person with one normal print
  const one = matchPrint(Q, { Anna: [at(0.6, 1)] }, 0.4, 0.07, { score: 0.9, second });
  assert.equal(one.maybe, false);
  // a face under the secondary gate itself (0.65): stays maybe
  const poor = matchPrint(Q, { Anna: [at(0.6, 1), at(0.55, 2)] }, 0.4, 0.07, { score: 0.65, second });
  assert.deepEqual([poor.maybe, poor.why], [true, "low_score"]);
  // the normal prints say Bo (maybe), the secondary ones Anna: never sure - the closer one as maybe
  const other = matchPrint(Q, { Bo: [at(0.38, 1), at(0.37, 2)] }, 0.4, 0.07, { score: 0.9, second });
  assert.deepEqual([other.name, other.maybe], ["Anna", true]);
  // already sure on the normal prints: unchanged (no second flag)
  const sure = matchPrint(Q, { Anna: [at(0.6, 1), at(0.55, 2)] }, 0.4, 0.07, { score: 0.9, second });
  assert.deepEqual([sure.maybe, sure.second], [false, undefined]);
  // without opts.second: exactly as before
  assert.equal(matchPrint(Q, { Anna: [at(0.38, 1), at(0.37, 2)] }, 0.4, 0.07, { score: 0.9 }).maybe, true);
});

test("'Ikke Anna?' rules out her secondary prints too; frames voted on carry them", () => {
  const second = { Anna: [at(0.6, 5)] };
  assert.equal(matchPrint(Q, {}, 0.4, 0.07, { score: 0.9, second, neg: { Anna: [at(0.7, 9)] } }), null);
  const v = voteMatch([{ print: Q, score: 0.9 }, { print: Q, score: 0.9 }], { Anna: [at(0.38, 1), at(0.37, 2)] }, 0.07, { second });
  assert.deepEqual([v.name, v.maybe, v.second], ["Anna", false, true]);
  const alone = voteMatch([{ print: Q, score: 0.9 }, { print: Q, score: 0.9 }], {}, 0.07, { second });
  assert.deepEqual([alone.name, alone.maybe], ["Anna", true]);
});

test("the bank keeps them apart: gate, near-copies once, at most 10 per person, saved and read again", () => {
  const dir = tmp();
  const b = new FaceBank(dir);
  b.add("Anna", at(0.9, 1), { score: 0.9, norm: 9 });
  assert.equal(b.addSecond("Anna", at(0.5, 2), { score: 0.65, norm: 9 }), null, "under the secondary gate");
  const id = b.addSecond("Anna", at(0.5, 2), { visit: "v1", score: 0.75, norm: 6 });
  assert.match(id, /^s/);
  assert.equal(b.addSecond("Anna", at(0.5, 2), { score: 0.75, norm: 6 }), null, "a near-copy of a secondary print");
  assert.equal(b.addSecond("Anna", at(0.9, 1), { score: 0.75, norm: 6 }), null, "a near-copy of a normal print");
  assert.deepEqual(Object.keys(b.people), ["Anna"]);
  assert.equal(b.people.Anna.length, 1, "never among the normal prints");
  fs.mkdirSync(path.join(dir, "faces"), { recursive: true });
  fs.writeFileSync(b.thumb(id), "t");
  for (let k = 0; k < SECOND_PER_PERSON + 2; k++) b.addSecond("Anna", at(0.5, 10 + k), { score: 0.8, norm: 7 });
  assert.equal(b.second.Anna.length, SECOND_PER_PERSON);
  assert.ok(!b.second.Anna.some((x) => x.id === id), "the oldest went");
  assert.equal(fs.existsSync(b.thumb(id)), false, "and its picture");
  const again = new FaceBank(dir);
  assert.equal(again.second.Anna.length, SECOND_PER_PERSON);
  assert.equal(again.secondPrints().Anna.length, SECOND_PER_PERSON);
  assert.ok(again.second.Anna.every((x) => x.second === true && x.score === 0.8 && x.norm === 7));
});

test("poor list, gallery, deleting, undoing a visit, renaming and forgetting all reach the secondary prints", async () => {
  const dir = tmp();
  const b = new FaceBank(dir);
  b.add("Anna", at(0.9, 1), { score: 0.9, norm: 9 });
  const s1 = b.addSecond("Anna", at(0.5, 2), { visit: "v1", score: 0.75, norm: 6 });
  const s2 = b.addSecond("Anna", at(0.5, 3), { visit: "v2", score: 0.8, norm: 8 });
  // poor: judged by their own gate - a print stored before a stricter gate shows up, with second: true
  b.second.Anna.find((x) => x.id === s2).score = 0.6;
  const { poor } = await b.poor();
  assert.deepEqual(poor.map((p) => [p.id, p.why, p.second]), [[s2, "low_score", true]]);
  assert.equal(b.gallery("Anna").filter((g) => g.second).length, 2);
  assert.ok(b.gallery("Anna").every((g) => !("print" in g)));
  assert.equal(b.isSecond("Anna", s1), true);
  assert.equal(b.removeId("Anna", s2), true);
  assert.equal(b.isSecond("Anna", s2), false);
  assert.equal(b.removeFrom("v1", "Anna"), 1, "'Ikke Anna?' on v1 takes its secondary print back");
  assert.equal(b.second.Anna, undefined);
  b.addSecond("Anna", at(0.5, 4), { visit: "v3", score: 0.75, norm: 6 });
  assert.equal(b.rename("Anna", "Cy"), true);
  assert.equal(b.second.Cy.length, 1);
  assert.equal(b.second.Anna, undefined);
  // a person with only secondary prints can still be renamed and forgotten
  b.addSecond("Bo", at(0.5, 5), { score: 0.75, norm: 6 });
  assert.equal(b.rename("Bo", "Rex"), true);
  assert.equal(b.remove("Rex"), true);
  assert.equal(b.second.Rex, undefined);
});

// ---- on a visit ----

function setup(face) {
  const dir = tmp();
  const store = new ClipStore(dir);
  fs.writeFileSync(store.file("v1-0002-1-person", "jpg"), "jpg");
  const bank = new FaceBank(dir);
  const faces = new Faces({ store, bank, dataDir: dir, printer: async () => ({ size: 100, ...face }),
                            cropFn: async (_f, _b, out) => { fs.writeFileSync(out, "crop"); return true; } });
  faces._mkThumb = async (_s, dst) => { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, "t"); return true; };
  faces.configure({ enabled: true });
  return { dir, store, bank, faces };
}
const HIT = { area: 0.04, box: [0.3, 0.4, 0.8, 0.5], file: "v1-0002-1-person" };

test("teaching by hand: one face of one person under the gate becomes a secondary print - the visit still gets the name", async () => {
  const s = setup({ print: Q, score: 0.75, norm: 6 });
  await s.faces.clip("v1", "CAM1", [HIT]);
  const r = await s.faces.teach("v1", "Anna", [HIT]);
  assert.deepEqual([r.builtin, r.poor, r.second], [false, "low_score", true]);
  assert.deepEqual(s.bank.people, {});
  assert.equal(s.bank.second.Anna.length, 1);
  assert.equal(s.bank.second.Anna[0].visit, "v1");
  assert.ok(fs.existsSync(s.bank.thumb(r.id)), "its picture for the gallery");
  // too poor even for that: nothing kept
  const t = setup({ print: Q, score: 0.65, norm: 9 });
  await t.faces.clip("v1", "CAM1", [HIT]);
  const r2 = await t.faces.teach("v1", "Anna", [HIT]);
  assert.equal(r2.second, undefined);
  assert.equal(t.bank.second.Anna, undefined);
  // a clear face: a normal print as always, no secondary one
  const u = setup({ print: Q, score: 0.9, norm: 9 });
  await u.faces.clip("v1", "CAM1", [HIT]);
  assert.equal((await u.faces.teach("v1", "Anna", [HIT])).builtin, true);
  assert.equal(u.bank.second.Anna, undefined);
});

test("only where the name surely is this face: several faces or people need the face tapped", async () => {
  const two = () => {
    const s = setup({ print: Q, score: 0.75, norm: 6 });
    const v = s.faces._v("v1");
    for (const [crop, k] of [["c1-face", 1], ["c2-face", 2]]) { fs.writeFileSync(s.store.file(crop, "jpg"), "jpg"); s.faces._push(v, crop, e(k), false, 120, null, 0.75, null, 6); }
    return s;
  };
  const a = two();
  await a.faces.teach("v1", "Anna", []);
  assert.equal(a.bank.second.Anna, undefined, "two faces, none tapped: not learnt");
  const b = two();
  await b.faces.teach("v1", "Anna", [], [], 1);
  assert.deepEqual(b.bank.second.Anna.map((x) => x.print), [e(2)], "the face tapped");
  // one face, but the visit saw two people at once
  const c = setup({ print: Q, score: 0.75, norm: 6 });
  await c.faces.clip("v1", "CAM1", [HIT]);
  await c.faces.teach("v1", "Anna", [HIT], [], null, { crowd: 2 });
  assert.equal(c.bank.second.Anna, undefined);
});

test("on the next visit: the secondary print alone says 'maybe Anna'; with a near normal print she is sure", async () => {
  const s = setup({ print: Q, score: 0.75, norm: 6 });
  s.bank.addSecond("Anna", at(0.6, 1), { score: 0.75, norm: 6 });
  const p1 = await s.faces.clip("v1", "CAM1", [HIT]);
  assert.deepEqual(p1.map((p) => [p.name, p.maybe, p.second]), [["Anna", true, true]]);
  assert.equal(s.faces.teachable("v1"), true, "not sure: the face can still be named");
  const t = setup({ print: Q, score: 0.9, norm: 9 });
  t.bank.addSecond("Anna", at(0.6, 1), { score: 0.75, norm: 6 });
  t.bank.add("Anna", at(0.38, 2), { score: 0.9, norm: 9 });
  t.bank.add("Anna", at(0.37, 3), { score: 0.9, norm: 9 });
  const p2 = await t.faces.clip("v1", "CAM1", [HIT]);
  assert.deepEqual(p2.map((p) => [p.name, p.maybe]), [["Anna", false]]);
});

test("the page: deleting a secondary print doesn't count down the integration's taught faces", async () => {
  const { make } = require("./fake-ui");
  const f = make({ dir: tmp() });
  f.rt.faces.bank.isSecond = (n, id) => id === "pA2bbbb";
  const port = await f.ui.listen(0, "127.0.0.1");
  const call = (args) => fetch(`http://127.0.0.1:${port}/api/action`, { method: "POST", body: JSON.stringify({ action: "delete_print", args }) });
  assert.equal((await call({ name: "Anna", id: "pA2bbbb" })).status, 200);
  assert.equal(f.api.actions.filter((a) => a[0] === "corrected").length, 0);
  assert.equal((await call({ name: "Anna", id: "pA1aaaa" })).status, 200);
  assert.equal(f.api.actions.filter((a) => a[0] === "corrected").length, 1);
  await f.ui.close();
});
