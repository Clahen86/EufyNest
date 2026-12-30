"use strict";
/**
 * YOLOX-tiny 416 (Megvii, Apache-2.0; the official release's yolox_tiny.onnx, fp32): the object detector on Normal and Høj
 * since 0.28.0, where native onnxruntime runs it (~40 ms a frame on 2 threads of an x64 core; ~300 ms on WebAssembly, so it
 * is never used there). On the household's own clips it found more of the people (84 % of the frames with a person against
 * NanoDet's 78 %, both without a false person) and the dog more often.
 *
 * In: one 416x416 BGR picture, raw 0-255 (no normalisation) - the frame top-left (letterbox), the rest grey (114).
 * Out: [1, 3549, 85] - per grid cell of strides 8/16/32 (52x52, 26x26, 13x13): x, y (offsets in the cell), log w, log h
 * (times the stride), objectness, 80 class scores (COCO 0-79; all sigmoids already). A class's score = objectness x class.
 * Here it becomes what labels.js reads: {classes, scores, boxes [ymin, xmin, ymax, xmax] 0..1 of the frame, num}.
 * (The int8 versions lost people on native x86 - its u8s8 kernels saturate - so only the fp32 file is used.)
 */
const { CLASSES } = require("./labels");

const S = 416;
const STRIDES = [8, 16, 32];
const NC = 80, ROW = 5 + NC;
const PAD = 114;
const NMS_IOU = 0.45, MAX_OUT = 100;
// only the classes labels.js reads (as measured): a cell's best class among them, so a "chair" never hides a person
const KEEP = Object.keys(CLASSES).map(Number);

/** The frame's scale in the model's square: the whole frame fits, the longer side 416. */
const scaleOf = (w, h) => Math.min(S / w, S / h);

/** The number of grid cells (3549 at 416). */
const CELLS = STRIDES.reduce((n, st) => n + (S / st) ** 2, 0);

/**
 * An RGB frame (w x h) -> the model's input: 3x416x416 float, BGR, 0-255; the frame top-left (nearest pixel when it isn't
 * already 416 on its longer side), grey 114 below/right.
 */
function preprocess(rgb, w, h) {
  const P = S * S, t = new Float32Array(3 * P).fill(PAD);
  const k = scaleOf(w, h), cw = Math.min(S, Math.round(w * k)), ch = Math.min(S, Math.round(h * k));
  for (let y = 0; y < ch; y++) {
    const sy = Math.min(h - 1, Math.floor(y / k));
    for (let x = 0; x < cw; x++) {
      const sx = Math.min(w - 1, Math.floor(x / k)), i = (sy * w + sx) * 3, o = y * S + x;
      t[o] = rgb[i + 2];          // B
      t[P + o] = rgb[i + 1];      // G
      t[2 * P + o] = rgb[i];      // R
    }
  }
  return t;
}

function iou(a, b) {
  const ix = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1])), iy = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const i = ix * iy, u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i;
  return u > 0 ? i / u : 0;
}

/**
 * The model's output (Float32Array [3549 x 85]) for a frame of w x h -> {classes (COCO 0-79), scores, boxes, num}, the
 * best first. Each cell gives its best kept class at or over minScore; boxes of the same class overlapping >= 0.45 are one.
 */
function decode(out, w, h, minScore = 0.25) {
  const k = scaleOf(w, h), cw = w * k, ch = h * k;
  const c01 = (v, m) => Math.max(0, Math.min(1, v / m));
  const cand = [];
  let i = 0;
  for (const st of STRIDES) {
    const g = S / st;
    for (let gy = 0; gy < g; gy++) for (let gx = 0; gx < g; gx++, i++) {
      const r = i * ROW, obj = out[r + 4];
      if (!(obj >= minScore)) continue;
      let best = -1, sc = minScore;
      for (const c of KEEP) { const v = obj * out[r + 5 + c]; if (v >= sc) { sc = v; best = c; } }
      if (best < 0) continue;
      const cx = (out[r] + gx) * st, cy = (out[r + 1] + gy) * st, bw = Math.exp(out[r + 2]) * st, bh = Math.exp(out[r + 3]) * st;
      cand.push({ cls: best, score: sc, box: [c01(cy - bh / 2, ch), c01(cx - bw / 2, cw), c01(cy + bh / 2, ch), c01(cx + bw / 2, cw)] });
    }
  }
  cand.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const b of cand) {
    if (keep.length >= MAX_OUT) break;
    if (b.box[2] <= b.box[0] || b.box[3] <= b.box[1]) continue;
    if (!keep.some((x) => x.cls === b.cls && iou(x.box, b.box) >= NMS_IOU)) keep.push(b);
  }
  return { num: keep.length, classes: keep.map((x) => x.cls), scores: keep.map((x) => x.score), boxes: keep.flatMap((x) => x.box) };
}

module.exports = { S, ROW, STRIDES, CELLS, KEEP, preprocess, decode, scaleOf };
