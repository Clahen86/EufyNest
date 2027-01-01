"use strict";
/**
 * Small, cheap picture helpers on raw RGB bytes (pure JS, no ffmpeg): a dark crop made brighter before a model reads it,
 * a crop cut out and fitted (letterboxed, never stretched) into a model's input, and how much a whole picture changed
 * between two frames (the camera switching its view).
 */

// A crop darker than this (mean luma 0..255) is a night or IR picture: the face, plate and animal models miss in it.
// Daylight crops are 90-160; IR at night 25-70 (Eufy's grey IR picture with a lit face in the middle).
const DARK = 80;
const TARGET = 115;   // the mean a dark crop is lifted towards
const MAX_GAIN = 4;   // the contrast stretch never more than this (noise in a nearly black picture stays noise)
// Something in the crop already well lit (the IR-lit face or the reflecting plate, a lamp): left alone - a stretch and a
// gamma would only wash that out, and it is what the model reads
const LIT = 235;
const STEP = 4;       // every 4th pixel measured: as good as all of them on a crop, a quarter of the work

const luma = (r, g, b) => (r * 77 + g * 150 + b * 29) >> 8;

/**
 * Mean brightness and contrast of an RGB crop: {mean, lo, hi} (lo/hi: the 1st and 99th percentile of luma). Pure black
 * pixels are left out - the letterbox padding round a fitted crop is black, and would make every crop look dark.
 */
function lightStats(rgb) {
  const hist = new Uint32Array(256);
  let n = 0, sum = 0;
  for (let i = 0; i + 2 < rgb.length; i += 3 * STEP) {
    const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
    if (!r && !g && !b) continue;
    const y = luma(r, g, b);
    hist[y] += 1; sum += y; n += 1;
  }
  if (!n) return { mean: 0, lo: 0, hi: 0, n: 0 };
  const at = (share) => { let c = 0; for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= share * n) return v; } return 255; };
  return { mean: sum / n, lo: at(0.01), hi: at(0.99), n };
}

/**
 * A dark crop made brighter (night, IR): a histogram stretch (1st..99th percentile to 0..255, at most MAX_GAIN), then a
 * gamma that lifts the mean towards TARGET. -> a new Buffer, or the SAME buffer untouched when the crop isn't dark or
 * something in it is already lit (a bright picture is never changed - the prints learnt from daylight stay alike). Black stays black (the padding).
 */
function brighten(rgb, { dark = DARK } = {}) {
  if (!rgb || rgb.length < 3) return rgb;
  const s = lightStats(rgb);
  if (!s.n || s.mean >= dark || s.hi >= LIT) return rgb;
  // (a nearly flat crop: the stretch's bottom moved down, so its gain stays at most MAX_GAIN and it never turns black)
  const span = Math.max(255 / MAX_GAIN, s.hi - s.lo), lo = Math.min(s.lo, Math.max(0, s.hi - span));
  const stretched = Math.max(1, Math.min(254, ((s.mean - lo) / span) * 255));
  // gamma < 1 lifts the dark; never more than 1/0.4 (washed out), never darkening
  const gamma = Math.max(0.4, Math.min(1, Math.log(TARGET / 255) / Math.log(stretched / 255)));
  const lut = new Uint8Array(256);
  for (let v = 1; v < 256; v++) lut[v] = Math.round(255 * Math.pow(Math.max(0, Math.min(1, (v - lo) / span)), gamma));
  const out = Buffer.allocUnsafe(rgb.length);
  for (let i = 0; i < rgb.length; i++) out[i] = lut[rgb[i]];
  return out;
}

/**
 * A box of an RGB picture (w x h; box [y0, x0, y1, x1] 0..1) cut out and fitted into W x H keeping its shape (bilinear,
 * the rest `pad`), centred. -> {rgb, k, ox, oy, cx, cy, cw, ch} (k: crop pixels -> output pixels; ox/oy: the padding
 * before it; cx..ch: the crop in the picture's pixels) - so a box found in the output maps back (unfit).
 */
function cropFit(rgb, w, h, box, W, H, pad = 114) {
  const cx = Math.max(0, Math.floor(box[1] * w)), cy = Math.max(0, Math.floor(box[0] * h));
  const cw = Math.max(1, Math.min(w, Math.ceil(box[3] * w)) - cx), ch = Math.max(1, Math.min(h, Math.ceil(box[2] * h)) - cy);
  const k = Math.min(W / cw, H / ch), nw = Math.max(1, Math.round(cw * k)), nh = Math.max(1, Math.round(ch * k));
  const ox = Math.floor((W - nw) / 2), oy = Math.floor((H - nh) / 2);
  const out = Buffer.alloc(W * H * 3, pad);
  for (let y = 0; y < nh; y++) {
    const py = cy + ((y + 0.5) / nh) * ch - 0.5;
    const y0 = Math.max(0, Math.min(h - 1, Math.floor(py))), y1 = Math.min(h - 1, y0 + 1), fy = Math.max(0, Math.min(1, py - y0));
    for (let x = 0; x < nw; x++) {
      const px = cx + ((x + 0.5) / nw) * cw - 0.5;
      const x0 = Math.max(0, Math.min(w - 1, Math.floor(px))), x1 = Math.min(w - 1, x0 + 1), fx = Math.max(0, Math.min(1, px - x0));
      const o = 3 * ((oy + y) * W + ox + x);
      for (let c = 0; c < 3; c++) {
        out[o + c] = Math.round(rgb[3 * (y0 * w + x0) + c] * (1 - fx) * (1 - fy) + rgb[3 * (y0 * w + x1) + c] * fx * (1 - fy)
          + rgb[3 * (y1 * w + x0) + c] * (1 - fx) * fy + rgb[3 * (y1 * w + x1) + c] * fx * fy);
      }
    }
  }
  return { rgb: out, k, ox, oy, cx, cy, cw, ch, nw, nh };
}

/**
 * A box found in cropFit's output ([y0, x0, y1, x1] 0..1 of W x H) back in the whole picture (0..1 of w x h); null when
 * its middle lies in the padding (nothing there to find).
 */
function unfit(b, fit, w, h, W, H) {
  const my = ((b[0] + b[2]) / 2) * H, mx = ((b[1] + b[3]) / 2) * W;
  if (mx < fit.ox || mx > fit.ox + fit.nw || my < fit.oy || my > fit.oy + fit.nh) return null;
  const back = (v, size, o, c, full) => Math.max(0, Math.min(1, (c + (v * size - o) / fit.k) / full));
  return [back(b[0], H, fit.oy, fit.cy, h), back(b[1], W, fit.ox, fit.cx, w), back(b[2], H, fit.oy, fit.cy, h), back(b[3], W, fit.ox, fit.cx, w)];
}

/** RGB pixels (w x h) padded into W x H at the top left (`pad` round them) - the crop's own shape kept. */
function padTo(rgb, w, h, W, H, pad = 114) {
  const out = Buffer.alloc(W * H * 3, pad);
  for (let y = 0; y < Math.min(h, H); y++) out.set(rgb.subarray(3 * y * w, 3 * (y * w + Math.min(w, W))), 3 * y * W);
  return out;
}

/**
 * How much of the picture changed between two frames of the same size: the share of (sampled) pixels whose luma moved by
 * more than 40. A person walking changes a part of it; the camera switching its view (close to wide) changes nearly all.
 * -> 0..1 (0 when the frames can't be compared)
 */
function frameChange(a, b) {
  if (!a || !b || a.length !== b.length || a.length < 3 * 64) return 0;
  let n = 0, moved = 0;
  for (let i = 0; i + 2 < a.length; i += 3 * 7) {
    n += 1;
    if (Math.abs(luma(a[i], a[i + 1], a[i + 2]) - luma(b[i], b[i + 1], b[i + 2])) > 40) moved += 1;
  }
  return n ? moved / n : 0;
}

/**
 * A night (IR) picture: Eufy's infrared picture is grey - its colour saturation (max - min of R, G, B, sampled) about 0
 * everywhere; a colour picture, even a dim one, has some. -> true | false (null: too small to tell)
 */
const IR_SAT = 6;
function isIR(rgb) {
  if (!rgb || rgb.length < 3 * 64) return null;
  let n = 0, sum = 0;
  for (let i = 0; i + 2 < rgb.length; i += 3 * 11) {
    const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
    sum += Math.max(r, g, b) - Math.min(r, g, b); n += 1;
  }
  return n ? sum / n < IR_SAT : null;
}

/**
 * Where something moved between two frames of the same size (w x h): a coarse grid (cells of CELL px) whose cells changed
 * (a third of their sampled pixels moved by more than 30 in luma), joined into regions -> [{box [y0, x0, y1, x1] 0..1,
 * area}], largest first. For a small animal NanoDet gave no box for (the household's dog at the feet, in the dark).
 */
const CELL = 13;
function movingBoxes(a, b, w, h) {
  if (!a || !b || a.length !== b.length || a.length !== w * h * 3) return [];
  const gw = Math.floor(w / CELL), gh = Math.floor(h / CELL);
  const on = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    let n = 0, moved = 0;
    for (let y = gy * CELL; y < (gy + 1) * CELL; y += 3) for (let x = gx * CELL; x < (gx + 1) * CELL; x += 3) {
      const i = 3 * (y * w + x);
      n += 1;
      if (Math.abs(luma(a[i], a[i + 1], a[i + 2]) - luma(b[i], b[i + 1], b[i + 2])) > 30) moved += 1;
    }
    on[gy * gw + gx] = moved >= n / 3 ? 1 : 0;
  }
  const seen = new Uint8Array(gw * gh), out = [];
  for (let s0 = 0; s0 < on.length; s0++) {
    if (!on[s0] || seen[s0]) continue;
    let y0 = gh, x0 = gw, y1 = 0, x1 = 0;
    const stack = [s0];
    seen[s0] = 1;
    while (stack.length) {
      const c = stack.pop(), cy = Math.floor(c / gw), cx = c % gw;
      y0 = Math.min(y0, cy); x0 = Math.min(x0, cx); y1 = Math.max(y1, cy); x1 = Math.max(x1, cx);
      for (const [dy, dx] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ny = cy + dy, nx = cx + dx, k = ny * gw + nx;
        if (ny >= 0 && ny < gh && nx >= 0 && nx < gw && on[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
      }
    }
    const box = [y0 / gh, x0 / gw, (y1 + 1) / gh, (x1 + 1) / gw];
    out.push({ box, area: (box[2] - box[0]) * (box[3] - box[1]) });
  }
  return out.sort((p, q) => q.area - p.area);
}

/**
 * The mean colour [r, g, b] of a box's middle (its body, away from windows, wheels and the road - as detect's colourOf) in
 * a small frame `rgb` (w x h, rgb24). -> null without a frame or a box inside it.
 */
function meanColour(rgb, w, h, box) {
  if (!rgb || !box || rgb.length < w * h * 3) return null;
  const [y0, x0, y1, x1] = box;
  const ax = Math.max(0, Math.floor((x0 + (x1 - x0) * 0.2) * w)), bx = Math.min(w, Math.ceil((x0 + (x1 - x0) * 0.8) * w));
  const ay = Math.max(0, Math.floor((y0 + (y1 - y0) * 0.45) * h)), by = Math.min(h, Math.ceil((y0 + (y1 - y0) * 0.75) * h));
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = ay; y < by; y += 2) for (let x = ax; x < bx; x += 2) { const k = (y * w + x) * 3; r += rgb[k]; g += rgb[k + 1]; b += rgb[k + 2]; n += 1; }
  return n ? [r / n, g / n, b / n] : null;
}

module.exports = { meanColour, movingBoxes, isIR, IR_SAT, lightStats, brighten, cropFit, unfit, padTo, frameChange, DARK };
