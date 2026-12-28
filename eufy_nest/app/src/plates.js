"use strict";
/**
 * Number plates - off unless turned on. Only on visits where the detection found a car, on that car's best frame and the
 * frames next to it, at full size: a plate detector (YOLOv9-t 384 from open-image-models, MIT) finds the plates in the
 * car's box, fast-plate-ocr (cct-s-v2-global, MIT) reads them. Eufy's own watermark ("eufy SECURITY") and the time stamp
 * in the picture's top corners are never a plate. The reads of all frames are counted: the most
 * common one wins, with its confidence. A plate's text stays in memory - it is never written to disk or a log here.
 */
const DET_W = 640, DET_H = 384;          // the car's box, scaled to this before the plates are looked for
const YOLO = 384;                        // the plate detector's input (letterboxed, square)
const MIN_PLATE_SCORE = 0.4;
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
    if (p.length < minLen || p.length > maxLen || !(r.conf >= MIN_READ_CONF) || watermark(p)) continue;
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

/**
 * A car crop (RGB bytes, w x h) as the plate detector's input: letterboxed into YOLO x YOLO at the top left (grey 114
 * round it), RGB 0..1, channels first. -> {input, k} (k: the crop's scale into it)
 */
function yoloInput(rgb, w = DET_W, h = DET_H, S = YOLO) {
  const k = Math.min(S / w, S / h), nw = Math.max(1, Math.round(w * k)), nh = Math.max(1, Math.round(h * k)), P = S * S;
  const input = new Float32Array(3 * P).fill(114 / 255);
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      const px = ((x + 0.5) / nw) * w - 0.5, py = ((y + 0.5) / nh) * h - 0.5;
      const x0 = Math.max(0, Math.min(w - 1, Math.floor(px))), y0 = Math.max(0, Math.min(h - 1, Math.floor(py)));
      const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = Math.max(0, px - x0), fy = Math.max(0, py - y0);
      for (let c = 0; c < 3; c++) {
        const v = rgb[3 * (y0 * w + x0) + c] * (1 - fx) * (1 - fy) + rgb[3 * (y0 * w + x1) + c] * fx * (1 - fy)
          + rgb[3 * (y1 * w + x0) + c] * (1 - fx) * fy + rgb[3 * (y1 * w + x1) + c] * fx * fy;
        input[c * P + y * S + x] = v / 255;
      }
    }
  }
  return { input, k };
}

/**
 * The plate detector's output (end-to-end, NMS done: rows of [batch, x0, y0, x1, y1, class, score]) -> boxes [x, y, w, h]
 * in the crop's pixels, best first.
 */
function yoloBoxes(data, rows, cols, k, w = DET_W, h = DET_H, minScore = MIN_PLATE_SCORE) {
  const out = [];
  for (let i = 0; i < rows; i++) {
    const r = data.subarray(i * cols, (i + 1) * cols), score = r[6];
    if (!(score >= minScore)) continue;
    const x0 = Math.max(0, r[1] / k), y0 = Math.max(0, r[2] / k), x1 = Math.min(w, r[3] / k), y1 = Math.min(h, r[4] / k);
    if (x1 - x0 < 12 || y1 - y0 < 5) continue;
    out.push({ box: [Math.round(x0), Math.round(y0), Math.max(1, Math.round(x1 - x0)), Math.max(1, Math.round(y1 - y0))], score });
  }
  return out.sort((a, b) => b.score - a.score).map((b) => b.box);
}

/** Eufy's watermark read as a "plate" ("EUFY", "SECURITY" and bits of it). */
function watermark(text) {
  const t = normalise(text);
  // (read letter by letter it comes out as "SECUR1T", "SECJR1T", "ECURITY" …: the word's pieces, 1 for I)
  return /EUFY|SEC[A-Z0-9]R|S[A-Z0-9]CUR|CUR[I1]T|UR[I1]TY|ECUR/.test(t);
}

/**
 * A box (0..1 of the whole frame: [x0, y0, x1, y1]) in the top corners where Eufy writes its logo (left) and the time
 * (right): never a plate.
 */
function inStampCorner(b) {
  return b[3] <= 0.12 && (b[2] <= 0.32 || b[0] >= 0.55);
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

module.exports = { fitCountry, distance, snapToSaved, DET_W, DET_H, YOLO, ALPHABET, normalise, aggregate, yoloInput, yoloBoxes, watermark, inStampCorner,
                   plateInput, decodePlate };
