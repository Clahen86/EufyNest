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
 * The person boxes per frame -> tracks [{boxes: [{frame, box}]}]. A box joins the track whose last box it overlaps most
 * (IoU >= 0.1, or its centre within 3 box widths - a person walking moves far in a second); else a new track. A track
 * stays open across a gap of up to MAX_GAP frames (~1.5 s at 2 a second): NanoDet missed a walker in a frame or two and
 * the one person became two tracks (two persons counted). Over a gap the allowed distance grows with it (3 box widths a
 * frame) and the pair's score is divided by it, so the track seen in the frame before always comes first.
 */
const MAX_GAP = 3;
function trackPersons(framesBoxes, { gap = MAX_GAP } = {}) {
  const tracks = [];
  (framesBoxes || []).forEach((boxes, frame) => {
    const open = tracks.filter((t) => { const g = frame - t.boxes[t.boxes.length - 1].frame; return g >= 1 && g <= gap; });
    // every (track, box) pair scored: overlap with where the track should be now (its last move carried on), or nearness
    // within 3 box widths a frame at a similar size; the best pairs first, each used once
    const pairs = [];
    open.forEach((t, ti) => {
      const n = t.boxes.length, lb = t.boxes[n - 1], pb = n > 1 ? t.boxes[n - 2] : lb, last = lb.box;
      const g = frame - lb.frame, per = Math.max(1, lb.frame - pb.frame);  // (the last move, per frame)
      const want = last.map((v, k) => v + ((last[k] - pb.box[k]) * g) / per);
      (boxes || []).forEach((box, bi) => {
        const w = Math.max(1e-6, last[3] - last[1]), size = Math.min(area(last), area(box)) / Math.max(1e-9, area(last), area(box));
        const d = Math.hypot(cx(want) - cx(box), cy(want) - cy(box)), reach = 3 * w * g;
        const near = d < reach && size > 0.5 ? (1 - d / reach) * size : 0;
        const sc = Math.max(iou(want, box), iou(last, box), near);
        if (sc >= 0.1) pairs.push({ ti, bi, sc: sc / g });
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

/**
 * A short track (2-3 frames) that lies inside another, longer track's boxes (NESTED of its box, in every one of its
 * frames): a second box on one body (the legs, the upper half) - not a person of its own. -> the tracks without them.
 */
const NESTED = 0.6, SHORT = 3;
function unnested(tracks) {
  const inter = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const big = (t) => Math.max(...t.boxes.map((b) => area(b.box)));
  return tracks.filter((t) => {
    if (t.boxes.length < 2 || t.boxes.length > SHORT) return true;
    return !tracks.some((o) => o !== t && (o.boxes.length > t.boxes.length || (o.boxes.length === t.boxes.length && big(o) > big(t))) &&
      t.boxes.every((b) => { const ob = o.boxes.find((x) => x.frame === b.frame); return ob && inter(b.box, ob.box) >= NESTED * area(b.box); }));
  });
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

const CAR_EDGE = 0.01;
// A car seen up to the camera's switch of view, then: no car at all in the new view while it was getting smaller, or the
// new view's car at the same moment much smaller (ACROSS_SHRINK) and still shrinking - it drove off while the camera
// turned (a zoom out alone keeps a parked car about its size in the new view, so it never counts).
const ACROSS_SHRINK = 0.5, END_SHRINK = 0.8;
// One parked car in pieces (a person walking in front of it, the detector losing it for a moment): two tracks of one view
// that are never in the same frame, their largest boxes overlapping this much (MERGE_IOU) at about the same size
// (MERGE_SIZE) and colour (MERGE_COLOUR, the mean of the box's middle, 0-255 per channel) - one car. The "left" piece and
// the "arrived" piece on the same spot gave two cars, one of them a false "drove".
const MERGE_IOU = 0.6, MERGE_SIZE = 0.6, MERGE_COLOUR = 60;
// A car's box standing still: each side not cut off by the picture's edge stays within STEADY_SIDE of the picture, or
// STEADY_REL of the box's own size (the detector's box breathes a little) - over its frames, the most outlying tenth
// either way left out from 6 frames on; all of them within STEADY_FAR times that.
const STEADY_SIDE = 0.03, STEADY_REL = 0.12, STEADY_FAR = 3;

/** A box [y0, x0, y1, x1] of a frame moved back by the view's shift `off` [dx, dy] (boundary.js): on the line's picture. */
const placed = (box, off) => (Array.isArray(off) ? [box[0] - off[1], box[1] - off[0], box[2] - off[1], box[3] - off[0]] : box);
/** Which sides of a box the picture's edge cuts off: [top, left, bottom, right]. */
const cutSides = (b) => [b[0] < CAR_EDGE, b[1] < CAR_EDGE, b[2] > 1 - CAR_EDGE, b[3] > 1 - CAR_EDGE];
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/**
 * Did a car's box stand still while it was seen: list [{box (on the line's picture when known), cut [4 sides, the frame's
 * own box]}] -> true (every side the picture shows stayed put - at least 2 sides seen twice), false (it moved or changed
 * size while visible), null (too little seen). A car cut off by the edge (the camera panning past it) is judged by the
 * sides that are in the picture only.
 */
function carSteady(list) {
  if (!list || list.length < 2) return null;
  const hs = median(list.map((x) => x.box[2] - x.box[0])), ws = median(list.map((x) => x.box[3] - x.box[1]));
  let sides = 0;
  for (let k = 0; k < 4; k++) {
    const vals = list.filter((x) => !x.cut[k]).map((x) => x.box[k]).sort((a, b) => a - b);
    if (vals.length < 2) continue;
    sides += 1;
    // (the outlying tenth either way left out - the camera still settling, a person's arm over the car - unless the box
    // went far: a car that drove off in the clip's last seconds)
    const q = vals.length >= 6 ? Math.max(1, Math.floor(vals.length * 0.1)) : 0;
    const v = q ? vals.slice(q, vals.length - q) : vals;
    const tol = Math.max(STEADY_SIDE, STEADY_REL * (k % 2 === 0 ? hs : ws));
    if (v[v.length - 1] - v[0] > tol || vals[vals.length - 1] - vals[0] > STEADY_FAR * tol) return false;
  }
  return sides >= 2 ? true : null;
}

/**
 * The pieces of one parked car joined (MERGE_*): `tracks` of one view, `placeOf(b)` a track box on the line's picture (or
 * as it is), `colourOf(b)` its colour [r, g, b] or null. Pieces that moved on their own are never joined (a car that left
 * and another that came to the same spot).
 */
function mergePieces(tracks, placeOf, colourOf, steadyOf) {
  const big = (t) => t.boxes.reduce((m, b) => (area(b.box) > area(m.box) ? b : m));
  for (let joined = true; joined;) {
    joined = false;
    for (let a = 0; a < tracks.length && !joined; a++) {
      for (let b = a + 1; b < tracks.length && !joined; b++) {
        const A = tracks[a], B = tracks[b];
        const fa = new Set(A.boxes.map((x) => x.frame));
        if (B.boxes.some((x) => fa.has(x.frame))) continue;  // (seen together: two cars)
        const ba = big(A), bb = big(B), pa = placeOf(ba), pb = placeOf(bb);
        if (iou(pa, pb) <= MERGE_IOU) continue;
        if (Math.min(area(pa), area(pb)) < MERGE_SIZE * Math.max(area(pa), area(pb))) continue;
        const ca = colourOf(ba), cb = colourOf(bb);
        if (ca && cb && Math.hypot(ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2]) > MERGE_COLOUR) continue;
        if (steadyOf(A) === false || steadyOf(B) === false) continue;
        A.boxes = [...A.boxes, ...B.boxes].sort((x, y) => x.frame - y.frame);
        tracks.splice(b, 1);
        joined = true;
      }
    }
  }
  return tracks;
}

/**
 * Every car of a clip, each followed within one view of the camera (a track never crosses a view switch): `hits` the car
 * hits per frame ([{box, area, score}]), `at` each frame's second, `views` each frame's view (viewsOf). -> [{box, area,
 * score, frame (second of its largest box), view, from, to (the seconds its view covers, to: Infinity for the last),
 * cut (cut off by the picture's edge in every frame), motion (carMotion within its view, 1 a second), gone (the second
 * it was last seen)}], largest first. A car only seen once is still a car (a picture, a short clip).

 * opts: offs - each frame's shift of the camera's view [dx, dy] (or null: not known), boundary.js - a camera that turns
 * (PTZ) slides a parked car across its picture: on the line's picture it stands still; colour(i, box) - the mean colour
 * [r, g, b] of a box's middle in frame i (or null), for joining a car's pieces.
 * Each car also gets: place (its largest box on the line's picture - or as seen, see space), placeFirst/placeLast (its
 * first and last frame's box there), space ("line": on the line's picture; "raw<view>": as seen in that view), steady
 * (carSteady), offs (the shift per whole second, for a car line). A car whose box stood still in 2+ frames is "parked"
 * even when it came into or went out of the picture (the camera panning, a person walking in front of it) - "arrived" or
 * "left" only when its box really moved or changed size while it was seen.
 */
function carTracks(hits, at, views, ir = null, opts = {}) {
  const { offs = null, colour = null } = opts || {};
  const sec = (i) => (at && at[i] != null ? at[i] : i);
  const vw = views && views.length ? views : (hits || []).map(() => 0);
  const out = [], ends = new Map(), viewFrames = [];
  const nViews = (vw[vw.length - 1] || 0) + 1;
  for (let v = 0; v < nViews; v++) {
    const idx = vw.map((x, i) => (x === v ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) { viewFrames.push(0); continue; }
    const byBox = new Map();
    // (no gaps for cars: a parked car NanoDet lost for a frame or two - a person in front, the camera turning - joined into
    // one track seen at the start and gone at the end read as "left", a false "drove" on real clips)
    let tracks = trackPersons(idx.map((i) => ((hits || [])[i] || []).map((h) => { byBox.set(h.box, h); return h.box; })), { gap: 1 });
    const offAt = (b) => (Array.isArray(offs) && Array.isArray(offs[idx[b.frame]]) ? offs[idx[b.frame]] : null);
    // a track's boxes on the line's picture: only when most of its frames are placed (else as seen - rule of the box alone)
    const spaceOf = (t) => {
      const n = t.boxes.filter((b) => offAt(b)).length;
      return n >= 2 && n >= 0.6 * t.boxes.length ? "line" : n === 1 && t.boxes.length === 1 ? "line" : `raw${v}`;
    };
    const listOf = (t) => {
      const line = spaceOf(t) === "line";
      return t.boxes.filter((b) => !line || offAt(b)).map((b) => ({ box: line ? placed(b.box, offAt(b)) : b.box, cut: cutSides(b.box), b }));
    };
    const steadyOf = (t) => carSteady(listOf(t));
    const placeOf = (b) => placed(b.box, offAt(b));
    const colourOf = (b) => (colour && !(ir && ir[idx[b.frame]]) ? colour(idx[b.frame], b.box) : null);
    // (merging needs the boxes placed alike: both on the line's picture, or both as seen)
    tracks = mergePieces(tracks, (b) => (offs ? placeOf(b) : b.box), colourOf, steadyOf);
    const from = v === 0 ? 0 : sec(idx[0]), to = v === nViews - 1 ? Infinity : sec(idx[idx.length - 1]);
    const whole = idx.filter((i) => Number.isInteger(sec(i)));  // (motion 1 a second, as carMotion was made for)
    for (const t of tracks) {
      const big = t.boxes.reduce((m, b) => (area(b.box) > area(m.box) ? b : m));
      const h = byBox.get(big.box) || {};
      const cut = t.boxes.every((b) => b.box[0] < CAR_EDGE || b.box[1] < CAR_EDGE || b.box[2] > 1 - CAR_EDGE || b.box[3] > 1 - CAR_EDGE);
      const mine = new Map(t.boxes.map((b) => [idx[b.frame], b.box]));
      const frames = whole.map((i) => mine.get(i) || null);
      const list = listOf(t), space = spaceOf(t), steady = carSteady(list);
      let motion = carMotion(frames);
      // (its box stood still while seen: in or out of the picture by the camera's turn or a person in front - parked)
      if (steady === true && motion !== "parked") motion = "parked";
      const bigL = list.reduce((m, x) => (area(x.box) > area(m.box) ? x : m));
      const c = { box: big.box, area: area(big.box), score: h.score || 0, frame: sec(idx[big.frame]), view: v, from, to, cut,
                  motion, frames, gone: sec(idx[t.boxes[t.boxes.length - 1].frame]),
                  ts: whole.map(sec), fi: whole,  // (each frame's second and the clip's frame index - a car line, Grænser)
                  place: bigL.box, placeFirst: list[0].box, placeLast: list[list.length - 1].box, space, steady };
      if (Array.isArray(offs)) c.offs = whole.map((i) => (offs[i] === undefined ? null : offs[i]));
      if (ir && ir[idx[big.frame]]) c.ir = true;  // (a night picture: no colour)
      ends.set(c, { first: area(t.boxes[0].box), last: area(t.boxes[t.boxes.length - 1].box), start: sec(idx[t.boxes[0].frame]),
                    lastFrame: t.boxes[t.boxes.length - 1].frame === idx.length - 1, firstFrame: t.boxes[0].frame === 0 });
      out.push(c);
    }
    viewFrames.push(idx.length);
  }
  // across a switch of view: the car that drove off while the camera turned (ACROSS_SHRINK)
  for (const c of out) {
    const e = ends.get(c);
    if (c.motion === "left" || c.motion === "arrived" || c.to === Infinity || !e.lastFrame) continue;
    if ((viewFrames[c.view + 1] || 0) < 2) continue;  // (the next view too short to tell)
    const next = out.filter((o) => o.view === c.view + 1);
    const shrinking = e.last <= END_SHRINK * c.area;
    const after = next.filter((o) => ends.get(o).firstFrame).sort((a, b) => b.area - a.area)[0];
    const away = after && after.motion !== "parked" && ends.get(after).first < ACROSS_SHRINK * e.last &&
      (after.motion === "left" || ends.get(after).last <= END_SHRINK * ends.get(after).first);
    if ((!next.length && shrinking) || away) { c.motion = "left"; c.across = true; if (away) c.gone = after.gone; }
  }
  return out.sort((a, b) => b.area - a.area);
}

/**
 * The persons of a clip followed through all its frames (boxes per frame, `at`: each frame's second) -> one entry per track
 * seen in at least 2 frames, largest first, at most 6: {from, to, at, box, area, path} - `at`/`box` where the person is largest.
 * `offs` (a camera with a boundary line): each frame's shift of the view [dx, dy] or null - kept on the path's points (off).
 * A person in a single frame only is left out (one stray box); the frame with most persons still counts them.
 */
function personTracks(framesBoxes, at, ir = null, offs = null) {
  const out = [];
  for (const t of unnested(trackPersons(framesBoxes))) {
    if (t.boxes.length < 2) continue;
    const big = t.boxes.reduce((m, b) => (area(b.box) > area(m.box) ? b : m));
    const sec = (i) => (at && at[i] != null ? at[i] : i);
    // (path: every box of the track with its second - which way the person went, presence.py in the integration)
    out.push({ from: sec(t.boxes[0].frame), to: sec(t.boxes[t.boxes.length - 1].frame), at: sec(big.frame), box: big.box, area: area(big.box),
               path: t.boxes.map((b) => ({ t: sec(b.frame), box: b.box, ...(offs ? { off: offs[b.frame] ?? null } : {}) })),
               ...(ir && ir[big.frame] ? { ir: true } : {}) });
  }
  return out.sort((a, b) => b.area - a.area).slice(0, 6);
}

/**
 * The person boxes (per frame, as for personTracks) that belong to a track seen in at least 2 frames -> Set of those box
 * arrays (the same objects as given). A box in one frame only (a second box on one body, a reflection) is not in it, nor
 * one of a short track inside another person's track (unnested).
 */
function followed(framesBoxes) {
  const out = new Set();
  for (const t of unnested(trackPersons(framesBoxes))) if (t.boxes.length >= 2) for (const b of t.boxes) out.add(b.box);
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

/**
 * Persons read under the usual threshold (0.35-0.5): a person far off, in the dark or half hidden scores low, and was
 * never counted. Such a low box stays only when it is part of a person followed through the clip - a track of at least
 * LOW_FRAMES frames, within one view of the camera (views: viewsOf), that moves: its centre LOW_MOVE from its first two
 * frames to its last two, on a way of at most LOW_WAY times that (not jumping between two still spots), or - from 4
 * frames - its size changing LOW_GROW, every last frame past every first one. Never a low box on a surer person box of
 * its frame (the same person's second box), inside a car's box (the driver, a reflection), or a narrow strip at the
 * picture's side (LOW_STRIP wide, at the edge - a door frame, a post). The doorbell's fixed spot (0.35-0.41 frame after
 * frame, never moving) stays out. Tuned on 54 of the household's clips 2026-12-30 (counted right 44 -> 46, none more
 * wrong). `framesHits`: every frame's hits, changed in place; `full`: the usual person threshold.
 * -> the number of low boxes kept
 */
const LOW_FRAMES = 3, LOW_MOVE = 0.03, LOW_WAY = 2, LOW_GROW = 0.15, LOW_STRIP = 0.15, LOW_EDGE = 0.02, LOW_ON = 0.5;
function lowPersons(framesHits, views, full = 0.5) {
  const isLow = (x) => x.label === "person" && x.score < full;
  const inter = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const strip = (b) => b[3] - b[1] < LOW_STRIP && (b[1] < LOW_EDGE || b[3] > 1 - LOW_EDGE);
  // first: a low box on a surer person box of its own frame (the same person's second box), inside a car (the driver, a
  // reflection in its window), or a strip at the side - never a person
  const on = (a, b) => iou(a, b) >= 0.3 || inter(a, b) >= LOW_ON * area(b) || inter(a, b) >= LOW_ON * area(a);
  for (const h of framesHits) {
    const cars = h.filter((x) => x.label === "car");
    const gone = new Set();
    for (const x of h) {
      if (!isLow(x)) continue;
      const surer = h.some((o) => o !== x && o.label === "person" && !gone.has(o) && (o.score > x.score || (o.score === x.score && h.indexOf(o) < h.indexOf(x))) && on(o.box, x.box));
      if (strip(x.box) || surer || cars.some((c) => inter(c.box, x.box) >= LOW_ON * area(x.box))) gone.add(x);
    }
    for (let i = h.length - 1; i >= 0; i--) if (gone.has(h[i])) h.splice(i, 1);
  }
  if (!framesHits.some((h) => h.some(isLow))) return 0;
  const hitOf = new Map();
  const boxes = framesHits.map((h) => h.filter((x) => x.label === "person").map((x) => { hitOf.set(x.box, x); return x.box; }));
  const keep = new Set();
  for (const t of trackPersons(boxes)) {
    const lows = t.boxes.filter((b) => isLow(hitOf.get(b.box)));
    if (!lows.length || t.boxes.length < LOW_FRAMES) continue;
    const vs = new Set(t.boxes.map((b) => (views || [])[b.frame] || 0));
    if (vs.size > 1) continue;  // (across a view switch: two different spots, not one person moving)
    // where it is in its first two frames against its last two - one frame's jitter of a tiny box is no move
    const n = t.boxes.length, avg = (list, f) => list.reduce((s, b) => s + f(b.box), 0) / list.length;
    const head = t.boxes.slice(0, 2), tail = t.boxes.slice(n - 2);
    const shift = Math.hypot(avg(tail, cx) - avg(head, cx), avg(tail, cy) - avg(head, cy));
    // (the size only from 4 frames: the first two against the last two - growing over 3 frames was a sliver's jitter)
    const k = 2, hs = t.boxes.slice(0, k).map((b) => area(b.box)), ts = t.boxes.slice(n - k).map((b) => area(b.box));
    const a0 = hs.reduce((x, y) => x + y, 0) / k, a1 = ts.reduce((x, y) => x + y, 0) / k;
    // (and a real change: both last frames larger than both first ones, or both smaller - not one frame's jitter)
    const steady = Math.min(...ts) > 1.05 * Math.max(...hs) || 1.05 * Math.max(...ts) < Math.min(...hs);
    const grow = steady && n >= 4 ? Math.max(a0, a1) / Math.max(1e-9, Math.min(a0, a1)) - 1 : 0;
    // (a box jumping back and forth between two still spots - the driver in an arriving car - goes a long way to get
    // nowhere: its centre's way from frame to frame at most LOW_WAY times its shift)
    let way = 0;
    for (let k = 1; k < n; k++) way += Math.hypot(cx(t.boxes[k].box) - cx(t.boxes[k - 1].box), cy(t.boxes[k].box) - cy(t.boxes[k - 1].box));
    const moves = shift >= LOW_MOVE && way <= LOW_WAY * shift;
    if (moves || grow >= LOW_GROW) for (const b of lows) keep.add(b.box);
  }
  for (const h of framesHits) for (let i = h.length - 1; i >= 0; i--) if (isLow(h[i]) && !keep.has(h[i].box)) h.splice(i, 1);
  return keep.size;
}

module.exports = { lowPersons, iou, trackPersons, unnested, MAX_GAP, personTracks, followed, assign, carMotion, trackWay, wentIn, viewsOf, carTracks,
                   carSteady, placed, cutSides, mergePieces };
