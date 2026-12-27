"use strict";
/**
 * Gait and body: "sandsynligvis Bo (gang, højde)" when the face can't be used - never a sure name by itself.
 *
 * Per fetched clip (only with its own setting on, one clip at a time):
 *  1. the person boxes the detection found (1 a second) are linked into tracks by overlap (IoU) - one track per person
 *  2. each track is sampled ~20 times (its box in between is interpolated), and MoveNet gives 17 body points per sample
 *  3. from the points: build (leg/torso, shoulder width to height) and, when they walk long enough, gait (stride rhythm,
 *     speed in body heights a second, arm swing) - together the track's "gait print"
 * A gait print is learnt only under a sure name (a face, or the person's own choice). Several people in one visit: names
 * are given by one assignment over all the scores - never the same name twice.
 */

const FPS = 8;            // the clip decoded at this rate for the samples
const SAMPLES = 20;       // per track
const CROP = 192;         // MoveNet's input
const MIN_SCORE = 0.3;    // a body point counts above this
const FW = 640, FH = 360; // the decoded frame

/** Overlap of two boxes [y0, x0, y1, x1]: 0..1. */
function iou(a, b) {
  const iy = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const ix = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const inter = iy * ix;
  const u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
  return u > 0 ? inter / u : 0;
}

/**
 * The person boxes per frame (1 a second) -> tracks [{boxes: [{frame, box}]}]. A box joins the track whose last box it
 * overlaps most (IoU >= 0.1, or its centre within a box width - a person walking moves far in a second); else a new track.
 */
function trackPersons(framesBoxes) {
  const tracks = [];
  (framesBoxes || []).forEach((boxes, frame) => {
    const open = tracks.filter((t) => t.boxes[t.boxes.length - 1].frame === frame - 1);
    // every (track, box) pair scored: overlap with where the track should be now (its last move carried on), or nearness
    // within 3 box widths at a similar size (a walker moves far in a second); the best pairs first, each used once
    const pairs = [];
    open.forEach((t, ti) => {
      const n = t.boxes.length, last = t.boxes[n - 1].box, prev = n > 1 ? t.boxes[n - 2].box : last;
      const want = last.map((v, k) => v + (last[k] - prev[k]));
      (boxes || []).forEach((box, bi) => {
        const w = Math.max(1e-6, last[3] - last[1]), size = Math.min(area(last), area(box)) / Math.max(1e-9, area(last), area(box));
        const d = Math.hypot(cx(want) - cx(box), cy(want) - cy(box));
        const near = d < 3 * w && size > 0.5 ? (1 - d / (3 * w)) * size : 0;
        const sc = Math.max(iou(want, box), iou(last, box), near);
        if (sc >= 0.1) pairs.push({ ti, bi, sc });
      });
    });
    pairs.sort((a, b) => b.sc - a.sc);
    const usedT = new Set(), usedB = new Set();
    for (const p of pairs) {
      if (usedT.has(p.ti) || usedB.has(p.bi)) continue;
      usedT.add(p.ti); usedB.add(p.bi);
      open[p.ti].boxes.push({ frame, box: boxes[p.bi] });
    }
    (boxes || []).forEach((box, bi) => { if (!usedB.has(bi)) tracks.push({ boxes: [{ frame, box }] }); });
  });
  return tracks;
}
const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);
const cx = (b) => (b[1] + b[3]) / 2;
const cy = (b) => (b[0] + b[2]) / 2;

/** The track's box at time t seconds (interpolated between its 1-a-second boxes; held at its ends). */
function boxAt(track, t) {
  const b = track.boxes;
  if (t <= b[0].frame) return b[0].box;
  if (t >= b[b.length - 1].frame) return b[b.length - 1].box;
  for (let i = 1; i < b.length; i++) {
    if (t <= b[i].frame) {
      const f = (t - b[i - 1].frame) / Math.max(1e-6, b[i].frame - b[i - 1].frame);
      return b[i - 1].box.map((v, k) => v + (b[i].box[k] - v) * f);
    }
  }
  return b[b.length - 1].box;
}

/** ~20 sample times for a track: across its span (a single box: half a second either side). */
function sampleTimes(track, n = SAMPLES) {
  const t0 = track.boxes[0].frame - (track.boxes.length === 1 ? 0.5 : 0), t1 = track.boxes[track.boxes.length - 1].frame + (track.boxes.length === 1 ? 0.5 : 0.4);
  const lo = Math.max(0, t0), span = Math.max(0.25, t1 - lo);
  const k = Math.max(2, Math.min(n, Math.round(span * FPS)));
  return Array.from({ length: k }, (_v, i) => Math.round((lo + (span * i) / (k - 1)) * FPS) / FPS);
}

/**
 * One frame (RGB, FW x FH) and a box -> the box with a margin, letterboxed into CROP x CROP (RGB), and how to map back.
 */
function cropFor(rgb, box, w = FW, h = FH) {
  const m = 0.1;
  let y0 = (box[0] - m * (box[2] - box[0])) * h, y1 = (box[2] + m * (box[2] - box[0])) * h;
  let x0 = (box[1] - m * (box[3] - box[1])) * w, x1 = (box[3] + m * (box[3] - box[1])) * w;
  y0 = Math.max(0, y0); x0 = Math.max(0, x0); y1 = Math.min(h, y1); x1 = Math.min(w, x1);
  const bw = Math.max(1, x1 - x0), bh = Math.max(1, y1 - y0);
  const scale = CROP / Math.max(bw, bh);
  const pw = bw * scale, ph = bh * scale, ox = (CROP - pw) / 2, oy = (CROP - ph) / 2;
  const out = Buffer.alloc(CROP * CROP * 3);
  for (let y = 0; y < CROP; y++) {
    for (let x = 0; x < CROP; x++) {
      const sx = (x - ox) / scale + x0, sy = (y - oy) / scale + y0;
      if (sx < x0 || sy < y0 || sx >= x1 || sy >= y1) continue;
      const ix = Math.min(w - 1, Math.floor(sx)), iy = Math.min(h - 1, Math.floor(sy));
      const si = (iy * w + ix) * 3, di = (y * CROP + x) * 3;
      out[di] = rgb[si]; out[di + 1] = rgb[si + 1]; out[di + 2] = rgb[si + 2];
    }
  }
  // MoveNet's points (0..1 of the crop) -> pixels of the frame
  const back = (py, px) => [(py * CROP - oy) / scale + y0, (px * CROP - ox) / scale + x0];
  return { rgb: out, back };
}

const P = { nose: 0, leye: 1, reye: 2, lsho: 5, rsho: 6, lelb: 7, relb: 8, lwri: 9, rwri: 10, lhip: 11, rhip: 12, lknee: 13, rknee: 14, lank: 15, rank: 16 };
const ok = (p) => p && p[2] >= MIN_SCORE;
const mid = (a, b) => (ok(a) && ok(b) ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.min(a[2], b[2])] : ok(a) ? a : ok(b) ? b : null);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function median(a) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; }
function pct(a, q) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : null; }
function std(a) { if (a.length < 2) return null; const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); }

/**
 * A track's poses ([{t, pts: 17 x [y, x, score] in frame pixels}]) -> its gait print, or null when too little was seen.
 * {leg_torso, shoulder, period?, speed?, arm?, n}
 */
function gaitPrint(poses) {
  const good = [];
  for (const { t, pts } of poses || []) {
    const sho = mid(pts[P.lsho], pts[P.rsho]), hip = mid(pts[P.lhip], pts[P.rhip]), ank = mid(pts[P.lank], pts[P.rank]);
    const head = ok(pts[P.nose]) ? pts[P.nose] : mid(pts[P.leye], pts[P.reye]);
    if (!sho || !hip || !ank || !head) continue;
    const height = dist(head, ank) * 1.08;  // (the top of the head is above the nose)
    if (height < 30) continue;               // too small to measure
    good.push({ t, pts, sho, hip, ank, height });
  }
  if (good.length < 4) return null;
  const legTorso = median(good.map((g) => dist(g.hip, g.ank) / Math.max(1, dist(g.sho, g.hip))));
  const shoulder = pct(good.filter((g) => ok(g.pts[P.lsho]) && ok(g.pts[P.rsho])).map((g) => dist(g.pts[P.lsho], g.pts[P.rsho]) / g.height), 0.8);
  const out = { leg_torso: round(legTorso), shoulder: shoulder == null ? null : round(shoulder), n: good.length };
  const span = good[good.length - 1].t - good[0].t;
  const H = median(good.map((g) => g.height));
  const moved = Math.abs(good[good.length - 1].hip[1] - good[0].hip[1]) + Math.abs(good[good.length - 1].hip[0] - good[0].hip[0]);
  // walking long enough: 1.5 s and more than half a body height across the picture
  if (good.length >= 8 && span >= 1.5 && moved > H * 0.5) {
    out.speed = round(moved / H / span);
    // the ankles' side-to-side difference over time: its rhythm is the stride
    const s = good.filter((g) => ok(g.pts[P.lank]) && ok(g.pts[P.rank])).map((g) => ({ t: g.t, v: (g.pts[P.lank][1] - g.pts[P.rank][1]) / g.height }));
    if (s.length >= 8) out.period = round(period(s));
    // the arms swing opposite: the wrists' side-to-side difference, half of it
    const arms = good.filter((g) => ok(g.pts[P.lwri]) && ok(g.pts[P.rwri])).map((g) => (g.pts[P.lwri][1] - g.pts[P.rwri][1]) / g.height / 2);
    if (arms.length >= 6) out.arm = round(std(arms));
  }
  return out;
}
const round = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);

/** A signal [{t, v}] -> its main period in seconds (autocorrelation over 0.6..2.0 s), or null. */
function period(sig) {
  const dt = 1 / FPS;
  const t0 = sig[0].t, n = Math.round((sig[sig.length - 1].t - t0) / dt) + 1;
  const x = new Array(n).fill(null);
  for (const p of sig) x[Math.round((p.t - t0) / dt)] = p.v;
  for (let i = 0; i < n; i++) if (x[i] === null) x[i] = x[i - 1] ?? sig[0].v;  // (gaps held)
  const m = x.reduce((a, b) => a + b, 0) / n;
  const y = x.map((v) => v - m);
  const lo = Math.round(0.6 / dt), hi = Math.min(n - 3, Math.round(2.0 / dt));
  const r = [];
  for (let lag = lo - 1; lag <= hi + 1; lag++) {
    let num = 0, den = 0;
    for (let i = 0; i + lag < n; i++) { num += y[i] * y[i + lag]; den += y[i] * y[i] + y[i + lag] * y[i + lag]; }
    r[lag] = den > 0 ? (2 * num) / den : 0;
  }
  const R = Math.max(...r.slice(lo, hi + 1).filter((x) => x !== undefined));
  if (!(R > 0.15)) return null;
  // the first strong peak (its multiples are strong too): the stride's own rhythm
  for (let lag = lo; lag <= hi; lag++) if (r[lag] >= 0.8 * R && r[lag] >= (r[lag - 1] ?? -1) && r[lag] >= (r[lag + 1] ?? -1)) return lag * dt;
  return null;
}

// how far apart two prints may be per feature before they look like two people
const SCALE = { leg_torso: 0.15, shoulder: 0.04, period: 0.15, speed: 0.3, arm: 0.035 };

/** Two gait prints -> 0..1 (1: the same build and walk), or null when they share too little to compare. */
function similarity(a, b) {
  if (!a || !b) return null;
  let sum = 0, k = 0;
  for (const [f, sc] of Object.entries(SCALE)) {
    if (a[f] == null || b[f] == null) continue;
    sum += ((a[f] - b[f]) / sc) ** 2;
    k += 1;
  }
  if (k < 2) return null;
  return Math.round(Math.exp(-sum / k / 2) * 1000) / 1000;
}

/**
 * Names for several persons at once: scores[i] = [{name, score, why}] per person -> the best assignment (the highest sum
 * of accepted scores, never one name twice). A person gets a name only when its score is at least `min` and clearly above
 * that person's next best (`margin`). -> [{name, score, why} | null] per person.
 */
function assign(scores, { min = 1.5, margin = 0.5 } = {}) {
  const sorted = scores.map((list) => [...(list || [])].sort((a, b) => b.score - a.score));
  const cands = sorted.map((s) => s.filter((c) => c.score >= min).slice(0, 4));
  let best = { sum: 0, pick: cands.map(() => null) };
  const pick = cands.map(() => null);
  (function walk(i, used, sum) {
    if (i === cands.length) { if (sum > best.sum) best = { sum, pick: [...pick] }; return; }
    pick[i] = null;
    walk(i + 1, used, sum);
    for (const c of cands[i]) {
      if (used.has(c.name)) continue;
      used.add(c.name);
      pick[i] = c;
      walk(i + 1, used, sum + c.score);
      used.delete(c.name);
    }
    pick[i] = null;
  })(0, new Set(), 0);
  // clear enough: the name beats every name still free for this person (the others' names are taken) by `margin`
  return best.pick.map((c, i) => {
    if (!c) return null;
    const taken = new Set(best.pick.filter((x, j) => x && j !== i).map((x) => x.name));
    const alt = sorted[i].find((o) => o.name !== c.name && !taken.has(o.name));
    return !alt || c.score - alt.score >= margin ? c : null;
  });
}

/**
 * A car through a clip (its largest box per frame, null: none) -> "left" (seen, then gone or shrinking away), "arrived"
 * (the other way round), "parked" (there all along, about the same size), or null (too little seen).
 */
function carMotion(frames) {
  const f = (frames || []).map((b) => (b ? area(b) : 0));
  const seen = f.map((a) => a > 0);
  if (f.length < 3 || seen.filter(Boolean).length < 2) return null;
  const first = seen.indexOf(true), last = seen.lastIndexOf(true);
  const maxA = Math.max(...f), endA = f[last], startA = f[first];
  if (first <= 1 && last <= f.length - 3) return "left";          // there at the start, gone for the last frames
  if (first >= 2 && last >= f.length - 2) return "arrived";
  if (seen[0] && seen[f.length - 1]) {
    if (endA < maxA * 0.5 && startA >= maxA * 0.8) return "left";  // driving away: smaller and smaller
    if (startA < maxA * 0.5 && endA >= maxA * 0.8) return "arrived";
    return "parked";
  }
  return null;
}

module.exports = { carMotion, iou, trackPersons, boxAt, sampleTimes, cropFor, gaitPrint, period, similarity, assign, FPS, SAMPLES, CROP, FW, FH, P };
