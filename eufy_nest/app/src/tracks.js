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
 * Where the camera switched its view during a clip (some switch from close to wide after 2-3 s): a frame whose picture
 * changed nearly everywhere since the one before (`changes[i]`, image.frameChange), or where every box jumped at once -
 * at least 2 boxes before and after, none of them still on its spot at its size. -> the view's number per frame (0, 0, 0, 1, 1 …).
 * A car's box shrinking at the switch was read as "left" (false "drove"), and its plate was read across both views.
 */
const VIEW_CHANGE = 0.65;
function viewsOf(changes, framesBoxes) {
  const n = Math.max((changes || []).length, (framesBoxes || []).length);
  const out = [];
  let view = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      const a = (framesBoxes || [])[i - 1] || [], b = (framesBoxes || [])[i] || [];
      // (still on its spot: overlapping well at about the same size - zooming out keeps a box roughly where it was, smaller)
      const stays = (x, y) => iou(x, y) >= 0.3 && Math.min(area(x), area(y)) >= 0.6 * Math.max(area(x), area(y));
      const jump = a.length >= 2 && b.length >= 2 && !a.some((x) => b.some((y) => stays(x, y)));
      if (((changes || [])[i] || 0) >= VIEW_CHANGE || jump) view += 1;
    }
    out.push(view);
  }
  return out;
}

/**
 * Every car of a clip, each followed within one view of the camera (a track never crosses a view switch): `hits` the car
 * hits per frame ([{box, area, score}]), `at` each frame's second, `views` each frame's view (viewsOf). -> [{box, area,
 * score, frame (second of its largest box), view, from, to (the seconds its view covers, to: Infinity for the last),
 * cut (cut off by the picture's edge in every frame), motion (carMotion within its view, 1 a second), gone (the second
 * it was last seen)}], largest first. A car only seen once is still a car (a picture, a short clip).
 */
const CAR_EDGE = 0.01;
function carTracks(hits, at, views) {
  const sec = (i) => (at && at[i] != null ? at[i] : i);
  const vw = views && views.length ? views : (hits || []).map(() => 0);
  const out = [];
  const nViews = (vw[vw.length - 1] || 0) + 1;
  for (let v = 0; v < nViews; v++) {
    const idx = vw.map((x, i) => (x === v ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) continue;
    const byBox = new Map();
    const tracks = trackPersons(idx.map((i) => ((hits || [])[i] || []).map((h) => { byBox.set(h.box, h); return h.box; })));
    const from = v === 0 ? 0 : sec(idx[0]), to = v === nViews - 1 ? Infinity : sec(idx[idx.length - 1]);
    const whole = idx.filter((i) => Number.isInteger(sec(i)));  // (motion 1 a second, as carMotion was made for)
    for (const t of tracks) {
      const big = t.boxes.reduce((m, b) => (area(b.box) > area(m.box) ? b : m));
      const h = byBox.get(big.box) || {};
      const cut = t.boxes.every((b) => b.box[0] < CAR_EDGE || b.box[1] < CAR_EDGE || b.box[2] > 1 - CAR_EDGE || b.box[3] > 1 - CAR_EDGE);
      const mine = new Map(t.boxes.map((b) => [idx[b.frame], b.box]));
      const frames = whole.map((i) => mine.get(i) || null);
      out.push({ box: big.box, area: area(big.box), score: h.score || 0, frame: sec(idx[big.frame]), view: v, from, to, cut,
                 motion: carMotion(frames), frames, gone: sec(idx[t.boxes[t.boxes.length - 1].frame]) });
    }
  }
  return out.sort((a, b) => b.area - a.area);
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

/**
 * The person boxes (per frame, as for personTracks) that belong to a track seen in at least 2 frames -> Set of those box
 * arrays (the same objects as given). A box in one frame only (a second box on one body, a reflection) is not in it.
 */
function followed(framesBoxes) {
  const out = new Set();
  for (const t of trackPersons(framesBoxes)) if (t.boxes.length >= 2) for (const b of t.boxes) out.add(b.box);
  return out;
}

/**
 * Which way a person went on a clip, from their track's boxes ([{t, box}]) - the same cues as the integration's presence.py
 * (size_cue, move_cue): growing (measured from the first box not cut off by the picture's border) or the feet coming down
 * the picture is towards the camera; shrinking or going up is away. Both cues must agree when both say something.
 * -> "towards" | "away" | null
 */
const GROW = 1.3, MOVE = 0.12, SIDE = 0.2, EDGE = 0.02;
const cutOff = (b) => b[0] < EDGE || b[1] < EDGE || b[2] > 1 - EDGE || b[3] > 1 - EDGE;
function trackWay(path) {
  const p = path || [];
  if (p.length < 2) return null;
  const areas = p.map((x) => area(x.box)), inside = p.map((x, i) => (cutOff(x.box) ? -1 : i)).filter((i) => i >= 0);
  const towards = inside.length > 0 && inside[0] < p.length - 1 && areas[p.length - 1] >= areas[inside[0]] * GROW;
  const away = inside.length > 0 && inside[inside.length - 1] > 0 && areas[inside[inside.length - 1]] <= areas[0] / GROW;
  const size = towards === away ? null : towards ? "towards" : "away";
  const last = p[p.length - 1].box, d = last[2] - p[0].box[2];
  let move = null;
  if (d >= MOVE) move = "towards";
  else if (d <= -MOVE && !(cutOff(last) && (cx(last) < SIDE || cx(last) > 1 - SIDE))) move = "away";  // (out at the side: not away)
  if (size && move) return size === move ? size : null;
  return size || move;
}

const NEAR_BOTTOM = 0.9;  // feet this far down the picture: at the door camera itself
/**
 * A person who went in at a door camera: their track comes towards it and ends cut off by the picture's border, or with the
 * feet at the bottom of the picture - they reached the door and were gone (visits.splitAt: what comes long after is
 * another visit).
 */
const AT_DOOR = 0.15;      // a box this share of a door camera's picture: the person stands right at it
function wentIn(path) {
  const p = path || [];
  if (!p.length) return false;
  const way = trackWay(p), last = p[p.length - 1].box;
  if (way === "towards") return cutOff(last) || last[2] >= NEAR_BOTTOM;
  // a doorbell sees them close up the whole time, cut off at the border - no growing to tell (the real case: 0.37 to 0.40
  // of the picture, feet at the bottom). Right at the door at the end, and not walking off: gone in.
  const area = (last[2] - last[0]) * (last[3] - last[1]);
  return way !== "away" && area >= AT_DOOR && last[2] >= NEAR_BOTTOM;
}

module.exports = { iou, trackPersons, personTracks, followed, assign, carMotion, trackWay, wentIn, viewsOf, carTracks };
