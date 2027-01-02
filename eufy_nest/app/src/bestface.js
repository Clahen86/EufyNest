"use strict";
/**
 * The clearest face of each person, and the picture where everybody is seen best - not simply the largest (a real visit:
 * the largest picture of one was the top of a hood, half a second after a clear face; of the other the back of a head).
 *  - facePlan: which seconds of a person's track are tried for a face
 *  - clarity: how clear a found face is (YuNet's score and SFace's raw norm - the learn gate's two numbers, faceprint.js)
 *  - frameQuality: how well a frame shows its persons: whole, large enough, not behind each other, and - when known - their
 *    faces. For the coloured frames ("Hvem er i den røde ramme?"), within a clip and across the visit's cameras
 */
const MIN_SHARE = 0.15;  // a box this small beside the person's largest: no face to find there
const CLEAR = 10;        // a clarity this good: no more frames tried (the gate for learning is 7)
const BIG_ENOUGH = 0.05; // a person this share of the picture is large enough to recognise: larger says nothing more
const EDGE = 0.01;
const BETTER = 1.1;      // another camera's frame replaces the group's only when clearly better

const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const inter = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const iou = (a, b) => { const i = inter(a, b); return i / (area(a) + area(b) - i || 1); };

/** How clear a face is, 0 and up (over 7: clear). null: its numbers aren't known. Points that aren't a face's: far down. */
function clarity(f) {
  if (!f || !(Number(f.norm) > 0) || !(Number(f.score) > 0)) return null;
  return Math.min(1, f.score / 0.85) ** 2 * f.norm * (f.lm === false ? 0.3 : 1);
}

/** The track (its index) a box at second `t` belongs to, or -1. */
function trackOf(tracks, t, box) {
  if (!box) return -1;
  return (tracks || []).findIndex((x) => (x.path || []).some((p) => Math.abs(p.t - t) < 0.13 && iou(p.box, box) > 0.5));
}

/**
 * The seconds to try for one track's face, at most `max`, the likeliest first: where they come into the picture (people
 * look up there), where they are largest, the group's own candidate frames (`also`), then spread over the rest.
 */
function facePlan(track, max = 5, also = []) {
  const top = Math.max(...track.path.map((p) => area(p.box)));
  const path = track.path.filter((p) => area(p.box) >= MIN_SHARE * top);
  const out = [];
  const add = (p) => { if (p && out.length < max && !out.includes(p)) out.push(p); };
  add(path[0]);
  add(path.find((p) => p.t === track.at));
  add(path[1]);
  for (const t of also) { if (out.length < max - 1) add(path.find((p) => Math.abs(p.t - t) < 0.01)); }
  // the widest gap between what is tried already, halved, until there are enough
  while (out.length < Math.min(max, path.length)) {
    const gap = (p) => Math.min(...out.map((o) => Math.abs(path.indexOf(o) - path.indexOf(p))));
    add(path.filter((p) => !out.includes(p)).reduce((m, p) => (gap(p) > gap(m) ? p : m)));
  }
  return out;
}

/** One person in a frame, 0..1.6: whole (the picture's top and sides cutting is worst), large enough, in front; a clear face adds. */
function personSeen(box, others, face = null) {
  let q = Math.sqrt(Math.min(1, area(box) / BIG_ENOUGH));
  if (box[1] < EDGE || box[3] > 1 - EDGE) q *= 0.5;
  if (box[0] < EDGE) q *= 0.5;
  if (box[2] > 1 - EDGE) q *= 0.8;  // (the legs out of the picture: always so at a doorbell)
  const hid = Math.max(0, ...others.map((o) => inter(box, o) / (Math.min(area(box), area(o)) || 1)));
  return q * (1 - 0.6 * hid) * (1 + 0.6 * Math.min(1, (face && face >= 5 ? face : 0) / CLEAR));
}

/** A frame with its persons' boxes (faces: each one's clarity, or null) -> how well it shows them; the worst seen counts most. */
function frameQuality(boxes, faces = []) {
  if (!boxes.length) return 0;
  const each = boxes.map((b, i) => personSeen(b, boxes.filter((_o, j) => j !== i), faces[i]));
  return 0.6 * Math.min(...each) + 0.4 * (each.reduce((a, x) => a + x, 0) / each.length);
}

/** A coloured frame with some air round the person: hoods, hair and collars stick out of the detection's box. */
function airy([y0, x0, y1, x1]) {
  const h = y1 - y0, w = x1 - x0, c = (n) => Math.max(0, Math.min(1, n));
  return [c(y0 - 0.1 * h), c(x0 - 0.1 * w), c(y1 + 0.03 * h), c(x1 + 0.1 * w)];
}

module.exports = { clarity, trackOf, facePlan, frameQuality, airy, CLEAR, BETTER };
