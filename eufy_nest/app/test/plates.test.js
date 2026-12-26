"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { normalise, aggregate, textBoxes, plateLike, decodePlate, ALPHABET } = require("../src/plates");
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

test("text boxes from the detector's map, and only plate-shaped ones count", () => {
  const w = 64, h = 32, prob = new Float32Array(w * h);
  for (let y = 12; y < 18; y++) for (let x = 10; x < 40; x++) prob[y * w + x] = 0.9;  // a wide text line
  for (let y = 2; y < 9; y++) for (let x = 50; x < 54; x++) prob[y * w + x] = 0.9;    // a tall blob
  const boxes = textBoxes(prob, w, h);
  assert.equal(boxes.length, 2);
  assert.deepEqual(boxes.filter(plateLike).length, 1, "the wide one is a plate shape, the tall one isn't");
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
  assert.deepEqual(visits.view(v).cars, [{ plate: "AB12345", conf: 0.9, sn: "A" }]);
  visits.stop();
});
