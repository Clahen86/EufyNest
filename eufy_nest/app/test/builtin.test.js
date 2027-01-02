"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { FaceBank } = require("../src/facebank");
const { matchPrint, normalize, SAME } = require("../src/faceprint");
const { Faces, combine, cropResult } = require("../src/faces");
const { ClipStore } = require("../src/clips");

// a print pointing mostly one way: alike prints have a high cosine
const print = (seed, noise = 0) => normalize(Array.from({ length: 128 }, (_v, i) => Math.sin(seed * 7 + i) + noise * Math.cos(i * 3 + seed)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-bank-"));

test("the bank keeps numbers only, per person; one person can be deleted", () => {
  const dir = tmp();
  const bank = new FaceBank(dir);
  bank.add("Alpha", print(1));
  bank.add("Alpha", print(1, 0.1));
  bank.add("Beta", print(2));
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "faceprints.json"), "utf8"));
  assert.deepEqual(Object.keys(saved.people).sort(), ["Alpha", "Beta"]);
  assert.ok(saved.people.Alpha.every((p) => p.length === 128 && p.every((x) => typeof x === "number")), "only numbers");
  assert.deepEqual(fs.readdirSync(dir), ["faceprints.json"], "no picture is ever written");
  assert.throws(() => bank.add("Gamma", "not a print"), /bad print/);
  assert.equal(new FaceBank(dir).names().Alpha, 2, "kept across restarts");
  assert.equal(bank.remove("Alpha"), true);
  assert.deepEqual(Object.keys(new FaceBank(dir).people), ["Beta"]);
});

test("matching: over SFace's threshold sure, just under it maybe, further under nothing", () => {
  const bank = { Alpha: [print(1), print(1, 0.3)], Beta: [print(2), print(2, 0.3)] };  // (two pictures each: one alone is only "maybe")
  const sure = matchPrint(print(1, 0.05), bank);
  assert.equal(sure.name, "Alpha");
  assert.equal(sure.maybe, false);
  assert.ok(sure.confidence >= 0.5);
  // a print with a chosen cosine to Alpha's
  const at = (c) => { const a = print(1), o = normalize(Array.from({ length: 128 }, (_v, i) => (i % 2 ? 1 : -1) * Math.cos(i))); const p = a.map((x, i) => c * x + Math.sqrt(1 - c * c) * o[i]); return normalize(p); };
  const near = matchPrint(at(SAME - 0.03), { Alpha: [print(1)] });
  assert.equal(near && near.maybe, true, "just under: maybe");
  assert.equal(matchPrint(at(0.1), { Alpha: [print(1)] }), null, "far under: nobody");
  assert.equal(matchPrint(print(3), {}), null, "nobody taught");
});

test("three engines combined: agreement is sure, disagreement the most confident, all weak maybe", () => {
  const m = (name, confidence, maybe = false) => ({ name, confidence, maybe });
  // built-in and CompreFace agree
  assert.deepEqual(cropResult({ builtin: m("A", 0.6), cf: m("A", 0.9) }), { name: "A", confidence: 0.9, maybe: false, source: "builtin+compreface" });
  assert.equal(cropResult({ builtin: m("A", 0.4, true), cf: m("A", 0.8, true) }).maybe, false, "two weak that agree: sure");
  // disagree: the more confident
  assert.equal(cropResult({ builtin: m("A", 0.7), cf: m("B", 0.95) }).name, "B");
  assert.equal(cropResult({ builtin: m("A", 0.97), cf: m("B", 0.9) }).name, "A");
  // only one engine, or none
  assert.equal(cropResult({ builtin: m("A", 0.3, true) }).maybe, true, "all weak: maybe");
  assert.equal(cropResult({ builtin: null, cf: null }), null, "a face nobody knows: unknown");
  assert.equal(cropResult({}), undefined, "no engine ran: nothing");
  // with Eufy (0.9)
  assert.deepEqual(combine(["A"], [{ builtin: m("A", 0.6) }]).map((p) => [p.name, p.maybe, p.source]), [["A", false, "eufy+builtin"]]);
  assert.deepEqual(combine(["A"], [{ builtin: m("B", 0.95) }]).map((p) => p.name), ["B"], "built-in surer than Eufy's 0.9");
  assert.deepEqual(combine(["A"], [{ builtin: m("B", 0.7) }]).map((p) => p.name), ["A"]);
  assert.deepEqual(combine(["Unknown"], [{ builtin: null }]).map((p) => p.name), [null]);
  assert.equal(combine([], [{ builtin: m("A", 0.3, true) }])[0].maybe, true);
});

function setup({ cf = false, printer, clipFace = null } = {}) {
  const dir = tmp();
  const store = new ClipStore(dir);
  fs.writeFileSync(store.file("v1-0002-1"), "mp4");
  fs.writeFileSync(store.file("v1-0002-1-person", "jpg"), "jpg");
  const sent = [];
  const fetchFn = async (url, opts) => { sent.push({ url, opts }); return { status: 200, json: async () => ({ result: [{ subjects: [] }] }) }; };
  const bank = new FaceBank(dir);
  const faces = new Faces({ store, fetchFn, bank, printer: printer || (async () => ({ print: print(1), score: 0.9, norm: 9, size: 100 })),
                            cropFn: async (_f, _b, out) => { fs.writeFileSync(out, "crop"); return true; }, clipFace });
  faces.configure({ enabled: true, ...(cf ? { url: "http://cf:8000", key: "k" } : {}) });
  return { dir, store, faces, bank, sent };
}
const HIT = { area: 0.04, box: [0.3, 0.4, 0.8, 0.5], file: "v1-0002-1-person" };

test("built-in on a visit: an unknown face's print isn't kept; teaching writes it to the bank", async () => {
  const s = setup();
  const people = await s.faces.clip("v1", "CAM1", [HIT]);
  assert.deepEqual(people.map((p) => p.name), [null], "nobody taught yet: unknown person");
  assert.deepEqual(s.bank.names(), {}, "the unknown face's print is not stored");
  const r = await s.faces.teach("v1", "Alpha", [HIT]);
  assert.equal(r.builtin, true);
  assert.equal(r.compreface, false, "no CompreFace: built-in only");
  assert.deepEqual(s.bank.names(), { Alpha: 1 });
  const again = await s.faces.clip("v2", "CAM1", [HIT]);
  assert.equal(again[0].name, "Alpha", "known the next time");
  assert.equal(s.sent.length, 0, "nothing sent anywhere");
});

test("teach goes to both when CompreFace is set", async () => {
  const s = setup({ cf: true });
  await s.faces.clip("v1", "CAM1", [HIT]);
  s.sent.length = 0;
  const r = await s.faces.teach("v1", "Alpha", [HIT]);
  assert.equal(r.builtin, true);
  assert.equal(r.compreface, true);
  assert.ok(s.sent.some((x) => /recognition\/faces\?subject=Alpha$/.test(x.url)));
  assert.deepEqual(s.bank.names(), { Alpha: 1 });
});

test("a face too small (far away, blurred at night) is neither matched nor taught", async () => {
  const s = setup({ printer: async () => ({ print: print(1), score: 0.9, norm: 9, size: 30 }) });
  s.bank.add("Alpha", print(1));
  const people = await s.faces.clip("v1", "CAM1", [HIT]);
  assert.deepEqual(people, [], "no clear face: nobody");
  await assert.rejects(s.faces.teach("v1", "Beta", [HIT]), (e) => e.code === "no_face" && /no face found/.test(e.message));
});

test("engines option: CompreFace only never runs the built-in one", async () => {
  let ran = 0;
  const s = setup({ cf: true, printer: async () => { ran += 1; return null; } });
  s.faces.configure({ enabled: true, url: "http://cf:8000", key: "k", engines: "compreface" });
  await s.faces.clip("v1", "CAM1", [HIT]);
  assert.equal(ran, 0);
  s.faces.configure({ enabled: true });
  assert.equal(s.faces.cfg.engines, "builtin", "without CompreFace: built-in by default");
  s.faces.configure({ enabled: true, url: "http://cf:8000", key: "k" });
  assert.equal(s.faces.cfg.engines, "both", "with CompreFace: both by default");
});

test("forget a person: their prints are gone", () => {
  const s = setup();
  s.bank.add("Alpha", print(1));
  assert.equal(s.faces.forget("Alpha"), true);
  assert.deepEqual(s.bank.names(), {});
});


// ---- 0.13.0: a face from the clip when the person detection found none (dark, at night) ----

test("regression 0.13.0: no person crop (night) - teaching finds the face in the clip's whole frames", async () => {
  const asked = [];
  const s = setup({ clipFace: async (clip, out) => { asked.push(clip); fs.writeFileSync(out, "face"); return { print: print(4), size: 90, score: 0.9, norm: 9 }; } });
  assert.equal(s.faces.teachable("v1"), false, "nothing yet: no buttons");
  const clip = s.store.file("v1-0002-1");
  const r = await s.faces.teach("v1", "Alpha", [], [{ id: "v1-0002-1", file: clip }]);
  assert.equal(r.builtin, true);
  assert.deepEqual(asked, [clip]);
  assert.deepEqual(s.bank.names(), { Alpha: 1 });
  assert.ok(fs.existsSync(s.store.file("v1-0002-1-face", "jpg")), "the face picture kept with the clip (gone with it)");
});

test("no face anywhere: said clearly (no_face), nothing taught", async () => {
  const s = setup({ clipFace: async () => null });
  await assert.rejects(s.faces.teach("v1", "Alpha", [], [{ id: "v1-0002-1", file: s.store.file("v1-0002-1") }]), (e) => e.code === "no_face");
  assert.deepEqual(s.bank.names(), {});
});

test("teach buttons only with a usable face: after the fallback found one, the visit is teachable", async () => {
  const s = setup({ printer: async () => null, clipFace: async (_c, out) => { fs.writeFileSync(out, "face"); return { print: print(5), size: 80 }; } });
  await s.faces.clip("v1", "CAM1", [HIT]);
  assert.equal(s.faces.teachable("v1"), false, "a person crop without a face: no buttons");
  assert.equal(await s.faces.fromClip("v1", "CAM1", s.store.file("v1-0002-1"), "v1-0002-1"), true);
  assert.equal(s.faces.teachable("v1"), true);
  const t = setup({ clipFace: async () => ({ print: print(5), size: 20 }) });
  assert.equal(await t.faces.fromClip("v2", "CAM1", t.store.file("v1-0002-1"), "v1-0002-1"), false, "a face too small isn't usable");
});

// ---- 0.16.0: several faces, each named ----

test("several faces: each face teaches only its own name, the visit stays teachable until all are named", async () => {
  const prints = [print(11), print(22)];
  let k = 0;
  const s = setup({ printer: async () => ({ print: prints[k++ % 2], score: 0.9, norm: 9, size: 100 }) });
  fs.writeFileSync(s.store.file("v1-0003-1-person", "jpg"), "jpg");
  await s.faces.clip("v1", "CAM1", [HIT, { ...HIT, area: 0.03, file: "v1-0003-1-person" }]);
  assert.equal(s.faces.facesOf("v1").length, 2);
  await s.faces.teach("v1", "Alpha", [], [], 1);
  assert.deepEqual(s.faces.facesOf("v1").map((f) => f.name), [null, "Alpha"], "the tapped face, and only it");
  assert.equal(s.faces.teachable("v1"), true, "one face is still without a name");
  assert.deepEqual(s.faces.namedPeople("v1", []).map((p) => p.name), ["Alpha", null]);
  await s.faces.teach("v1", "Beta", [], [], 0);
  assert.equal(s.faces.teachable("v1"), false, "everyone named");
  assert.deepEqual(s.faces.namedPeople("v1", []).map((p) => p.name), ["Beta", "Alpha"]);
  assert.equal(s.bank.names().Alpha, 1);
  assert.equal(s.bank.names().Beta, 1);
  // "Not Beta?" on face 0: only Beta's print from this visit goes; Alpha's stays
  await s.faces.correct("v1", "Beta", "Gamma", { faceIndex: 0 });
  assert.equal(s.bank.names().Beta, undefined);
  assert.equal(s.bank.names().Alpha, 1);
  assert.deepEqual(s.faces.facesOf("v1").map((f) => f.name), ["Gamma", "Alpha"]);
});

// ---- 0.17.1: every person in the frame, the whole frame, the same person once ----

test("regression 0.17.1: two people in one frame give two faces and two names", async () => {
  const prints = { left: print(31), right: print(77) };  // (two different people: their prints far apart)
  const s = setup();
  s.bank.add("Anna", prints.left);
  s.bank.add("Anna", print(31, 0.3));
  s.bank.add("Bo", prints.right);
  s.bank.add("Bo", print(77, 0.3));
  fs.writeFileSync(s.store.file("v1-0002-1-persons", "jpg"), "frame");
  // the frame where most people are: both boxes (0.17.0 sent only the largest)
  const both = [{ area: 0.05, box: [0.2, 0.05, 0.9, 0.3], file: "v1-0002-1-persons" }, { area: 0.04, box: [0.2, 0.6, 0.9, 0.85], file: "v1-0002-1-persons" }];
  let k = 0;
  s.faces.printer = async () => ({ print: k++ === 0 ? prints.left : prints.right, score: 0.9, norm: 9, size: 90 });
  const people = await s.faces.clip("v1", "CAM1", both);
  assert.equal(s.faces.facesOf("v1").length, 2, "two faces");
  assert.deepEqual(people.map((p) => p.name).sort(), ["Anna", "Bo"], "two names");
  assert.deepEqual(s.faces.facesOf("v1").map((f) => f.name).sort(), ["Anna", "Bo"], "each face knows whose it is (for the chips)");
});

test("the same person on two clips (doorbell and front door) is one face; the whole frame adds a face at the edge", async () => {
  const anna = print(31), edge = print(77);
  const s = setup({ printer: async () => ({ print: anna, score: 0.9, norm: 9, size: 80 }) });
  await s.faces.clip("v1", "CAM1", [HIT]);
  fs.writeFileSync(s.store.file("v1-0003-1-person", "jpg"), "jpg");
  s.faces.printer = async () => ({ print: normalize(anna.map((x, i) => x + (i % 7 === 0 ? 0.02 : 0))), score: 0.9, norm: 9, size: 120 });
  await s.faces.clip("v1", "CAM2", [{ ...HIT, file: "v1-0003-1-person" }]);
  assert.equal(s.faces.facesOf("v1").length, 1, "one face, not two");
  // the whole best frame: the person at the edge whose box was cut off
  fs.writeFileSync(s.store.file("v1-0003-1-persons", "jpg"), "frame");
  s.faces.allFaces = async (_pic, cropPath) => [anna, edge].map((p, i) => { const c = cropPath(i); fs.writeFileSync(c, "c"); return { print: p, size: 90, crop: c }; });
  assert.equal(await s.faces.wholeFrame("v1", "CAM1", s.store.file("v1-0003-1-persons", "jpg")), 1, "only the new face");
  assert.equal(s.faces.facesOf("v1").length, 2);
});

test("each name once on a visit - the person's own answer wins", () => {
  const { dedupePeople } = require("../src/visits");
  assert.deepEqual(dedupePeople([{ name: "Erik", source: "builtin", confidence: 0.97 }, { name: "Erik", source: "manual", confidence: 1 }, { name: null }]),
    [{ name: "Erik", source: "manual", confidence: 1 }, { name: null }]);
  assert.deepEqual(dedupePeople([{ name: "Bo", maybe: true }, { name: "Bo", source: "builtin", confidence: 0.6 }]).map((p) => p.maybe || false), [false]);
});

test("one followed person's turned-away face gives way to their clear one; two clear, plainly different faces stay two", async () => {
  const s = setup({ printer: async () => ({ print: print(31), score: 0.77, norm: 4.1, size: 190, lm: false }) });
  const at = (n) => { const file = `v1-0003-1-t${n}`; fs.writeFileSync(s.store.file(file, "jpg"), "jpg"); return { ...HIT, file, frame: n, track: "c1#0", clear: 9 }; };
  await s.faces.clip("v1", "CAM1", [at(4)]);
  s.faces.printer = async () => ({ print: print(77), score: 0.92, norm: 9.8, size: 120, lm: true });
  await s.faces.clip("v1", "CAM1", [at(2)]);
  const v = s.faces.byVisit.get("v1");
  const { cosine } = require("../src/faceprint"), other = normalize(print(77).map((x, i) => (i % 2 ? x : -x)));  // (half of it turned round: nothing alike)
  assert.deepEqual(v.faces.map((f) => [f.norm, f.crop.includes("-t2-face")]), [[9.8, true]], "smaller, but clear");
  s.faces.printer = async () => ({ print: other, score: 0.93, norm: 10.7, size: 118, lm: true });
  assert.ok(cosine(other, print(77)) < 0.2);
  await s.faces.clip("v1", "CAM1", [at(0)]);
  assert.equal(v.faces.length, 2, "two people mixed up in one track");
  // a poor one beside them isn't shown
  s.faces.printer = async () => ({ print: print(99), score: 0.72, norm: 3.5, size: 80, lm: true });
  await s.faces.clip("v1", "CAM1", [{ ...at(7), track: "c1#1" }]);
  assert.equal(v.faces.length, 3);
  assert.equal(s.faces.facesOf("v1").length, 2);
});
