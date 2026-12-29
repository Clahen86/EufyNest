"use strict";
/**
 * SigLIP2 person re-ID's input (occurra/person_reid_siglip2_naflex_512d, NaFlex): a person crop at its own aspect ratio,
 * scaled so it fills at most 256 patches of 16 px, bilinear, mean/std 0.5, cut into patches (rows, then columns; each
 * patch 16x16 pixels, RGB last) and padded to 256. -> pixel_values (B,256,768), pixel_attention_mask (B,256),
 * spatial_shapes (B,2). The model's own card: crops beyond 5:1 are brought to 5:1 first.
 */
const PATCH = 16, MAX_PATCHES = 256, DIM = PATCH * PATCH * 3;
const MODEL_ID = "siglip2_reid_int8";

/** The size a h x w crop is scaled to: the largest scale whose patch grid fits (Hugging Face's NaFlex search). -> [h, w] */
function naflexSize(h, w, patch = PATCH, max = MAX_PATCHES) {
  if (h > 5 * w) w = h / 5; else if (w > 5 * h) h = w / 5;
  const side = (scale, n) => Math.max(patch, Math.ceil((n * scale) / patch) * patch);
  let lo = 1e-6, hi = 100;
  while (hi - lo >= 1e-5) {
    const s = (lo + hi) / 2;
    if ((side(s, h) / patch) * (side(s, w) / patch) <= max) lo = s; else hi = s;
  }
  return [side(lo, h), side(lo, w)];
}

/** Bilinear resize of RGB bytes, antialiased when shrinking (as PIL's BILINEAR) -> Float32Array RGB 0..255. */
function resize(rgb, w, h, tw, th) {
  const pass = (n, tn) => {
    const scale = n / tn, ss = Math.max(scale, 1), support = ss;
    return Array.from({ length: tn }, (_v, i) => {
      const c = (i + 0.5) * scale;
      const a = Math.max(0, Math.floor(c - support)), b = Math.min(n, Math.ceil(c + support));
      const ws = [];
      let sum = 0;
      for (let j = a; j < b; j++) { const t = Math.max(0, 1 - Math.abs((j + 0.5 - c) / ss)); ws.push(t); sum += t; }
      return { a, ws: ws.map((t) => t / (sum || 1)) };
    });
  };
  const xs = pass(w, tw), ys = pass(h, th);
  const mid = new Float32Array(h * tw * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < tw; x++) {
    const { a, ws } = xs[x];
    for (let c = 0; c < 3; c++) { let s = 0; for (let k = 0; k < ws.length; k++) s += ws[k] * rgb[(y * w + a + k) * 3 + c]; mid[(y * tw + x) * 3 + c] = s; }
  }
  const out = new Float32Array(th * tw * 3);
  for (let y = 0; y < th; y++) {
    const { a, ws } = ys[y];
    for (let x = 0; x < tw; x++) for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let k = 0; k < ws.length; k++) s += ws[k] * mid[((a + k) * tw + x) * 3 + c];
      out[(y * tw + x) * 3 + c] = s;
    }
  }
  return out;
}

/** One crop {rgb, w, h} -> its patches into `values` (offset in floats), its mask and grid. */
function patches({ rgb, w, h }, values, mask, at) {
  const [th, tw] = naflexSize(h, w);
  const img = resize(rgb, w, h, tw, th);
  const rows = th / PATCH, cols = tw / PATCH;
  for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
    const base = at.v + (r * cols + q) * DIM;
    for (let py = 0; py < PATCH; py++) for (let px = 0; px < PATCH; px++) for (let c = 0; c < 3; c++) {
      values[base + (py * PATCH + px) * 3 + c] = (img[((r * PATCH + py) * tw + q * PATCH + px) * 3 + c] / 255 - 0.5) / 0.5;
    }
  }
  for (let i = 0; i < rows * cols; i++) mask[at.m + i] = 1n;
  return [rows, cols];
}

/** Crops [{rgb, w, h}] -> the model's three input tensors. */
function inputs(ort, crops) {
  const B = crops.length;
  const values = new Float32Array(B * MAX_PATCHES * DIM), mask = new BigInt64Array(B * MAX_PATCHES), shapes = new BigInt64Array(B * 2);
  crops.forEach((c, i) => {
    const [r, q] = patches(c, values, mask, { v: i * MAX_PATCHES * DIM, m: i * MAX_PATCHES });
    shapes[2 * i] = BigInt(r); shapes[2 * i + 1] = BigInt(q);
  });
  return { pixel_values: new ort.Tensor("float32", values, [B, MAX_PATCHES, DIM]),
           pixel_attention_mask: new ort.Tensor("int64", mask, [B, MAX_PATCHES]),
           spatial_shapes: new ort.Tensor("int64", shapes, [B, 2]) };
}

/** A binary PPM (ffmpeg's -f image2pipe -c:v ppm) -> {rgb, w, h} | null. */
function parsePpm(buf) {
  if (!buf || buf.length < 16 || buf[0] !== 0x50 || buf[1] !== 0x36) return null;
  let p = 2;
  const nums = [];
  while (nums.length < 3 && p < buf.length) {
    while (p < buf.length && /\s/.test(String.fromCharCode(buf[p]))) p++;
    if (buf[p] === 0x23) { while (p < buf.length && buf[p] !== 0x0a) p++; continue; }  // (a comment)
    let s = "";
    while (p < buf.length && /\d/.test(String.fromCharCode(buf[p]))) s += String.fromCharCode(buf[p++]);
    if (!s) return null;
    nums.push(Number(s));
  }
  p++;  // (the one whitespace before the pixels)
  const [w, h, max] = nums;
  if (!w || !h || max !== 255 || buf.length - p < w * h * 3) return null;
  return { rgb: buf.subarray(p, p + w * h * 3), w, h };
}

module.exports = { naflexSize, resize, inputs, parsePpm, PATCH, MAX_PATCHES, DIM, MODEL_ID };
