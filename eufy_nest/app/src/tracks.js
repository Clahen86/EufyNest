"use strict";
/**
 * Persons and cars followed through a clip: the person boxes per frame linked into one track per person, names for
 * several persons at once (never one name twice), and whether a car left, arrived or stayed.
 */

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

/**
 * The persons of a clip followed through all its frames (boxes per frame, `at`: each frame's second) -> one entry per track
 * seen in at least 2 frames, largest first, at most 6: {from, to, at, box, area, path} - `at`/`box` where the person is largest.
 * A person in a single frame only is left out (one stray box); the frame with most persons still counts them.
 */
function personTracks(framesBoxes, at) {
  const out = [];
  for (const t of trackPersons(framesBoxes)) {
    if (t.boxes.length < 2) continue;
    const big = t.boxes.reduce((m, b) => (area(b.box) > area(m.box) ? b : m));
    const sec = (i) => (at && at[i] != null ? at[i] : i);
    // (path: every box of the track with its second - which way the person went, presence.py in the integration)
    out.push({ from: sec(t.boxes[0].frame), to: sec(t.boxes[t.boxes.length - 1].frame), at: sec(big.frame), box: big.box, area: area(big.box),
               path: t.boxes.map((b) => ({ t: sec(b.frame), box: b.box })) });
  }
  return out.sort((a, b) => b.area - a.area).slice(0, 6);
}

module.exports = { iou, trackPersons, personTracks, assign, carMotion };
