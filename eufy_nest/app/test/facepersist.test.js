"use strict";
// 0.31.1: the visits' faces kept in /data across a restart, a split moving each frame's vote with its clip, the learn gate
// strictly over 0.85 / 7 and YuNet's points checked
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const fp = require("../src/faceprint");
const { Faces } = require("../src/faces");
const { ClipStore } = require("../src/clips");

const { normalize, learnable, poorWhy, plausible, TEMPLATE } = fp;
const e = (k) => Array.from({ length: 128 }, (_v, i) => (i === k ? 1 : 0));
const at = (c, k) => normalize(e(0).map((x, i) => c * x + Math.sqrt(1 - c * c) * e(k)[i]));
const ANNA = e(0), BO = e(10);
const bank = () => ({ people: { Anna: [at(0.9, 1), at(0.85, 2)], Bo: [normalize(BO.map((x, i) => x + (i === 11 ? 0.3 : 0))), normalize(BO.map((x, i) => x + (i === 12 ? 0.3 : 0)))] },
                      meta: {}, negPrints: () => ({}), thumb: () => null });

function world(dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-persist-"))) {
  const store = new ClipStore(path.join(dir, "clips"));
  const prints = new Map();  // crop file -> what the printer finds in it
  const faces = new Faces({ store, dataDir: dir, bank: bank(), printer: async (f) => prints.get(path.basename(f, ".jpg")) || null,
                            cropFn: async (_f, _b, out) => { fs.writeFileSync(out, "crop"); return true; } });
  faces.configure({ enabled: true, builtin_threshold: 0.4 });
  return { dir, store, faces, prints };
}
const hit = (file, x = 0.4) => ({ area: 0.05, box: [0.2, x, 0.8, x + 0.2], file, frame: 1 });
const face = (print, extra = {}) => ({ print, size: 120, score: 0.92, norm: 9.5, lm: true, ...extra });

test("the visits' faces are kept in /data: after a restart a visit can still be named and corrected - and the file is small", async () => {
  const w = world();
  w.prints.set("c1-person-face", face(ANNA));
  w.prints.set("c2-person-face", face(at(0.95, 5)));  // (Anna again, another clip: one face, its frame votes)
  w.prints.set("c3-person-face", face(at(0.2, 30), { score: 0.7 }));  // (nobody known)
  await w.faces.clip("v1", "CAM", [hit("c1-person")]);
  await w.faces.clip("v1", "CAM", [hit("c2-person")]);
  await w.faces.clip("v2", "CAM", [hit("c3-person")]);
  w.faces.eufy("v2", "CAM", "Bo", 1000);
  w.faces.veto("v1", "Cy");
  const before = { p1: w.faces.people("v1"), p2: w.faces.people("v2"), f1: w.faces.facesOf("v1"), f2: w.faces.facesOf("v2"),
                   t1: w.faces.teachable("v1"), t2: w.faces.teachable("v2"), spots: w.faces.spotsOf("v1") };
  assert.deepEqual(before.p1.map((p) => [p.name, p.maybe]), [["Anna", false]]);
  assert.equal(before.t2, true);
  w.faces.stop();  // (the add-on stopping: written now)
  const file = path.join(w.dir, "faces_visits.json");
  assert.ok(fs.existsSync(file));
  const text = fs.readFileSync(file, "utf8");
  assert.ok(!/\[(-?\d[\d.e-]*,){60}/.test(text), "no print as a long list of numbers");
  const saved = JSON.parse(text);
  assert.equal(saved.model, fp.FACE_MODEL);
  assert.equal(saved.prints.length, 3, "each print once (a face, its votes and the visit's list share it)");
  assert.ok(text.length < 6000, `small: ${text.length}`);

  // the restart: a new Faces on the same /data
  const again = new Faces({ store: w.store, dataDir: w.dir, bank: bank(), printer: async () => null });
  assert.deepEqual(again.facesOf("v1"), before.f1);
  assert.deepEqual(again.facesOf("v2"), before.f2);
  assert.deepEqual(again.people("v1"), before.p1);
  assert.deepEqual(again.people("v2"), before.p2);
  assert.equal(again.teachable("v1"), before.t1);
  assert.equal(again.teachable("v2"), true, "the unknown face can still be named");
  assert.deepEqual(again.spotsOf("v1"), before.spots);
  assert.deepEqual(again.byVisit.get("v1").veto, ["Cy"]);
  assert.deepEqual(again.byVisit.get("v2").eufy, ["Bo"]);
  const f = again.byVisit.get("v1").faces[0];
  assert.deepEqual(f.print, ANNA, "a print read back is the very print");
  assert.equal(f.lm, true);
  assert.ok(f.score === 0.92 && f.norm === 9.5 && f.size === 120);
  assert.equal(again.byVisit.get("v1").matches.length, 2, "both frames' votes");
  assert.ok(again.byVisit.get("v1").matches[0].print === f.print && again.byVisit.get("v1").prints[0] === f.print, "(one array again)");
  // new faces get new ids (no clash with those read back)
  w.prints.set("c4-person-face", face(BO));
  await again.clip("v2", "CAM", [hit("c4-person")]);
  const ids = again.byVisit.get("v2").faces.map((x) => x.id);
  assert.equal(new Set([...ids, f.id]).size, ids.length + 1);
  // a name given after the restart is kept too
  assert.equal(again.nameFace("v2", 0, "Cy"), true);
  again.stop();
  const third = new Faces({ store: w.store, dataDir: w.dir, bank: bank(), printer: async () => null });
  assert.equal(third.facesOf("v2")[0].name, "Cy");
  fs.rmSync(w.dir, { recursive: true, force: true });
});

test("read back: visits gone from the list and faces whose crop has gone are let go; no file, a broken one or other prints: none", async () => {
  const w = world();
  w.prints.set("c1-person-face", face(ANNA));
  w.prints.set("c2-person-face", face(BO));
  w.prints.set("c3-person-face", face(at(0.1, 40)));
  await w.faces.clip("v1", "CAM", [hit("c1-person")]);
  await w.faces.clip("v1", "CAM", [hit("c2-person")]);
  await w.faces.clip("v2", "CAM", [hit("c3-person")]);
  w.faces.stop();
  fs.unlinkSync(w.store.file("c2-person-face", "jpg"));  // (its clip's hours were over)
  const a = new Faces({ store: w.store, dataDir: w.dir, bank: bank(), printer: async () => null });
  assert.deepEqual(a.byVisit.get("v1").faces.map((f) => f.crop), ["c1-person-face"]);
  assert.ok(a.byVisit.get("v1").matches.every((m) => m.crop !== "c2-person-face"), "its vote went with it");
  assert.equal(a.byVisit.get("v1").prints.length, 1);
  assert.equal(a.prune(["v1"]), 1, "v2 is no longer in the visit list");
  assert.deepEqual([...a.byVisit.keys()], ["v1"]);
  a._v("v9");
  a.visitIds = () => ["v1"];  // (the runtime tells the visit list's ids: a visit fallen off it isn't written)
  a.stop();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.dir, "faces_visits.json"), "utf8")).visits.map((x) => x[0]), ["v1"]);
  // a /data from before 0.31.1 (no file), a broken file, prints of another kind
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "en-persist-"));
  assert.equal(new Faces({ store: w.store, dataDir: empty }).byVisit.size, 0);
  fs.writeFileSync(path.join(empty, "faces_visits.json"), "{not json");
  assert.equal(new Faces({ store: w.store, dataDir: empty }).byVisit.size, 0);
  const other = JSON.parse(fs.readFileSync(path.join(w.dir, "faces_visits.json"), "utf8"));
  fs.writeFileSync(path.join(empty, "faces_visits.json"), JSON.stringify({ ...other, model: "sface-old" }));
  assert.equal(new Faces({ store: w.store, dataDir: empty }).byVisit.size, 0);
  // no /data (tests, memory only): nothing written
  const mem = new Faces({ store: w.store });
  mem._v("x1");
  assert.equal(mem.save(), false);
  fs.rmSync(w.dir, { recursive: true, force: true });
  fs.rmSync(empty, { recursive: true, force: true });
});

test("a split: each frame's vote goes with its clip - one person seen on both parts gets a face on each, its votes with it", async () => {
  const w = world();
  w.prints.set("c1-person-face", face(ANNA));
  w.prints.set("c4-person-face", face(at(0.97, 7)));  // (Anna again on a later clip: merged into her face, a vote)
  w.prints.set("c5-person-face", face(BO, { score: 0.9 }));
  await w.faces.clip("v1", "CAM", [hit("c1-person")]);
  await w.faces.clip("v1", "CAM", [hit("c4-person")]);
  await w.faces.clip("v1", "CAM", [hit("c5-person", 0.1)]);
  const v = w.faces.byVisit.get("v1");
  assert.equal(v.faces.length, 2, "Anna once (two frames), Bo");
  assert.equal(v.matches.length, 3);
  w.faces.split("v1", "v2", ["c4", "c5"], 0);
  const a = w.faces.byVisit.get("v1"), b = w.faces.byVisit.get("v2");
  assert.deepEqual(a.faces.map((f) => f.crop), ["c1-person-face"]);
  assert.deepEqual(b.faces.map((f) => f.crop).sort(), ["c4-person-face", "c5-person-face"], "Bo's face moved; Anna's later frame became a face there");
  assert.ok(a.matches.every((m) => m.crop === "c1-person-face"));
  assert.ok(b.matches.every((m) => m.crop !== "c1-person-face"));
  const ids = new Set(b.faces.map((f) => f.id));
  assert.ok(b.matches.every((m) => ids.has(m.fid)), "every vote on the new visit belongs to one of its faces");
  assert.deepEqual(w.faces.people("v1").map((p) => [p.name, p.maybe]), [["Anna", false]]);
  assert.deepEqual(w.faces.people("v2").map((p) => p.name).sort(), ["Anna", "Bo"]);
  const twin = b.faces.find((f) => f.crop === "c4-person-face");
  assert.equal(twin.matched, "Anna");
  assert.ok(twin.score === 0.92 && twin.norm === 9.5 && twin.size === 120 && twin.lm === true, "the frame's own numbers: it can be learnt from");
  assert.ok(twin.spots.length === 1 && twin.spots[0].file === "c4-person", "its spot on the later clip");
  assert.ok(a.faces[0].spots.every((s) => s.file === "c1-person"), "the first part's face keeps only its own spots");
  assert.deepEqual(a.prints, [ANNA]);
  assert.equal(b.prints.length, 2);
  // the other way round too: a face that moved, with a vote on a clip that stays
  const w2 = world();
  w2.prints.set("c4-person-face", face(ANNA));
  w2.prints.set("c1-person-face", face(at(0.97, 7)));
  await w2.faces.clip("v1", "CAM", [hit("c4-person")]);
  await w2.faces.clip("v1", "CAM", [hit("c1-person")]);
  w2.faces.split("v1", "v2", ["c4"], 0);
  assert.deepEqual(w2.faces.byVisit.get("v1").faces.map((f) => f.crop), ["c1-person-face"]);
  assert.deepEqual(w2.faces.byVisit.get("v2").faces.map((f) => f.crop), ["c4-person-face"]);
  assert.deepEqual(w2.faces.people("v1").map((p) => p.name), ["Anna"]);
  // and it is all kept: the restart after a split
  w.faces.stop();
  const again = new Faces({ store: w.store, dataDir: w.dir, bank: bank(), printer: async () => null });
  again.configure({ enabled: true, builtin_threshold: 0.4 }, { keep: false });
  assert.deepEqual(again.people("v2").map((p) => p.name).sort(), ["Anna", "Bo"]);
  for (const d of [w.dir, w2.dir]) fs.rmSync(d, { recursive: true, force: true });
});

test("the learn gate: strictly over YuNet 0.85 and norm 7, and YuNet's points must look like a face", () => {
  assert.equal(learnable({ score: 0.85, norm: 9 }), false, "exactly on the score: no (a back of a head sat there)");
  assert.equal(learnable({ score: 0.9, norm: 7 }), false, "exactly on the norm: no");
  assert.equal(learnable({ score: 0.851, norm: 7.01 }), true);
  assert.equal(learnable({ score: 0.95, norm: 9, lm: false }), false);
  assert.equal(poorWhy({ score: 0.95, norm: 9, lm: false }), "no_face");
  assert.equal(learnable({ score: 0.95, norm: 9 }), true, "points not known (older prints): as before");
  // the points
  assert.equal(plausible(TEMPLATE, [0, 0, 112, 112]), true, "SFace's own template");
  const turn = (a) => TEMPLATE.map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]);
  assert.equal(plausible(turn(0.35), [0, 0, 112, 112]), true, "a head tilted 20°");
  assert.equal(plausible([[40, 50], [70, 50], [68, 70], [45, 90], [68, 90]], [20, 20, 80, 90]), true, "turned well to the side");
  assert.equal(plausible([[73, 51], [38, 51], [56, 71], [70, 92], [41, 92]], [0, 0, 112, 112]), false, "the eyes the wrong way round");
  assert.equal(plausible([[38, 51], [73, 51], [56, 40], [41, 92], [70, 92]], [0, 0, 112, 112]), false, "the nose above the eyes");
  assert.equal(plausible([[38, 51], [73, 51], [56, 71], [41, 60], [70, 60]], [0, 0, 112, 112]), false, "the mouth above the nose");
  assert.equal(plausible([[50, 50], [53, 50], [51, 53], [50, 56], [53, 56]], [0, 0, 100, 100]), false, "all in a heap");
  assert.equal(plausible([[38, 51], [73, 51], [110, 71], [41, 92], [70, 92]], [0, 0, 112, 112]), false, "the nose far beside the face");
  assert.equal(plausible(null), null);
});

test("a face whose points aren't a face's is never learnt - not from Eufy's name, not when named by hand", async () => {
  const w = world();
  w.faces.bank = Object.assign(bank(), { added: [], add(name, print) { this.added.push(name); return `id${this.added.length}`; }, removeNegativesFrom() {} });
  w.prints.set("c1-person-face", face(at(0.2, 50), { lm: false }));
  await w.faces.clip("v1", "CAM", [hit("c1-person")]);
  const f = w.faces.byVisit.get("v1").faces[0];
  assert.equal(f.lm, false);
  assert.deepEqual(w.faces.autoTeach("v1", [{ name: "Bo", face: f }]), []);
  const taught = await w.faces.teach("v1", "Bo", [], [], 0, { mild: false });
  assert.equal(taught.builtin, false);
  assert.equal(taught.poor, "no_face");
  assert.deepEqual(w.faces.bank.added, []);
  assert.equal(w.faces.facesOf("v1")[0].name, "Bo", "the visit is still named");
  w.faces.stop();
  fs.rmSync(w.dir, { recursive: true, force: true });
});
