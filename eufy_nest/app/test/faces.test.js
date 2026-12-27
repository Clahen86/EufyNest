"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Faces, combine, cfMatch, eufyName, pickCrops } = require("../src/faces");
const { ClipStore } = require("../src/clips");

const T = 0.85;

test("combine: Eufy's name first; CompreFace when Eufy has none; both - the higher confidence; maybe; unknown", () => {
  const strong = (n, c = 0.95) => ({ name: n, confidence: c, maybe: false });
  // Eufy only
  assert.deepEqual(combine(["Alpha"], []).map((p) => [p.name, p.source]), [["Alpha", "eufy"]]);
  // Eufy unknown, CompreFace knows
  assert.deepEqual(combine(["Unknown"], [strong("Beta", 0.9)]).map((p) => [p.name, p.source]), [["Beta", "compreface"]]);
  // nothing from Eufy, CompreFace knows
  assert.deepEqual(combine([], [strong("Beta")]).map((p) => p.name), ["Beta"]);
  // both, the same
  assert.deepEqual(combine(["Alpha"], [strong("Alpha", 0.97)]).map((p) => [p.name, p.source, p.maybe]), [["Alpha", "eufy+compreface", false]]);
  // both, disagree: CompreFace higher than Eufy's 0.9 wins
  assert.deepEqual(combine(["Alpha"], [strong("Beta", 0.95)]).map((p) => p.name), ["Beta"]);
  // both, disagree: CompreFace lower than 0.9 - Eufy wins
  assert.deepEqual(combine(["Alpha"], [strong("Beta", 0.88)]).map((p) => p.name), ["Alpha"]);
  // a maybe never beats Eufy
  assert.deepEqual(combine(["Alpha"], [{ name: "Beta", confidence: 0.8, maybe: true }]).map((p) => p.name), ["Alpha"]);
  // only a maybe
  const m = combine([], [{ name: "Beta", confidence: 0.8, maybe: true }]);
  assert.equal(m[0].maybe, true);
  // nothing known: one unknown person
  assert.deepEqual(combine(["Unknown"], []).map((p) => p.name), [null]);
  assert.deepEqual(combine([], [null]).map((p) => p.name), [null]);
  assert.deepEqual(combine([], []), [], "no face at all: nobody (the visit says person or not by itself)");
});

test("threshold and maybe: just under the threshold (within 0.1) is maybe, further under is nothing", () => {
  assert.deepEqual(cfMatch([{ subject: "A", similarity: 0.9 }], T), { name: "A", confidence: 0.9, maybe: false });
  assert.equal(cfMatch([{ subject: "A", similarity: 0.8 }], T).maybe, true);
  assert.equal(cfMatch([{ subject: "A", similarity: 0.74 }], T), null);
  assert.equal(cfMatch([{ subject: "A", similarity: 0.6 }, { subject: "B", similarity: 0.91 }], T).name, "B", "the best subject");
  assert.equal(cfMatch([], T), null);
  assert.equal(eufyName("Unknown"), null);
  assert.equal(eufyName(" "), null);
});

test("crops: the largest boxes first, at most 5 (0.16.0)", () => {
  const h = (a) => ({ area: a, box: [0, 0, 1, 1], file: `c${a}` });
  assert.deepEqual(pickCrops([h(0.01), h(0.2), h(0.05), h(0.1), h(0.03), h(0.02), { area: 0.9 }]).map((x) => x.area), [0.2, 0.1, 0.05, 0.03, 0.02]);
});

function setup(cfg) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-faces-"));
  const store = new ClipStore(dir);
  fs.writeFileSync(store.file("v1-0002-1"), "mp4");
  fs.writeFileSync(store.file("v1-0002-1-person", "jpg"), "jpg");
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push({ url, opts });
    return { status: 200, json: async () => (url.includes("/recognize") ? { result: [{ subjects: [{ subject: "Alpha", similarity: 0.93 }] }] } : {}) };
  };
  const faces = new Faces({ store, fetchFn, cropFn: async (_f, _b, out) => { fs.writeFileSync(out, "crop"); return true; } });
  if (cfg) faces.configure(cfg);
  return { dir, store, faces, sent };
}
const HIT = { area: 0.04, box: [0.3, 0.4, 0.8, 0.5], file: "v1-0002-1-person" };
const CF = { enabled: true, url: "http://cf:8000/", key: "k", threshold: 0.85, cameras: {} };

test("a mocked CompreFace: the crop is sent with the key, the name comes back", async () => {
  const s = setup(CF);
  const people = await s.faces.clip("v1", "CAM1", [HIT]);
  assert.deepEqual(people.map((p) => [p.name, p.source]), [["Alpha", "compreface"]]);
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0].url, /^http:\/\/cf:8000\/api\/v1\/recognition\/recognize/);
  assert.equal(s.sent[0].opts.headers["x-api-key"], "k");
  const many = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6].map((x, k) => ({ ...HIT, area: 0.05 - k * 0.001, box: [0.1, x, 0.6, x + 0.08] }));
  await s.faces.clip("v1", "CAM1", many);
  assert.equal(s.sent.length, 5, "never more than 5 per visit (6 people in the picture)");
});

test("privacy: nothing sent when faces are off, or this camera's switch is off; Eufy's names ignored then too", async () => {
  const off = setup(null);
  assert.equal(await off.faces.clip("v1", "CAM1", [HIT]), null);
  assert.equal(off.faces.eufy("v1", "CAM1", "Alpha"), null);
  assert.equal(off.sent.length, 0);
  const cam = setup({ ...CF, cameras: { CAM1: false } });
  assert.equal(await cam.faces.clip("v1", "CAM1", [HIT]), null);
  assert.equal(cam.faces.eufy("v1", "CAM1", "Alpha"), null);
  assert.equal(cam.sent.length, 0);
  const noCf = setup({ enabled: true });
  assert.equal(await noCf.faces.clip("v1", "CAM1", [HIT]), null, "no CompreFace set up: nothing sent");
  assert.deepEqual(noCf.faces.eufy("v1", "CAM1", "Alpha").map((p) => p.name), ["Alpha"], "Eufy's own name still works");
});

test("privacy: a face crop goes with its clip", async () => {
  const s = setup(CF);
  await s.faces.clip("v1", "CAM1", [HIT]);
  assert.ok(fs.existsSync(s.store.file("v1-0002-1-person-face", "jpg")));
  s.store.removeClip("v1-0002-1");
  assert.deepEqual(fs.readdirSync(s.dir), [], "clip, its frame and its face crop - all gone");
  // and when the clip went by age: the next prune takes its frames and crops
  const t = setup(CF);
  await t.faces.clip("v1", "CAM1", [HIT]);
  fs.unlinkSync(t.store.file("v1-0002-1"));
  t.store.prune();
  assert.deepEqual(fs.readdirSync(t.dir), []);
});

test("teach_face: the subject is made, then the visit's crop added to it", async () => {
  const s = setup(CF);
  await s.faces.clip("v1", "CAM1", [HIT]);
  s.sent.length = 0;
  const r = await s.faces.teach("v1", " Gamma ", [HIT]);
  assert.equal(r.subject, "Gamma");
  assert.match(s.sent[0].url, /\/api\/v1\/recognition\/subjects$/);
  assert.equal(JSON.parse(s.sent[0].opts.body).subject, "Gamma");
  assert.match(s.sent[1].url, /\/api\/v1\/recognition\/faces\?subject=Gamma$/);
  await assert.rejects(setup({ enabled: true }).faces.teach("v1", "X", [HIT]), /no face engine/);
});
