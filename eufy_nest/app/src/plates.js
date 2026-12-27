"use strict";
/**
 * Number plates - off unless turned on. Only on visits where the detection found a car, on that car's best frame and the
 * frames next to it, at full size: PaddleOCR's text detector (PP-OCRv5 mobile, Apache-2.0) finds text in the car's box,
 * fast-plate-ocr (cct-s-v2-global, MIT) reads the plate-shaped ones. The reads of all frames are counted: the most
 * common one wins, with its confidence. A plate's text stays in memory - it is never written to disk or a log here.
 */
const DET_W = 640, DET_H = 384;          // the car's box, scaled for the text detector (multiples of 32)
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_";
const MIN_READ_CONF = 0.5;

/** "ab 12 345" -> "AB12345": no spaces, upper case, letters and digits only. */
function normalise(text) {
  return String(text || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// Each country's plate, letter by letter: L a letter, D a digit (only where the format is fixed and common)
const FORMATS = { DK: ["LLDDDDD"], NO: ["LLDDDDD"], SE: ["LLLDDD", "LLLDDL"], NL: [], GB: ["LLDDLLL"], DE: [] };
const TO_LETTER = { 0: "O", 1: "I", 2: "Z", 5: "S", 8: "B", 6: "G", 4: "A", 7: "T" };
const TO_DIGIT = { O: "0", Q: "0", D: "0", I: "1", L: "1", T: "1", Z: "2", S: "5", B: "8", G: "6", A: "4" };

/** A read fitted to the country's format (DK: 2 letters + 5 digits): O/0, I/1, B/8 … fixed by position. Else unchanged. */
function fitCountry(plate, country) {
  for (const f of FORMATS[String(country || "").toUpperCase()] || []) {
    if (plate.length !== f.length) continue;
    let out = "";
    for (let i = 0; i < f.length; i++) {
      const c = plate[i];
      if (f[i] === "L") out += /[A-Z]/.test(c) ? c : (TO_LETTER[c] || "?");
      else out += /[0-9]/.test(c) ? c : (TO_DIGIT[c] || "?");
    }
    if (!out.includes("?")) return out;
  }
  return plate;
}

/**
 * Reads from all frames -> {plate, conf, count, of} | null. Reads of the same length vote letter by letter (the most common
 * character at each place wins), then the plate is fitted to the country's format; else the most common whole read wins.
 */
function aggregate(reads, minLen = 4, maxLen = 10, country = null) {
  const good = [];
  for (const r of reads || []) {
    const p = normalise(r.text);
    if (p.length < minLen || p.length > maxLen || !(r.conf >= MIN_READ_CONF)) continue;
    good.push({ p: fitCountry(p, country), conf: r.conf });
  }
  if (!good.length) return null;
  // the most common length, and per place the most common character among those reads
  const lens = new Map();
  for (const g of good) lens.set(g.p.length, (lens.get(g.p.length) || 0) + 1);
  const len = [...lens.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  const same = good.filter((g) => g.p.length === len);
  let voted = "";
  for (let i = 0; i < len; i++) {
    const c = new Map();
    for (const g of same) c.set(g.p[i], (c.get(g.p[i]) || 0) + g.conf);
    voted += [...c.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  voted = fitCountry(voted, country);
  const agreeing = same.filter((g) => g.p === voted);
  const agree = agreeing.length || 1;
  const conf = Math.max(...(agreeing.length ? agreeing : same).map((g) => g.conf));
  // the confidence of the winner, lowered when the frames disagree
  return { plate: voted, conf: Math.round(conf * (agree / good.length) * 100) / 100, count: agree, of: good.length };
}

/** Edit distance (for "AB12346" read, "AB12345" saved: the same car). */
function distance(a, b) {
  const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_v, i) => [i, ...new Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}

/**
 * A read that is a saved car's remembered misread (an alias: "AB12G45" for "AB12C45") is that car; a read within one
 * character of a saved plate is that plate. -> the saved plate, or the read itself.
 */
function snapToSaved(plate, saved = [], aliases = {}) {
  if (!plate) return plate;
  if (aliases && aliases[normalise(plate)]) return aliases[normalise(plate)];
  const near = saved.map(normalise).filter((s) => s && distance(s, plate) <= 1);
  return near.length === 1 ? near[0] : plate;
}

/** A car crop (RGB bytes, DET_W x DET_H) as the text detector's input: BGR, ImageNet mean/std, channels first. */
function detInput(rgb) {
  const n = DET_W * DET_H, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    const b = rgb[3 * i + 2] / 255, g = rgb[3 * i + 1] / 255, r = rgb[3 * i] / 255;
    out[i] = (b - MEAN[0]) / STD[0];
    out[n + i] = (g - MEAN[1]) / STD[1];
    out[2 * n + i] = (r - MEAN[2]) / STD[2];
  }
  return out;
}

/** The text detector's probability map -> boxes [x, y, w, h] of text (connected areas over the threshold, grown a little). */
function textBoxes(prob, w, h, thr = 0.3, boxThr = 0.6) {
  const seen = new Uint8Array(w * h), boxes = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || prob[start] < thr) continue;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, sum = 0, n = 0;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i - x) / w;
      sum += prob[i]; n += 1;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const j of [i - 1, i + 1, i - w, i + w]) {
        if (j < 0 || j >= w * h || seen[j] || prob[j] < thr) continue;
        if ((j === i - 1 && x === 0) || (j === i + 1 && x === w - 1)) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    if (n < 12 || sum / n < boxThr) continue;
    // DB-style unclip: the map is a shrunk text area - grow it back by about its height
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, d = Math.max(2, Math.round(bh * 0.6));
    boxes.push([Math.max(0, x0 - d), Math.max(0, y0 - d), Math.min(w, bw + 2 * d), Math.min(h, bh + 2 * d)]);
  }
  return boxes;
}

/** Plate-shaped: wider than high (about 2-7 times), not tiny. */
function plateLike(b) {
  const r = b[2] / b[3];
  return r >= 1.8 && r <= 7.5 && b[2] >= 24 && b[3] >= 8;
}

/** One box of the RGB picture resized to 128x64 (bilinear) as the plate reader's input: uint8, RGB. */
function plateInput(rgb, w, h, b) {
  const out = new Uint8Array(64 * 128 * 3);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 128; x++) {
      const px = b[0] + ((x + 0.5) / 128) * b[2] - 0.5, py = b[1] + ((y + 0.5) / 64) * b[3] - 0.5;
      const x0 = Math.max(0, Math.min(w - 1, Math.floor(px))), y0 = Math.max(0, Math.min(h - 1, Math.floor(py)));
      const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = Math.max(0, px - x0), fy = Math.max(0, py - y0);
      for (let c = 0; c < 3; c++) {
        const v = rgb[3 * (y0 * w + x0) + c] * (1 - fx) * (1 - fy) + rgb[3 * (y0 * w + x1) + c] * fx * (1 - fy)
          + rgb[3 * (y1 * w + x0) + c] * (1 - fx) * fy + rgb[3 * (y1 * w + x1) + c] * fx * fy;
        out[3 * (y * 128 + x) + c] = Math.round(v);
      }
    }
  }
  return out;
}

/** The plate reader's output for one crop (10 slots x 37 characters) -> {text, conf}: the most likely per slot, padding dropped. */
function decodePlate(probs, slots = 10, chars = ALPHABET.length) {
  let text = "", sum = 0, n = 0;
  for (let s = 0; s < slots; s++) {
    let best = 0, bp = -1;
    for (let c = 0; c < chars; c++) if (probs[s * chars + c] > bp) { bp = probs[s * chars + c]; best = c; }
    const ch = ALPHABET[best];
    if (ch === "_") continue;
    text += ch; sum += bp; n += 1;
  }
  return { text, conf: n ? Math.round((sum / n) * 100) / 100 : 0 };
}

module.exports = { fitCountry, distance, snapToSaved, DET_W, DET_H, ALPHABET, normalise, aggregate, detInput, textBoxes, plateLike, plateInput, decodePlate };
