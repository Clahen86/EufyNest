"use strict";
// 0.25: the face quality gate, full-resolution learning, top-2 matching, the body veto and the poor-pictures list
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { FaceBank } = require("../src/facebank");
const fp = require("../src/faceprint");
const { Faces } = require("../src/faces");
const { ClipStore } = require("../src/clips");
const { Pipeline } = require("../src/pipeline");

const { matchPrint, normalize, learnable, SURE_SCORE, LEARN_SCORE, LEARN_NORM } = fp;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-gate-"));
// unit vectors: the query is e0; a print with cosine c to it leans towards its own direction k (prints of different k
// are far apart; the same k twice is a near-copy)
const e = (k) => Array.from({ length: 128 }, (_v, i) => (i === k ? 1 : 0));
const at = (c, k) => normalize(e(0).map((x, i) => c * x + Math.sqrt(1 - c * c) * e(k)[i]));
const Q = e(0);

test("the gate's numbers are the face test's: sure needs YuNet 0.85, learning 0.85 and SFace raw norm 7", () => {
  assert.equal(SURE_SCORE, 0.85);
  assert.equal(LEARN_SCORE, 0.85);
  assert.equal(LEARN_NORM, 7);
  assert.equal(learnable({ score: 0.85, norm: 7 }), false, "0.31.1: strictly over both (a back of a head sat exactly on them)");
  assert.equal(learnable({ score: 0.86, norm: 7.1 }), true);
  assert.equal(learnable({ score: 0.84, norm: 12 }), false);
  assert.equal(learnable({ score: 0.95, norm: 6.9 }), false);
  assert.equal(learnable({ score: 0.95 }), false, "an unknown norm is never learnt from");
  assert.equal(fp.rawNorm([3, 4]), 5);
});

test("sure needs YuNet >= 0.85: under it the same match is at most 'maybe'", () => {
  const bank = { Anna: [at(0.8, 1), at(0.7, 2)] };
  const ok = matchPrint(Q, bank, 0.4, 0.07, { score: 0.85 });
  assert.equal(ok.name, "Anna");
  assert.equal(ok.maybe, false);
  const low = matchPrint(Q, bank, 0.4, 0.07, { score: 0.84 });
  assert.equal(low.name, "Anna");
  assert.equal(low.maybe, true);
  assert.equal(low.why, "low_score");
  assert.ok(low.confidence < 0.5);
  assert.equal(matchPrint(Q, bank, 0.4, 0.07).maybe, false, "(no score given: the old callers' rule)");
});

test("matching: the mean of each person's 2 best prints, near-copies once - one odd print can't win", () => {
  // Anna: one picture taught twice (a near-copy) at 0.6 and another at 0.1; Bo: two pictures at 0.45 and 0.42.
  // The best single print (before) said Anna; counting the copy twice would too (0.6) - the mean of 2 distinct says Bo
  const bank = { Anna: [at(0.6, 1), at(0.6, 1), at(0.1, 2)], Bo: [at(0.45, 3), at(0.42, 4)] };
  const m = matchPrint(Q, bank, 0.4, 0.07, { score: 0.9 });
  assert.equal(m.name, "Bo");
  assert.equal(m.maybe, false);
  assert.ok(Math.abs(m.cosine - 0.435) < 1e-3);
  assert.equal(fp.dedupe(bank.Anna).length, 2);
  assert.ok(Math.abs(fp.personScore(Q, bank.Anna).score - 0.35) < 1e-3, "Anna: (0.6 + 0.1) / 2");
  // the sure threshold and the maybe band stay
  assert.equal(matchPrint(Q, { Bo: [at(0.38, 3), at(0.36, 4)] }, 0.4, 0.07, { score: 0.9 }).maybe, true, "0.37: maybe");
  assert.equal(matchPrint(Q, { Bo: [at(0.3, 3), at(0.3, 4)] }, 0.4, 0.07, { score: 0.9 }), null, "0.30: nobody");
});

test("a person with one picture (after near-copies) gives at most 'maybe'; a second picture makes it sure", () => {
  const one = matchPrint(Q, { Anna: [at(0.9, 1), at(0.9, 1)] }, 0.4, 0.07, { score: 0.95 });
  assert.equal(one.name, "Anna");
  assert.equal(one.maybe, true);
  assert.equal(one.why, "one_print");
  assert.equal(one.prints, 1);
  const two = matchPrint(Q, { Anna: [at(0.9, 1), at(0.8, 2)] }, 0.4, 0.07, { score: 0.95 });
  assert.equal(two.maybe, false);
  assert.equal(two.prints, 2);
});

// ---- the faces on a visit ----

function setup({ printer, learnPrinter = null, clipFace = null } = {}) {
  const dir = tmp();
  const store = new ClipStore(dir);
  fs.writeFileSync(store.file("v1-0002-1-person", "jpg"), "jpg");
  const bank = new FaceBank(dir);
  const thumbs = [];
  const faces = new Faces({ store, bank, dataDir: dir, printer: printer || (async () => ({ print: Q, score: 0.9, norm: 9, size: 100 })), learnPrinter, clipFace,
                            cropFn: async (_f, _b, out) => { fs.writeFileSync(out, "crop"); return true; } });
  faces._mkThumb = async (src, dst, box) => { thumbs.push({ src, dst, box }); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, "t"); return true; };
  faces.configure({ enabled: true });
  return { dir, store, bank, faces, thumbs };
}
const HIT = { area: 0.04, box: [0.3, 0.4, 0.8, 0.5], file: "v1-0002-1-person" };

test("a face under YuNet 0.85 on a visit: its name is only 'maybe', and its face can still be named", async () => {
  const s = setup({ printer: async () => ({ print: Q, score: 0.8, norm: 9, size: 100 }) });
  s.bank.add("Anna", at(0.9, 1));
  s.bank.add("Anna", at(0.85, 2));
  const people = await s.faces.clip("v1", "CAM1", [HIT]);
  assert.deepEqual(people.map((p) => [p.name, p.maybe]), [["Anna", true]]);
  assert.equal(s.faces.teachable("v1"), true, "not matched: 'Who is it?' stays");
});

test("never learnt below the gate: teaching a poor face names the visit, but no print is kept", async () => {
  for (const [score, norm, why] of [[0.8, 9, "low_score"], [0.9, 6, "low_norm"]]) {
    const s = setup({ printer: async () => ({ print: Q, score, norm, size: 100 }) });
    await s.faces.clip("v1", "CAM1", [HIT]);
    const r = await s.faces.teach("v1", "Anna", [HIT]);
    assert.equal(r.builtin, false);
    assert.equal(r.poor, why);
    assert.equal(r.named, true, "the integration says 'set to Anna - the face couldn't be learnt'");
    assert.deepEqual(s.bank.names(), {});
    assert.deepEqual(s.bank.people, {}, "no normal print");
    // (0.27: one face named by hand - kept apart as a secondary print: never sure alone, see secondary.test.js)
    assert.equal((s.bank.second.Anna || []).length, 1);
    assert.equal(r.second, true);
    assert.deepEqual(s.faces.facesOf("v1").map((f) => f.name), ["Anna"], "the visit still gets the name");
  }
});

test("never learnt below the gate: Eufy's names (auto and its own face pictures), photos and prints made again", async () => {
  const s = setup();
  const v = s.faces._v("v1");
  fs.writeFileSync(s.store.file("c1-face", "jpg"), "jpg");
  s.faces._push(v, "c1-face", Q, false, 120, null, 0.95, null, 6.5);  // (clear score, too short a print)
  s.faces.eufy("v1", null, "Bo");
  assert.deepEqual(s.faces.autoTeach("v1", s.faces.place("v1", { persons: 1 }).teach), []);
  const img = path.join(s.dir, "e.jpg");
  fs.writeFileSync(img, "jpg");
  s.faces.printer = async () => ({ print: Q, score: 0.8, norm: 9, size: 90 });
  assert.equal(await s.faces.learnFromEufy("Bo", img), false);
  await assert.rejects(s.faces.teachPhoto("Bo", { print: Q, score: 0.7, norm: 9, size: 120, crop: img }), (e) => e.code === "poor_face");
  assert.deepEqual(s.bank.names(), {});
  // a print from before 0.24 made again from its picture: only from a clear face
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "faces"));
  fs.writeFileSync(path.join(dir, "faces", "pa1aaaaa.jpg"), "x");
  fs.writeFileSync(path.join(dir, "faceprints.json"), JSON.stringify({ version: 2, people: { Anna: [Q] }, meta: { Anna: [{ id: "pa1aaaaa", visit: "v0", at: 1 }] } }));
  const b = new FaceBank(dir);
  assert.deepEqual(await b.remake(async () => ({ print: Q, score: 0.7, norm: 9 })), { made: 0, kept: 1 });
  assert.equal(b.stuck(), 1, "kept, not compared");
});

test("learning makes the print from the full-resolution crop (the learn printer), keeps its numbers and a face picture", async () => {
  const seen = at(0.5, 3), full = at(0.5, 4);
  const asked = [];
  const s = setup({ printer: async () => ({ print: seen, score: 0.88, norm: 8, size: 100 }),
                    learnPrinter: async (file) => { asked.push(file); return { print: full, score: 0.97, norm: 10.5, size: 300, box: [200, 150, 240, 280] }; } });
  await s.faces.clip("v1", "CAM1", [HIT]);
  const r = await s.faces.teach("v1", "Anna", [HIT]);
  assert.equal(r.builtin, true);
  assert.deepEqual(asked, [s.store.file("v1-0002-1-person-face", "jpg")], "the face's own crop (from the full-size frame)");
  assert.deepEqual(s.bank.people.Anna[0], full, "the full-resolution print, not the one seen at 640");
  const m = s.bank.meta.Anna[0];
  assert.deepEqual([m.score, m.norm, m.full], [0.97, 10.5, true]);
  assert.deepEqual(s.thumbs[0].box, [200, 150, 240, 280], "the learnt picture is the face, cut from the full crop");
  // the full crop shows a poor face after all: nothing learnt
  const t = setup({ learnPrinter: async () => ({ print: full, score: 0.7, norm: 9, size: 300, box: [0, 0, 10, 10] }) });
  await t.faces.clip("v1", "CAM1", [HIT]);
  assert.equal((await t.faces.teach("v1", "Anna", [HIT])).poor, "low_score");
  assert.deepEqual(t.bank.names(), {});
  // no learn printer (or no face found again): the clear face's own print, marked not full
  const u = setup();
  await u.faces.clip("v1", "CAM1", [HIT]);
  await u.faces.teach("v1", "Anna", [HIT]);
  assert.equal(u.bank.meta.Anna[0].full, false);
  assert.equal(u.bank.meta.Anna[0].score, 0.9);
});

test("auto-learnt from Eufy's name: made again from the full crop in the background - or taken out when it is poor", async () => {
  const full = at(0.5, 5);
  for (const [lp, kept] of [[{ print: full, score: 0.95, norm: 9, box: [1, 2, 3, 4] }, true], [{ print: full, score: 0.9, norm: 5 }, false]]) {
    const s = setup({ learnPrinter: async () => lp });
    const v = s.faces._v("v1");
    fs.writeFileSync(s.store.file("c1-face", "jpg"), "jpg");
    s.faces._push(v, "c1-face", Q, false, 120, null, 0.95, null, 9);
    s.faces.eufy("v1", null, "Bo");
    assert.deepEqual(s.faces.autoTeach("v1", s.faces.place("v1", { persons: 1 }).teach), ["Bo"]);
    const logs = [], orig = console.log;
    console.log = (x) => logs.push(x);
    await s.faces.refining;
    console.log = orig;
    if (kept) {
      assert.deepEqual(s.bank.people.Bo[0], full);
      assert.equal(s.bank.meta.Bo[0].full, true);
    } else {
      assert.deepEqual(s.bank.names(), {});
      assert.ok(logs.some((l) => /taken out again/.test(l) && /B\./.test(l) && !/Bo/.test(l)), logs.join("\n"));
    }
  }
});

const ffmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch (_e) { return false; } })();

test("the full-resolution crop: a box found in the 640 picture cut from the source at its own size", { skip: !ffmpeg }, async () => {
  const { Detector } = require("../src/detect");
  const dir = tmp();
  const src = path.join(dir, "frame.jpg"), out = path.join(dir, "face.jpg");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=1920x1080", "-frames:v", "1", src]);
  const d = new Detector({ model: "none" });
  // a 64 px face at (100, 50) in the 640 picture = 192 px at (300, 150) in the 1920 frame; margin 0.4: 192 * 1.8 wide
  assert.equal(await d.cropFull(src, [100, 50, 64, 64], out, { margin: 0.4 }), true);
  const [w, h] = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", out]).toString().trim().split(",").map(Number);
  assert.ok(Math.abs(w - 346) <= 2 && Math.abs(h - 346) <= 2, `${w}x${h}`);
  // near the edge: kept inside the picture
  assert.equal(await d.cropFull(src, [600, 340, 60, 60], out, { margin: 0.4 }), true);
});

// ---- the body veto ----

function vetoSetup({ body, crowd = 1, persons = 1 } = {}) {
  const s = setup();
  s.bank.add("Anna", at(0.9, 1));
  s.bank.add("Anna", at(0.85, 2));
  const set = [];
  const v = { id: "v1", crowd, people: [] };
  const visits = Object.assign(new (require("node:events").EventEmitter)(), { raw: () => v, people(id, p) { v.people = p; set.push(p); }, teachable() {} });
  const p = new Pipeline({ bridge: new (require("node:events").EventEmitter)(), visits, faces: s.faces });
  p.hints = { body: () => body };
  p.strongOn = () => true;
  p._strong = async () => [0.1, 0.2];
  p.context = () => ({ household: ["Anna", "Bo"] });
  p._persons.set("v1", persons);
  return { s, p, v };
}

test("body veto: the body is SURE of someone else than the face's sure name - the face's name becomes 'maybe'", async () => {
  const { s, p, v } = vetoSetup({ body: { name: "Bo", sure: true, sim: 0.6 } });
  v.people = await s.faces.clip("v1", "CAM1", [HIT]);
  assert.deepEqual(v.people.map((x) => [x.name, x.maybe, x.source]), [["Anna", false, "builtin"]]);
  const logs = [], orig = console.log;
  console.log = (x) => logs.push(x);
  const vetoed = await p._bodyVeto(v, "Anna");
  console.log = orig;
  assert.equal(vetoed, true);
  assert.deepEqual(v.people.map((x) => [x.name, x.maybe]), [["Anna", true]]);
  assert.deepEqual(logs, ["body on visit v1: face sure A. but body sure B.: maybe"], "one line, initials only");
  assert.equal(s.faces.teachable("v1"), true, "the face can be named again");
  // later answers for the visit keep it
  assert.equal(s.faces.people("v1")[0].maybe, true);
  await s.faces.clip("v1", "CAM2", [HIT]);
  assert.equal(s.faces.people("v1")[0].maybe, true);
});

test("no body veto: the body agrees, isn't sure, or the visit has more than one person", async () => {
  for (const [body, crowd, persons] of [[{ name: "Anna", sure: true }, 1, 1], [{ name: "Bo", sure: false }, 1, 1], [null, 1, 1],
                                        [{ name: "Bo", sure: true }, 2, 1], [{ name: "Bo", sure: true }, 1, 2]]) {
    const { s, p, v } = vetoSetup({ body, crowd, persons });
    v.people = await s.faces.clip("v1", "CAM1", [HIT]);
    assert.equal(await p._bodyVeto(v, "Anna"), false, JSON.stringify({ body, crowd, persons }));
    assert.equal(s.faces.people("v1")[0].maybe, false);
  }
});

// ---- the poor learnt pictures ----

test("poor learnt pictures: listed from their own numbers, or by checking older ones' pictures - nothing deleted", async () => {
  const dir = tmp();
  const b = new FaceBank(dir);
  const good = b.add("Anna", at(0.9, 1), { score: 0.93, norm: 9.2 });
  const dark = b.add("Anna", at(0.9, 2), { score: 0.7, norm: 9 });
  const short = b.add("Bo", at(0.9, 3), { score: 0.9, norm: 6.2 });
  const old1 = b.add("Bo", at(0.9, 4));   // (before 0.25: no numbers - its picture is checked)
  const old2 = b.add("Bo", at(0.9, 5));
  const old3 = b.add("Bo", at(0.9, 6));   // (no picture at all)
  fs.mkdirSync(path.join(dir, "faces"), { recursive: true });
  for (const id of [old1, old2]) fs.writeFileSync(b.thumb(id), "x");
  assert.deepEqual([b.meta.Anna[0].score, b.meta.Anna[0].norm], [0.93, 9.2], "new prints keep YuNet's score and the raw norm");
  const asked = [];
  const r = await b.poor(async (file) => { asked.push(path.basename(file, ".jpg")); return file.includes(old1) ? null : { print: Q, score: 0.91, norm: 8 }; });
  const why = Object.fromEntries(r.poor.map((x) => [x.id, x.why]));
  assert.deepEqual(why, { [dark]: "low_score", [short]: "low_norm", [old1]: "no_face", [old3]: "no_picture" });
  assert.ok(!(good in why) && !(old2 in why));
  assert.deepEqual(asked.sort(), [old1, old2].sort(), "only the older ones' pictures are checked");
  assert.equal(r.poor.find((x) => x.id === dark).from, "meta");
  assert.equal(r.checked, 6);
  assert.equal(b.names().Anna + b.names().Bo, 6, "nothing deleted");
  // the engine failing: the older ones are left unchecked, the rest still listed
  const c = new FaceBank(dir);
  const r2 = await c.poor(async () => { throw new Error("no model"); });
  assert.equal(r2.unchecked, 2);
  assert.equal(r2.poor.length, 3);
});

test("the page lists them read-only: GET /api/faces/poor", async () => {
  const { make } = require("./fake-ui");
  const f = make({ dir: tmp() });
  f.rt.poorFaces = async () => ({ poor: [{ name: "Anna", id: "pA1aaaa", why: "low_score", score: 0.7, norm: 9, from: "meta" }], checked: 3, unchecked: 0 });
  const port = await f.ui.listen(0, "127.0.0.1");
  const r = await fetch(`http://127.0.0.1:${port}/api/faces/poor`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.poor[0].id, "pA1aaaa");
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/faces/poor`, { method: "POST" })).status !== 200, true, "read-only");
  await f.ui.close();
});
