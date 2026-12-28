"use strict";
/**
 * NanoDet-Plus-m 416 (RangiLyu, Apache-2.0): the object detector since 0.24.0. Light (4.8 MB, ~90 ms a frame on one
 * thread) and far better than SSD MobileNet v1 on what the cameras see: people from above, half in the picture, at night.
 *
 * In: one 416x416 BGR picture, normalized - the frame is put in the top-left corner (letterbox), the rest black.
 * Out: [1, 3598, 112] - per anchor 80 class scores (sigmoid, COCO 0-79) and 4x8 distances (GFL: left, top, right, bottom,
 * each a softmax over 8 bins, times the stride). Anchors: strides 8/16/32/64 on grids of 52/26/13/7, centre gx*stride.
 * Here it becomes what labels.js reads: {classes, scores, boxes [ymin, xmin, ymax, xmax] 0..1 of the frame, num}.
 */
const S = 416;
const MEAN = [103.53, 116.28, 123.675], STD = [57.375, 57.12, 58.395];  // B, G, R
const STRIDES = [8, 16, 32, 64];
const NC = 80, REG = 8, ROW = NC + 4 * REG;
const NMS_IOU = 0.45, MAX_OUT = 100;

let grid = null;
function anchors() {
  if (grid) return grid;
  const g = [];
  for (const st of STRIDES) { const n = Math.ceil(S / st); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) g.push(x * st, y * st, st); }
  grid = Float32Array.from(g);
  return grid;
}

/** The frame's scale in the model's square: the whole frame fits, the longer side 416. */
const scaleOf = (w, h) => Math.min(S / w, S / h);

/**
 * An RGB frame (w x h) -> the model's input: 3x416x416 float, BGR, normalized; the frame top-left (scaled when it isn't
 * already 416 on its longer side - nearest pixel, ffmpeg gives it the right size), black below/right.
 */
function preprocess(rgb, w, h) {
  const t = new Float32Array(3 * S * S), P = S * S;
  for (let c = 0; c < 3; c++) t.fill((0 - MEAN[c]) / STD[c], c * P, (c + 1) * P);
  const k = scaleOf(w, h), cw = Math.min(S, Math.round(w * k)), ch = Math.min(S, Math.round(h * k));
  for (let y = 0; y < ch; y++) {
    const sy = Math.min(h - 1, Math.floor(y / k));
    for (let x = 0; x < cw; x++) {
      const sx = Math.min(w - 1, Math.floor(x / k)), i = (sy * w + sx) * 3, o = y * S + x;
      t[o] = (rgb[i + 2] - MEAN[0]) / STD[0];          // B
      t[P + o] = (rgb[i + 1] - MEAN[1]) / STD[1];      // G
      t[2 * P + o] = (rgb[i] - MEAN[2]) / STD[2];      // R
    }
  }
  return t;
}

// the expected distance of one side: softmax over its 8 bins
function dist(d, o) {
  let mx = -Infinity;
  for (let j = 0; j < REG; j++) if (d[o + j] > mx) mx = d[o + j];
  let s = 0, e = 0;
  for (let j = 0; j < REG; j++) { const x = Math.exp(d[o + j] - mx); s += x; e += x * j; }
  return e / s;
}

function iou(a, b) {
  const ix = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1])), iy = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const i = ix * iy, u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i;
  return u > 0 ? i / u : 0;
}

/**
 * The model's output (Float32Array [3598 x 112]) for a frame of w x h -> {classes (COCO 0-79), scores, boxes, num}, the
 * best first. Each anchor gives its best class at or over minScore; boxes of the same class overlapping >= 0.45 are one.
 */
function decode(out, w, h, minScore = 0.3) {
  const g = anchors(), n = g.length / 3, k = scaleOf(w, h), cw = w * k, ch = h * k;
  const cand = [];
  for (let i = 0; i < n; i++) {
    const o = i * ROW;
    let best = -1, sc = minScore;
    for (let c = 0; c < NC; c++) if (out[o + c] >= sc) { sc = out[o + c]; best = c; }
    if (best < 0) continue;
    const cx = g[3 * i], cy = g[3 * i + 1], st = g[3 * i + 2], r = o + NC;
    const x0 = cx - dist(out, r) * st, y0 = cy - dist(out, r + REG) * st, x1 = cx + dist(out, r + 2 * REG) * st, y1 = cy + dist(out, r + 3 * REG) * st;
    const c01 = (v, m) => Math.max(0, Math.min(1, v / m));
    cand.push({ cls: best, score: sc, box: [c01(y0, ch), c01(x0, cw), c01(y1, ch), c01(x1, cw)] });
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

module.exports = { S, ROW, STRIDES, anchors, preprocess, decode, scaleOf };
