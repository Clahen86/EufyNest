"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { normalise, aggregate, yoloInput, yoloBoxes, watermark, inStampCorner, decodePlate, ALPHABET, YOLO } = require("../src/plates");
const { Visits } = require("../src/visits");
const { Pipeline } = require("../src/pipeline");

test("normalise: no spaces, upper case, letters and digits only", () => {
  assert.equal(normalise(" ab 12-345 "), "AB12345");
  assert.equal(normalise(null), "");
});

test("aggregate: the most common read across frames, its confidence lowered when frames disagree", () => {
  const a = aggregate([{ text: "AB12345", conf: 0.9 }, { text: "ab 12345", conf: 0.8 }, { text: "AB12346", conf: 0.95 }]);
  assert.equal(a.plate, "AB12345");
  assert.equal(a.count, 2);
  assert.equal(a.of, 3);
  assert.equal(a.conf, 0.6, "0.9 x 2/3");
  assert.equal(aggregate([{ text: "AB1", conf: 0.99 }, { text: "AB12345", conf: 0.3 }]), null, "too short, or too unsure");
  assert.equal(aggregate([]), null);
});

test("the reader's output: the most likely character per slot, padding dropped", () => {
  const slots = 10, chars = ALPHABET.length, p = new Float32Array(slots * chars);
  "AB12345___".split("").forEach((ch, s) => { p[s * chars + ALPHABET.indexOf(ch)] = ch === "_" ? 0.99 : 0.9; });
  assert.deepEqual(decodePlate(p), { text: "AB12345", conf: 0.9 });
});

test("the plate detector: the car crop letterboxed into 384, its boxes back in the crop's pixels", () => {
  const w = 640, h = 384, rgb = new Uint8Array(w * h * 3).fill(255);
  const { input, k } = yoloInput(rgb, w, h);
  assert.equal(k, 0.6);
  assert.ok(Math.abs(input[0] - 1) < 1e-6, "the picture, 0..1");
  assert.ok(Math.abs(input[YOLO * (YOLO - 1)] - 114 / 255) < 1e-6, "grey below it (384 x 230 used)");
  // end-to-end rows [batch, x0, y0, x1, y1, class, score]: a plate, one too unsure, one too small
  const rows = [[0, 60, 120, 120, 135, 0, 0.8], [0, 10, 10, 60, 25, 0, 0.2], [0, 200, 200, 203, 201, 0, 0.9]];
  const boxes = yoloBoxes(Float32Array.from(rows.flat()), 3, 7, k, w, h);
  assert.deepEqual(boxes, [[100, 200, 100, 25]]);
});

test("Eufy's watermark and time stamp are never a plate", () => {
  for (const t of ["SECURITY", "eufy", "ECURITY", "SECURIT", "SECUR1T", "SECJR1T", "SECUR1TY"]) assert.ok(watermark(t), t);
  for (const t of ["AB12345", "CD48213", "SEC123", "XY99999"]) assert.ok(!watermark(t), t);
  assert.ok(inStampCorner([0.02, 0.01, 0.2, 0.07]), "the logo, top left");
  assert.ok(inStampCorner([0.7, 0.01, 0.98, 0.06]), "the time, top right");
  assert.ok(!inStampCorner([0.4, 0.6, 0.55, 0.66]), "a plate on a car");
  assert.equal(aggregate([{ text: "SECURITY", conf: 0.95 }, { text: "SECURITY", conf: 0.9 }]), null);
});

test("plates off by default; on, a car's plate is read and joins the visit (memory only)", async () => {
  const bridge = new EventEmitter(); bridge.snapshotFile = () => null;
  const visits = new Visits({ info: () => ({ name: "Drive" }) });
  let asked = 0;
  const detector = {
    detect: async () => ({ labels: { car: { frame: 3, box: [0.4, 0.1, 0.9, 0.6], area: 0.2, score: 0.8 } }, ms: 10 }),
    saveFrame: async () => false,
    readPlates: async () => { asked += 1; return [{ text: "AB12345", conf: 0.9 }, { text: "AB12345", conf: 0.85 }]; },
  };
  const queue = Object.assign(new EventEmitter(), { add() {} });
  const p = new Pipeline({ bridge, visits, queue, store: null, detector });
  const v = visits.event({ sn: "A", kind: "motion", state: true, at: 1 });
  await p._detect({ id: "c1", sn: "A", visit: v.id }, "c1.mp4");
  assert.equal(asked, 0, "off by default: no plate read");
  p.plates = true;
  await p._detect({ id: "c2", sn: "A", visit: v.id }, "c2.mp4");
  assert.equal(asked, 1);
  assert.deepEqual(visits.view(v).cars, [{ plate: "AB12345", conf: 0.9, sn: "A", colour: null }]);
  visits.stop();
});

// ---- 0.15.0: better plates ----
const P = require("../src/plates");

test("a Danish plate is fitted to its format (2 letters + 5 digits): O/0, I/1, B/8 by position", () => {
  assert.equal(P.fitCountry("A8I2345", "DK"), "AB12345");
  assert.equal(P.fitCountry("0B12345", "DK"), "OB12345");
  assert.equal(P.fitCountry("AB1Z3O5", "DK"), "AB12305");
  assert.equal(P.fitCountry("AB123", "DK"), "AB123", "another length: left as it is");
  assert.equal(P.fitCountry("A8I2345", "FR"), "A8I2345", "a country without a fixed format: unchanged");
});

test("reads vote letter by letter, then the country fix; a read one letter off a saved plate snaps to it", () => {
  const r = P.aggregate([{ text: "AB 12345", conf: 0.8 }, { text: "AB12846", conf: 0.7 }, { text: "A812345", conf: 0.9 }, { text: "AB12345", conf: 0.6 }], 4, 10, "DK");
  assert.equal(r.plate, "AB12345");
  assert.equal(r.of, 4);
  assert.equal(P.snapToSaved("AB12346", ["AB 12345", "CD 99999"]), "AB12345");
  assert.equal(P.snapToSaved("AB12399", ["AB12345"]), "AB12399", "two letters off: not snapped");
  assert.equal(P.snapToSaved("AB12346", ["AB12345", "AB12347"]), "AB12346", "close to two saved ones: not guessed");
});

test("the car's colour from its pixels", () => {
  const { colourName } = require("../src/detect");
  const px = (r, g, b) => Buffer.from(Array.from({ length: 32 }, () => [r, g, b]).flat());
  assert.equal(colourName(px(240, 240, 238)), "white");
  assert.equal(colourName(px(20, 22, 25)), "black");
  assert.equal(colourName(px(120, 122, 125)), "grey");
  assert.equal(colourName(px(200, 30, 30)), "red");
  assert.equal(colourName(px(30, 60, 190)), "blue");
});

test("a saved car's remembered misread (alias) counts as that car", () => {
  assert.equal(P.snapToSaved("AB12G45", ["AB12C45"], { AB12G45: "AB12C45" }), "AB12C45");
  assert.equal(P.snapToSaved("AB12G46", ["AB12C45"], { AB12G45: "AB12C45" }), "AB12G46", "two letters off and no alias: not that car");
});

test("an unknown plate's text never goes into visits.json; a saved car's does", async () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "en-vp-")), "visits.json");
  const v = new Visits({ file });
  v.keepPlate = (p) => p === "AB12C45";
  const x = v.event({ sn: "A", kind: "motion", state: true, at: Date.now() });
  v.plate(x.id, "A", { plate: "AB12C45", conf: 0.9 });
  const y = v.event({ sn: "A", kind: "motion", state: true, at: Date.now() + 200e3 });
  v.plate(y.id, "A", { plate: "ZZ99999", conf: 0.9 });
  await new Promise((r) => setTimeout(r, 1200));
  const saved = fs.readFileSync(file, "utf8");
  assert.ok(saved.includes("AB12C45"));
  assert.ok(!saved.includes("ZZ99999"), "the unknown one stays in memory only");
  assert.equal(v.view(v.recent[0]).cars[0].plate, "ZZ99999", "(still shown while the app runs)");
  v.stop();
});
