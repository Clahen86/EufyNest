"use strict";
const test = require("node:test");
const assert = require("node:assert");
const yx = require("../src/yolox");
const { Detector } = require("../src/detect");
const detectors = require("../src/detectors");

// a fake model output: all quiet, one cell (stride, gx, gy) set: offsets in the cell, log w/h, objectness, a class score
function output(set = []) {
  const d = new Float32Array(yx.CELLS * yx.ROW);
  for (const { stride, gx, gy, dx = 0.5, dy = 0.5, w, h, obj, cls, score } of set) {
    let base = 0;
    for (const st of yx.STRIDES) { const g = 416 / st; if (st === stride) break; base += g * g; }
    const i = base + gy * (416 / stride) + gx, r = i * yx.ROW;
    Object.assign(d, { [r]: dx, [r + 1]: dy, [r + 2]: Math.log(w / stride), [r + 3]: Math.log(h / stride), [r + 4]: obj, [r + 5 + cls]: score });
  }
  return d;
}

test("YOLOX: 52x52 + 26x26 + 13x13 = 3549 cells of 85 numbers", () => {
  assert.equal(yx.CELLS, 3549);
  assert.equal(yx.ROW, 85);
});

test("YOLOX input: BGR, raw 0-255, the frame top-left, grey 114 elsewhere", () => {
  const rgb = Buffer.alloc(416 * 234 * 3);
  rgb[0] = 10; rgb[1] = 20; rgb[2] = 30;  // (pixel 0: R G B)
  const t = yx.preprocess(rgb, 416, 234), P = 416 * 416;
  assert.deepEqual([t[0], t[P], t[2 * P]], [30, 20, 10], "B, G, R");
  assert.equal(t[300 * 416 + 5], 114, "below the frame: grey");
});

test("YOLOX decode: grid offset x stride, exp size, objectness x class; boxes 0..1 of the frame", () => {
  // stride 16, cell (10, 5): centre (168, 88); 64 wide, 96 high -> x 136..200, y 40..136
  const r = yx.decode(output([{ stride: 16, gx: 10, gy: 5, w: 64, h: 96, obj: 0.9, cls: 0, score: 0.8 }]), 416, 234);
  assert.equal(r.num, 1);
  assert.equal(r.classes[0], 0);
  assert.ok(Math.abs(r.scores[0] - 0.72) < 1e-6, "0.9 x 0.8");
  const [y0, x0, y1, x1] = r.boxes;
  assert.ok(Math.abs(x0 - 136 / 416) < 1e-3 && Math.abs(x1 - 200 / 416) < 1e-3);
  assert.ok(Math.abs(y0 - 40 / 234) < 1e-3 && Math.abs(y1 - 136 / 234) < 1e-3, "y of the frame's 234 rows");
});

test("YOLOX decode: under the score out, a class labels.js doesn't read never wins, one box per thing (NMS)", () => {
  const r = yx.decode(output([
    { stride: 8, gx: 3, gy: 3, w: 30, h: 60, obj: 0.5, cls: 0, score: 0.4 },     // 0.2: under 0.25
    { stride: 8, gx: 20, gy: 10, w: 40, h: 80, obj: 0.9, cls: 56, score: 0.99 }, // a chair: never
    { stride: 16, gx: 20, gy: 8, w: 60, h: 100, obj: 0.9, cls: 0, score: 0.9 },
    { stride: 32, gx: 10, gy: 4, dx: 0.25, dy: 0.25, w: 62, h: 98, obj: 0.9, cls: 0, score: 0.8 },  // the same person, another stride
  ]), 416, 234);
  assert.deepEqual(r.classes, [0], "one person, the chair never");
  assert.ok(Math.abs(r.scores[0] - 0.81) < 1e-6, "the surer of the two boxes on the same person");
});

test("each detector its own bands: YOLOX's person 0.47 counts, NanoDet's 0.47 doesn't (a still picture)", async () => {
  const frame = (model) => ({ model, num: 1, ms: 40, classes: [0], scores: [0.47], boxes: [0.2, 0.4, 0.9, 0.5] });
  for (const [model, n] of [["yolox", 1], ["nanodet", 0], [undefined, 0]]) {
    const d = new Detector({ busy: () => false, frames: async () => [Buffer.alloc(3)], infer: async () => frame(model) });
    const r = await d.detect("pic.jpg");
    assert.equal(r.labels.person ? 1 : 0, n, `${model}: person ${n ? "" : "not "}counted`);
  }
  assert.ok(detectors.profile("yolox").thresholds.person < detectors.profile("nanodet").thresholds.person);
  assert.equal(detectors.profile("yolox").thresholds.animal, 0.55);
  assert.equal(detectors.profile("yolox").thresholds.car, 0.55);
});

test("YOLOX's animals: 0.58 is an animal (NanoDet needs 0.65 - or two frames)", async () => {
  const frame = (model) => ({ model, num: 1, ms: 40, classes: [16], scores: [0.58], boxes: [0.6, 0.4, 0.8, 0.6] });
  for (const [model, n] of [["yolox", 1], ["nanodet", 0]]) {
    const d = new Detector({ busy: () => false, frames: async () => [Buffer.alloc(3)], infer: async () => frame(model) });
    const r = await d.detect("pic.jpg");
    assert.equal(r.labels.animal ? 1 : 0, n, model);
  }
});

test("the detector asked for and native threads go with every frame (a changed level needs no restart)", async () => {
  const d = new Detector({ busy: () => false, want: "yolox", threads: 2 });
  const sent = [];
  d.child = { send: (m) => { sent.push(m); setImmediate(() => d.wait.get(m.id)({ ok: true, model: "yolox", runtime: "native", num: 0, classes: [], scores: [], boxes: [] })); } };
  const lines = [];
  d.log = (l) => lines.push(l);
  d._start = async () => {};
  await d._infer1(Buffer.alloc(3));
  assert.equal(sent[0].detector, "yolox");
  assert.equal(sent[0].threads, 2);
  assert.equal(d.stats.model, "yolox");
  assert.match(lines[0], /YOLOX-tiny 416 \(native, 2 threads\)/);
});
