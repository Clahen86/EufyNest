"use strict";
// 0.26: a person's frames voted on (per track), "Ikke X?" remembered, each camera's own threshold, Eufy's names learnt more often
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { FaceBank, NEG_PER_PERSON } = require("../src/facebank");
const fp = require("../src/faceprint");
const { Faces, trackKey, CAM_UP, CAM_DOWN, CAM_MAX_UP, CAM_MAX_DOWN, CAM_HALF, EUFY_GAP } = require("../src/faces");
const { ClipStore } = require("../src/clips");

const { normalize, voteMatch, matchPrint } = fp;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-vote-"));
const e = (k) => Array.from({ length: 128 }, (_v, i) => (i === k ? 1 : 0));
// a unit print with cosine c to direction k, the rest towards its own direction j (different j: far apart)
const mix = (k, j, c) => normalize(e(k).map((x, i) => c * x + Math.sqrt(1 - c * c) * e(j)[i]));
// Anna lives along direction 1, Bo along 2 - two distinct prints each
const BANK = { Anna: [e(1), mix(1, 11, 0.95)], Bo: [e(2), mix(2, 12, 0.95)] };
const H = 3600e3;

// ---- the vote itself ----

test("vote: one strong frame against two frames voting for someone else loses", () => {
  const frames = [{ print: mix(1, 20, 0.7), score: 0.95 }, { print: mix(2, 21, 0.45), score: 0.95 }, { print: mix(2, 22, 0.45), score: 0.95 }];
  // (each frame alone is sure: Anna for the first, Bo for the others)
  assert.equal(matchPrint(frames[0].print, BANK, 0.4, 0.07, { score: 0.95 }).name, "Anna");
  const v = voteMatch(frames, BANK);
  assert.equal(v.name, "Bo");
  assert.equal(v.agree, 2);
  assert.equal(v.frames, 3);
  assert.equal(v.maybe, false, "two of three, and a clear lead on the mean");
});

test("vote: two names close together is only 'maybe'; one name on every frame is sure", () => {
  const tie = voteMatch([{ print: mix(1, 20, 0.5), score: 0.95 }, { print: mix(2, 21, 0.5), score: 0.95 }], BANK);
  assert.equal(tie.maybe, true);
  assert.equal(tie.why, "vote");
  assert.ok(tie.confidence < 0.5);
  // two Anna frames, one weak Bo frame - but Bo nearly as high on the mean: still only maybe
  const close = voteMatch([{ print: normalize(e(1).map((x, i) => 0.5 * x + 0.45 * e(2)[i] + 0.74 * e(30)[i])), score: 0.95 },
                           { print: normalize(e(1).map((x, i) => 0.5 * x + 0.45 * e(2)[i] + 0.74 * e(31)[i])), score: 0.95 },
                           { print: mix(2, 22, 0.42), score: 0.95 }], BANK);
  assert.equal(close.name, "Anna");
  assert.equal(close.maybe, true, "a lead in frames but not in score");
  const all = voteMatch([{ print: mix(1, 20, 0.6), score: 0.95 }, { print: mix(1, 21, 0.5), score: 0.9 }], BANK);
  assert.deepEqual([all.name, all.maybe, all.agree], ["Anna", false, 2]);
  assert.equal(voteMatch([{ print: e(40), score: 0.95 }, { print: e(41), score: 0.95 }], BANK), null, "nobody near: unknown");
});

test("vote: the 0.25.2 gates stay - no frame sure on its own (YuNet under 0.85, one print) means no sure name", () => {
  const low = voteMatch([{ print: mix(1, 20, 0.7), score: 0.8 }, { print: mix(1, 21, 0.6), score: 0.84 }], BANK);
  assert.deepEqual([low.name, low.maybe, low.why], ["Anna", true, "low_score"]);
  const one = voteMatch([{ print: mix(3, 20, 0.7), score: 0.95 }, { print: mix(3, 21, 0.7), score: 0.95 }], { Cy: [e(3)] });
  assert.deepEqual([one.name, one.maybe, one.why], ["Cy", true, "one_print"]);
  // one sure frame and one 'maybe' frame for the same name: sure
  const mixed = voteMatch([{ print: mix(1, 20, 0.7), score: 0.95 }, { print: mix(1, 21, 0.6), score: 0.7 }], BANK);
  assert.equal(mixed.maybe, false);
});

test("a face's spot lies on its track: the same clip, about the same second, the boxes overlapping", () => {
  const box = [0.2, 0.3, 0.8, 0.5];
  const tracks = [{ clip: "c1", tracks: [{ path: [{ t: 5, box: [0.1, 0.1, 0.2, 0.2] }] }, { path: [{ t: 1, box }, { t: 2, box }] }] }];
  assert.equal(trackKey(tracks, { file: "c1-person", t: 2.05, box }), "c1#1");
  assert.equal(trackKey(tracks, { file: "c1-person", t: 3, box }), null, "another second");
  assert.equal(trackKey(tracks, { file: "c2-person", t: 2, box }), null, "another clip");
  assert.equal(trackKey(tracks, null), null);
});

// ---- the faces on a visit ----

/** Faces with a printer that gives each crop the print named after its frame file (c1-a -> prints["c1-a"]). */
function setup(prints = {}, { score = 0.95 } = {}) {
  const dir = tmp();
  const store = new ClipStore(dir);
  const bank = new FaceBank(dir);
  for (const [n, list] of Object.entries(BANK)) for (const p of list) bank.add(n, p, { score: 0.95, norm: 9 });
  const printer = async (file) => {
    const k = Object.keys(prints).find((x) => path.basename(file).startsWith(x));
    return k ? { print: prints[k], score, norm: 9, size: 100 } : null;
  };
  const faces = new Faces({ store, bank, dataDir: dir, printer, cropFn: async (_f, _b, out) => { fs.writeFileSync(out, "crop"); return true; } });
  faces._mkThumb = async (_s, dst) => { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, "t"); return true; };
  faces.configure({ enabled: true });
  faces.now = () => 1e12;  // (a fixed clock: the cameras' offsets don't decay while a test runs)
  return { dir, store, bank, faces };
}
const BOX = [0.2, 0.3, 0.8, 0.5];
const hit = (file, t) => ({ area: 0.04, box: BOX, file, frame: t });

test("one person's frames on one track vote: the odd strong frame doesn't name the visit", async () => {
  const prints = { "c1-a": mix(1, 20, 0.7), "c1-b": mix(2, 21, 0.45), "c1-c": mix(2, 22, 0.45) };
  // without the track: three faces of their own - Anna and Bo both named
  const off = setup(prints);
  for (const [f, t] of [["c1-a", 1], ["c1-b", 2], ["c1-c", 3]]) await off.faces.clip("v1", "CAM1", [hit(f, t)]);
  assert.deepEqual(off.faces.people("v1").filter((p) => !p.maybe).map((p) => p.name).sort(), ["Anna", "Bo"]);
  // with the track (all three frames on one person): one vote - Bo
  const on = setup(prints);
  on.faces.tracksOf = () => [{ clip: "c1", tracks: [{ path: [1, 2, 3].map((t) => ({ t, box: BOX })) }] }];
  for (const [f, t] of [["c1-a", 1], ["c1-b", 2], ["c1-c", 3]]) await on.faces.clip("v1", "CAM1", [hit(f, t)]);
  const people = on.faces.people("v1");
  assert.deepEqual(people.map((p) => [p.name, p.maybe]), [["Bo", false]]);
  // each of the track's faces carries the vote's name - so the track gets Bo (spotsOf), never Anna
  assert.deepEqual([...new Set(on.faces.spotsOf("v1").map((s) => s.name))], ["Bo"]);
});

test("the same face seen again (merged into one) still votes with its frame", async () => {
  // the second frame is close to the first (the same person) - merged into one face - and closer to Bo
  const a = normalize(e(1).map((x, i) => 0.45 * x + 0.2 * e(2)[i] + 0.87 * e(30)[i]));
  const b = normalize(e(1).map((x, i) => 0.2 * x + 0.45 * e(2)[i] + 0.87 * e(30)[i]));
  assert.ok(fp.cosine(a, b) >= 0.4);
  const s = setup({ "c1-a": a, "c2-b": b });
  await s.faces.clip("v1", "CAM1", [hit("c1-a", 1)]);
  assert.equal(s.faces.people("v1")[0].maybe, false, "alone: sure Anna");
  await s.faces.clip("v1", "CAM2", [hit("c2-b", 1)]);
  assert.equal(s.faces.facesOf("v1").length, 1, "one face");
  const p = s.faces.people("v1");
  assert.equal(p.length, 1);
  assert.equal(p[0].maybe, true, "Anna and Bo one frame each: maybe");
});

// ---- "Ikke X?" remembered ----

test("negatives: kept per person (capped, on disk), listed without prints, deleted one by one", () => {
  const dir = tmp();
  const b = new FaceBank(dir);
  const id = b.addNegative("Anna", e(5), { visit: "v1", sn: "CAM1" });
  assert.equal(b.addNegative("Anna", e(5), { visit: "v1", sn: "CAM1" }), id, "the same face twice: once");
  for (let i = 0; i < NEG_PER_PERSON + 4; i++) b.addNegative("Bo", mix(6, 40 + (i % 80), 0.5), { visit: `v${i}` });
  assert.equal(b.neg.Bo.length, NEG_PER_PERSON);
  const again = new FaceBank(dir);
  assert.equal(again.negatives("Anna").length, 1);
  assert.equal(again.negatives("Anna")[0].sn, "CAM1");
  assert.equal(again.negatives("Anna")[0].print, undefined, "no prints in the list");
  assert.deepEqual(again.negPrints().Anna, [e(5)]);
  assert.equal(again.removeNegative("Anna", id), true);
  assert.equal(again.removeNegative("Anna", id), false);
  assert.deepEqual(new FaceBank(dir).negatives("Anna"), []);
  again.add("Bo", e(7));
  again.rename("Bo", "Cy");
  assert.equal(again.negatives("Cy").length, NEG_PER_PERSON, "they follow the name");
  again.remove("Cy");
  assert.deepEqual(again.negatives("Cy"), []);
});

test("matching: a face very close to one of X's negatives is never X", () => {
  const face = mix(1, 20, 0.6);  // Anna by its score
  assert.equal(matchPrint(face, BANK, 0.4, 0.07, { score: 0.95 }).name, "Anna");
  const neg = { Anna: [mix(20, 1, 0.7)] };  // (the corrected face: about this one)
  assert.ok(fp.cosine(face, neg.Anna[0]) >= fp.NEG_SAME);
  assert.equal(matchPrint(face, BANK, 0.4, 0.07, { score: 0.95, neg }), null);
  // a negative of someone else, or one far from the face: no change
  assert.equal(matchPrint(face, BANK, 0.4, 0.07, { score: 0.95, neg: { Bo: neg.Anna } }).name, "Anna");
  assert.equal(matchPrint(face, BANK, 0.4, 0.07, { score: 0.95, neg: { Anna: [e(50)] } }).name, "Anna");
});

test("'Ikke Anna?' on a face: kept as Anna's negative (with its picture) - the same face is never Anna again", async () => {
  const face = mix(1, 20, 0.6);
  const s = setup({ "c1-a": face });
  await s.faces.clip("v1", "CAM1", [hit("c1-a", 1)]);
  assert.equal(s.faces.people("v1")[0].name, "Anna");
  const r = await s.faces.correct("v1", "Anna", null, { faceIndex: 0 });
  assert.ok(r.negative);
  assert.ok(fs.existsSync(s.bank.thumb(r.negative)), "its picture, for the person's sheet");
  assert.equal(s.bank.negatives("Anna").length, 1);
  // the same person on a later visit: not Anna
  await s.faces.clip("v2", "CAM1", [hit("c1-a", 1)]);
  assert.ok(!s.faces.people("v2").some((p) => p.name === "Anna"));
  // taught as Anna after all on that visit: its negative goes again
  await s.faces.teach("v1", "Anna", [], [], 0);
  assert.equal(s.bank.negatives("Anna").length, 0);
  // no face (nothing on the visit): nothing kept
  const t = setup({});
  await t.faces.correct("v9", "Anna", null, {});
  assert.deepEqual(t.bank.neg, {});
});

test("the page: a person's negatives are listed, and one can be deleted (delete_negative)", async () => {
  const { make } = require("./fake-ui");
  const f = make({ dir: tmp() });
  const negs = [{ id: "nabc12", visit: "v1", sn: null, at: 1, picture: true }];
  Object.assign(f.rt.faces.bank, { negatives: (n) => (n === "Anna" ? negs : []), removeNegative: (n, id) => n === "Anna" && id === "nabc12" && !!negs.pop() });
  const port = await f.ui.listen(0, "127.0.0.1");
  const call = async (body) => { const r = await fetch(`http://127.0.0.1:${port}/api/action`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const st = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
  assert.equal(st.people.negatives.Anna[0].id, "nabc12");
  const r = await call({ action: "delete_negative", args: { name: "Anna", id: "nabc12" } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.state.people.negatives.Anna, []);
  assert.notEqual((await call({ action: "delete_negative", args: { name: "Anna", id: "nabc12" } })).status, 200, "gone: not found");
  await f.ui.close();
});

// ---- each camera's own threshold ----

test("camera threshold: 'Ikke X?' on its face makes that camera stricter, capped; it decays and is kept on disk", async () => {
  const face = mix(1, 20, 0.6);
  const s = setup({ "c1-a": face });
  let now = 1e12;
  s.faces.now = () => now;
  await s.faces.clip("v1", "CAM1", [hit("c1-a", 1)]);
  await s.faces.correct("v1", "Anna", null, { faceIndex: 0 });
  assert.equal(s.faces.camOffset("CAM1"), CAM_UP);
  assert.equal(s.faces.camOffset("CAM2"), 0, "the other cameras stay");
  assert.deepEqual(s.faces.cameraOffsets(), { CAM1: CAM_UP });
  for (let i = 0; i < 20; i++) s.faces._camStep("CAM1", CAM_UP);
  assert.equal(s.faces.camOffset("CAM1"), CAM_MAX_UP, "capped");
  now += CAM_HALF;
  assert.ok(Math.abs(s.faces.camOffset("CAM1") - CAM_MAX_UP / 2) < 1e-9, "halved after CAM_HALF");
  const again = new Faces({ store: s.store, bank: s.bank, dataDir: s.dir });
  again.now = () => now;
  assert.ok(Math.abs(again.camOffset("CAM1") - CAM_MAX_UP / 2) < 1e-9, "kept on disk");
  // stricter: a face at 0.42 is sure on another camera, only maybe here
  s.faces._camStep("CAM1", CAM_UP);
  assert.equal(s.faces._match(mix(1, 21, 0.43), 0.95, "CAM2").maybe, false);
  assert.equal(s.faces._match(mix(1, 21, 0.43), 0.95, "CAM1").maybe, true);
  assert.equal(s.faces.cfg.builtin_threshold, 0.4, "the setting stays the base");
});

test("camera threshold: 'Ikke X?' where our engine never had X (Eufy's or a hand name) changes no camera", async () => {
  const s = setup({ "c1-a": e(60) });  // nobody near
  await s.faces.clip("v1", "CAM1", [hit("c1-a", 1)]);
  s.faces.nameFace("v1", 0, "Anna");
  await s.faces.correct("v1", "Anna", null, { faceIndex: 0 });
  assert.equal(s.faces.camOffset("CAM1"), 0);
  assert.equal(s.bank.negatives("Anna").length, 1, "but the face is remembered as not Anna");
});

test("camera threshold: a name added by hand that the camera's face just missed makes it a little milder, capped", async () => {
  const s = setup({ "c1-a": mix(1, 20, 0.37) });  // Anna at ~0.36: just under 0.4
  await s.faces.clip("v1", "CAM1", [hit("c1-a", 1)]);
  assert.equal(s.faces.people("v1")[0].maybe, true);
  assert.deepEqual(s.faces.nearMiss("v1", "Anna"), ["CAM1"]);
  assert.equal(s.faces.camOffset("CAM1"), -CAM_DOWN);
  assert.deepEqual(s.faces.nearMiss("v1", "Bo"), [], "Bo was nowhere near: no change");
  assert.deepEqual(s.faces.nearMiss("v-none", "Anna"), [], "no face: no change");
  for (let i = 0; i < 20; i++) s.faces._camStep("CAM1", -CAM_DOWN);
  assert.equal(s.faces.camOffset("CAM1"), -CAM_MAX_DOWN, "capped");
  // a blurred face (YuNet under 0.85) says nothing about the threshold
  const b = setup({ "c1-a": mix(1, 20, 0.37) }, { score: 0.7 });
  await b.faces.clip("v1", "CAM1", [hit("c1-a", 1)]);
  assert.deepEqual(b.faces.nearMiss("v1", "Anna"), []);
  // teaching the face that just missed: milder too; teaching a face nowhere near: no change
  const t = setup({ "c1-a": mix(1, 20, 0.37), "c2-b": e(61) });
  await t.faces.clip("v1", "CAM1", [hit("c1-a", 1)]);
  await t.faces.teach("v1", "Anna", [], [], 0);
  assert.equal(t.faces.camOffset("CAM1"), -CAM_DOWN);
  await t.faces.clip("v2", "CAM2", [hit("c2-b", 1)]);
  await t.faces.teach("v2", "Anna", [], [], 0);
  assert.equal(t.faces.camOffset("CAM2"), 0);
});

test("the page's add_name tells the faces (a near miss there makes the camera milder)", async () => {
  const { make } = require("./fake-ui");
  const f = make({ dir: tmp() });
  const asked = [];
  f.rt.faces.nearMiss = (id, name) => { asked.push([id, name]); return []; };
  const port = await f.ui.listen(0, "127.0.0.1");
  const r = await fetch(`http://127.0.0.1:${port}/api/action`, { method: "POST", headers: { "content-type": "application/json" },
                                                                 body: JSON.stringify({ action: "add_name", args: { visit: "v-0001", name: "Bo" } }) });
  assert.equal(r.status, 200);
  assert.deepEqual(asked, [["v-0001", "Bo"]]);
  await f.ui.close();
});

// ---- Eufy's names learnt more often ----

/** A visit with one clear face and Eufy's name for it. */
function eufyVisit(s, visit, print, crop) {
  const v = s.faces._v(visit);
  fs.writeFileSync(s.store.file(crop, "jpg"), "jpg");
  s.faces._push(v, crop, print, false, 120, null, 0.95, null, 9, "CAM1");
  s.faces.eufy(visit, null, "Cy");
  return s.faces.place(visit, { persons: 1 }).teach;
}

test("Eufy's name on one person: learnt up to 4 times a day, at least an hour apart", () => {
  const s = setup({});
  const day = new Date(2026, 11, 30, 6).getTime();
  const at = [0, 0.5 * H, 1.1 * H, 2.2 * H, 3.3 * H, 4.4 * H];
  const got = at.map((dt, i) => s.faces.autoTeach(`v${i}`, eufyVisit(s, `v${i}`, mix(9, 70 + i, 0.6), `c${i}-face`), { now: day + dt }));
  assert.deepEqual(got.map((x) => x.length), [1, 0, 1, 1, 1, 0], "the 2nd too soon, the 6th over 4 a day");
  assert.equal(s.bank.people.Cy.length, 4);
  // the next day again
  assert.deepEqual(s.faces.autoTeach("vx", eufyVisit(s, "vx", mix(9, 90, 0.6), "cx-face"), { now: day + 24 * H }), ["Cy"]);
  // kept as times on disk; the day kept before 0.26 counts as one an hour ago
  const t = setup({});
  fs.writeFileSync(path.join(t.dir, "eufy_teach.json"), JSON.stringify({ Cy: new Date(day).toDateString() }));
  assert.deepEqual(t.faces.autoTeach("v1", eufyVisit(t, "v1", mix(9, 70, 0.6), "c1-face"), { now: day + 0.5 * H }), ["Cy"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(t.dir, "eufy_teach.json"), "utf8")).Cy.length, 2);
});

test("Eufy's name is never learnt onto a face that is surely someone else - nor one corrected away from them", async () => {
  const s = setup({});
  const day = new Date(2026, 11, 30, 6).getTime();
  // the face is surely Anna (taught, two prints): Eufy saying Cy is not learnt
  assert.deepEqual(s.faces.autoTeach("v1", eufyVisit(s, "v1", mix(1, 70, 0.7), "c1-face"), { now: day }), []);
  assert.equal(s.bank.people.Cy, undefined);
  // Eufy's own face pictures neither
  const img = path.join(s.dir, "e.jpg");
  fs.writeFileSync(img, "jpg");
  s.faces.printer = async () => ({ print: mix(1, 71, 0.7), score: 0.95, norm: 9, size: 100 });
  assert.equal(await s.faces.learnFromEufy("Cy", img), false);
  // a face the owner said isn't Cy
  const face = mix(9, 72, 0.6);
  s.bank.addNegative("Cy", face, { visit: "v0" });
  assert.deepEqual(s.faces.autoTeach("v2", eufyVisit(s, "v2", face, "c2-face"), { now: day }), []);
  // a clear face nobody knows: learnt
  assert.deepEqual(s.faces.autoTeach("v3", eufyVisit(s, "v3", mix(9, 73, 0.6), "c3-face"), { now: day }), ["Cy"]);
});
