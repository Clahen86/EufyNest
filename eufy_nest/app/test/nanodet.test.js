"use strict";
const test = require("node:test");
const assert = require("node:assert");
const nd = require("../src/nanodet");

// a fake model output: everything quiet, one anchor set to a class with given distances (in bins, before x stride)
function output(set = []) {
  const n = nd.anchors().length / 3, d = new Float32Array(n * nd.ROW);
  for (const { i, cls, score, sides } of set) {
    d[i * nd.ROW + cls] = score;
    // one bin very sure per side: its expected distance is that bin
    sides.forEach((bin, s) => { for (let j = 0; j < 8; j++) d[i * nd.ROW + 80 + s * 8 + j] = j === bin ? 30 : 0; });
  }
  return d;
}
// the anchor at grid (gx, gy) of a stride
function anchor(stride, gx, gy) {
  let base = 0;
  for (const st of nd.STRIDES) { const g = Math.ceil(416 / st); if (st === stride) return base + gy * g + gx; base += g * g; }
  throw new Error("stride");
}

test("the anchors: 52x52 + 26x26 + 13x13 + 7x7 = 3598, centred at grid x stride", () => {
  const g = nd.anchors();
  assert.equal(g.length / 3, 3598);
  const i = anchor(16, 3, 2);
  assert.deepEqual([g[3 * i], g[3 * i + 1], g[3 * i + 2]], [48, 32, 16]);
});

test("decode: distances x stride round the anchor, boxes 0..1 of the frame inside the letterbox", () => {
  // stride 16 at (10, 5): centre (160, 80); left 2, top 3, right 4, bottom 5 bins -> x 128..224, y 32..160
  const r = nd.decode(output([{ i: anchor(16, 10, 5), cls: 0, score: 0.9, sides: [2, 3, 4, 5] }]), 416, 234);
  assert.equal(r.num, 1);
  assert.equal(r.classes[0], 0);
  const [y0, x0, y1, x1] = r.boxes;
  assert.ok(Math.abs(x0 - 128 / 416) < 1e-3 && Math.abs(x1 - 224 / 416) < 1e-3);
  assert.ok(Math.abs(y0 - 32 / 234) < 1e-3 && Math.abs(y1 - 160 / 234) < 1e-3, "y is of the frame's 234 rows, not the 416 square");
});

test("decode: under the score left out; the same thing twice is one box (NMS per class), another class stays", () => {
  const sides = [3, 3, 3, 3];
  const r = nd.decode(output([
    { i: anchor(8, 20, 10), cls: 0, score: 0.9, sides },
    { i: anchor(8, 21, 10), cls: 0, score: 0.8, sides },   // 8 px over: the same person
    { i: anchor(8, 21, 10) + 0, cls: 2, score: 0.2, sides },
    { i: anchor(8, 40, 20), cls: 2, score: 0.7, sides },   // a car elsewhere
    { i: anchor(8, 5, 5), cls: 16, score: 0.1, sides },    // too unsure
  ]), 416, 234);
  assert.deepEqual(r.classes, [0, 2]);
  assert.deepEqual(r.scores.map((x) => Math.round(x * 10) / 10), [0.9, 0.7]);
});

test("preprocess: BGR, normalized, the frame top-left and black below it", () => {
  const w = 416, h = 234, rgb = Buffer.alloc(w * h * 3);
  rgb[0] = 255; rgb[1] = 0; rgb[2] = 0;  // top-left pixel red
  const t = nd.preprocess(rgb, w, h), P = 416 * 416;
  assert.ok(Math.abs(t[2 * P] - (255 - 123.675) / 58.395) < 1e-4, "red goes in the third channel");
  assert.ok(Math.abs(t[0] - (0 - 103.53) / 57.375) < 1e-4);
  assert.equal(t.length, 3 * P);
  assert.ok(Math.abs(t[300 * 416] - (0 - 103.53) / 57.375) < 1e-4, "row 300: padding");
  // a bigger frame is scaled down to fit
  const big = nd.preprocess(Buffer.alloc(832 * 468 * 3, 255), 832, 468);
  assert.ok(Math.abs(big[233 * 416 + 415] - (255 - 103.53) / 57.375) < 1e-4);
  assert.ok(Math.abs(big[234 * 416] - (0 - 103.53) / 57.375) < 1e-4);
});
