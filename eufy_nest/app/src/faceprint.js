"use strict";
/**
 * Built-in face recognition, the maths: YuNet finds a face and its 5 points (eyes, nose, mouth corners) in a 640x640
 * picture; the face is turned and scaled onto SFace's 112x112 template; SFace gives its print - 128 numbers. Two prints of
 * the same person point the same way: their cosine similarity is high (SFace's own guidance: 0.363 or more is the same
 * person). Only prints are ever kept, never a picture.
 *
 * Both models are OpenCV Zoo's: YuNet 2023mar (MIT), SFace 2021dec (Apache-2.0).
 */
const SIZE = 640;
const STRIDES = [8, 16, 32];
// SFace's template: where the 5 points sit in its 112x112 picture (OpenCV FaceRecognizerSF::alignCrop)
const TEMPLATE = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
// cosine: the same person (SFace, 0-255 input). On real doorbell faces: the same person ~0.41, two people ~0.16 - at 0.40
// 0.5 % of the pairs of two different people reached it (at SFace's own 0.363: 2 %); matching takes the best of many prints
const SAME = 0.4;
const MAYBE_BAND = 0.07; // just under it: maybe
const OLD_SAME = 0.363;  // the threshold before 0.24 (and the integration's default then): taken as "the default"
const FACE_MODEL = "sface-rgb255";  // the prints' kind: a print made another way (before 0.24) can't be compared
// The quality gate (face test 2, 2026-12-29, the household's own clips): of the 71 faces that passed the old gate (>= 60 px,
// YuNet >= 0.6) only 14 were good faces - 45 were NOT a face at all (the door frame with Eufy's overlay, a brick wall, a
// hood, the back of a head) and they matched each other at 0.5-0.87, the main source of sure-wrong names. YuNet >= 0.85
// removed all 45 and kept 11 of the 14 good faces; SFace's raw print length (its L2 norm before normalising) under 7 is a
// poor face too (the clean set had >= 8).
const SURE_SCORE = 0.85;   // a face's YuNet score: under it a name is at most "maybe"
const LEARN_SCORE = 0.85;  // ... and it is never learnt from (taught, auto-learnt, Eufy's name, made again)
const LEARN_NORM = 7;      // SFace's raw print length: under it never learnt from
// Secondary prints (0.27): a face the owner named by hand (one clear person on the visit, or the face tapped) that misses
// the gate above - from the side, under a hood, at night - is still learnt, marked second: YuNet >= 0.70 (the detector's
// own default; the 45 non-faces of face test 2 sat mostly at 0.6-0.8, so they are never trusted alone) and a raw norm
// >= 5.5 (well under the clean set's >= 8, above the blur/turned faces' ~4-5). Such a print alone gives at most "maybe";
// it makes a name sure only together with a normal print's answer for the same person (see matchPrint opts.second)
const SECOND_SCORE = 0.7;
const SECOND_NORM = 5.5;
// matching (face test 1, 2026-12-29): a person's score is the mean of their 2 best prints, after near-copies of one picture
// (cosine > 0.99 to another of theirs) are counted once - the best single print let one odd print win (sure-wrong 3 -> 1)
const DUP = 0.99;
const TOP = 2;
// "Ikke X?" (0.26): the corrected face is kept as one of X's negatives. A face this close to one of them is never X - on
// SFace's scale 0.6 is far above the same person (~0.41): the same face again, in about the same light. Closer to the
// negative than to X's own prints, and at the threshold or above (the same person as the corrected face), also blocks X
const NEG_SAME = 0.6;
// several frames of one person (0.26, voteMatch): the winner's mean score over all frames must lead the next name's by this
const VOTE_MARGIN = 0.04;

/** An RGB picture (SIZE x SIZE, bytes) as YuNet's input: BGR, 0-255, channels first. */
function yunetInput(rgb) {
  const n = SIZE * SIZE, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = rgb[3 * i + 2];
    out[n + i] = rgb[3 * i + 1];
    out[2 * n + i] = rgb[3 * i];
  }
  return out;
}

/** YuNet's outputs -> faces [{score, box: [x, y, w, h], points: [[x, y] x5]}] over `minScore`, after NMS. */
function decodeYunet(out, minScore = 0.7, nmsIou = 0.3) {
  const faces = [];
  for (const s of STRIDES) {
    const cols = SIZE / s, rows = SIZE / s;
    const cls = out[`cls_${s}`], obj = out[`obj_${s}`], bbox = out[`bbox_${s}`], kps = out[`kps_${s}`];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const score = Math.sqrt(Math.min(Math.max(cls[i], 0), 1) * Math.min(Math.max(obj[i], 0), 1));
        if (score < minScore) continue;
        const cx = (c + bbox[4 * i]) * s, cy = (r + bbox[4 * i + 1]) * s;
        const w = Math.exp(bbox[4 * i + 2]) * s, h = Math.exp(bbox[4 * i + 3]) * s;
        const points = [];
        for (let k = 0; k < 5; k++) points.push([(kps[10 * i + 2 * k] + c) * s, (kps[10 * i + 2 * k + 1] + r) * s]);
        faces.push({ score, box: [cx - w / 2, cy - h / 2, w, h], points });
      }
    }
  }
  return nms(faces, nmsIou);
}

function iou(a, b) {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a[2] * a[3] + b[2] * b[3] - inter || 1);
}

function nms(faces, thr) {
  const out = [];
  for (const f of faces.sort((a, b) => b.score - a.score)) if (!out.some((o) => iou(o.box, f.box) > thr)) out.push(f);
  return out;
}

/** The similarity transform (rotation, scale, shift) that best puts `src` points onto `dst` (Umeyama, 2D). [a, b, tx, ty]: x' = a x - b y + tx, y' = b x + a y + ty. */
function similarity(src, dst) {
  const n = src.length;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { sx += src[i][0]; sy += src[i][1]; dx += dst[i][0]; dy += dst[i][1]; }
  sx /= n; sy /= n; dx /= n; dy /= n;
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - sx, y = src[i][1] - sy, u = dst[i][0] - dx, v = dst[i][1] - dy;
    num1 += x * u + y * v;
    num2 += x * v - y * u;
    den += x * x + y * y;
  }
  const a = num1 / (den || 1), b = num2 / (den || 1);
  return [a, b, dx - (a * sx - b * sy), dy - (b * sx + a * sy)];
}

/**
 * The face turned onto SFace's 112x112 template, from the RGB picture (bilinear) -> SFace's input: RGB, channels first,
 * 0-255 as it is. The ONNX file does its own (v - 127.5) / 128 first (its first two nodes), as OpenCV feeds it; normalised
 * here as well (before 0.24) every face looked alike: the same person 0.88, two different people 0.78.
 */
function alignToSface(rgb, w, h, points) {
  const [a, b, tx, ty] = similarity(TEMPLATE, points);  // template -> picture: for each output pixel, where to read
  const out = new Float32Array(3 * 112 * 112), n = 112 * 112;
  for (let y = 0; y < 112; y++) {
    for (let x = 0; x < 112; x++) {
      const px = a * x - b * y + tx, py = b * x + a * y + ty;
      const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
      for (let ch = 0; ch < 3; ch++) {
        const at = (xx, yy) => (xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : rgb[3 * (yy * w + xx) + ch]);
        const v = at(x0, y0) * (1 - fx) * (1 - fy) + at(x0 + 1, y0) * fx * (1 - fy) + at(x0, y0 + 1) * (1 - fx) * fy + at(x0 + 1, y0 + 1) * fx * fy;
        out[ch * n + y * 112 + x] = v;
      }
    }
  }
  return out;
}

/** SFace's raw print length (the L2 norm before normalising, 2 decimals): a poor face gives a short one. */
function rawNorm(v) {
  let s = 0;
  for (const x of v) s += x * x;
  return Math.round(Math.sqrt(s) * 100) / 100;
}

/**
 * Do YuNet's 5 points look like a face seen from the front or the side (0.31.1)? The back of a head passed the gate once
 * exactly on it (YuNet 0.85, norm 7.0): its points are YuNet's guess and land anywhere. Along the eyes' line (u) and
 * across it, downwards (v), with d the eyes' distance - the template has d 35, the nose 20 under the eyes' middle and the
 * mouth 41 under it: the eyes left to right and at least 15 % of the box apart, the nose under the eyes and no further to
 * the side than 0.75 d (a face turned well to the side still passes), the mouth under the nose, its corners left to right,
 * and the mouth 0.5 d - 2.2 d under the eyes. -> true | false (no points: null - not known, as before)
 */
function plausible(points, box) {
  if (!Array.isArray(points) || points.length < 5 || points.some((p) => !Array.isArray(p) || !p.every(Number.isFinite))) return null;
  const [r, l, n, mr, ml] = points;
  const ex = l[0] - r[0], ey = l[1] - r[1], d = Math.hypot(ex, ey);
  const w = Array.isArray(box) && box[2] > 0 ? box[2] : 0;
  if (!(ex > 0) || !(d > 0) || (w && d < 0.15 * w)) return false;
  const ux = ex / d, uy = ey / d, mx = (r[0] + l[0]) / 2, my = (r[1] + l[1]) / 2;
  const at = (p) => [((p[0] - mx) * ux + (p[1] - my) * uy) / d, (-(p[0] - mx) * uy + (p[1] - my) * ux) / d];
  const [nu, nv] = at(n), a = at(mr), b = at(ml), mv = (a[1] + b[1]) / 2;
  if (!(nv > 0.1) || Math.abs(nu) > 0.75) return false;
  if (!(mv > nv) || !(b[0] > a[0]) || mv < 0.5 || mv > 2.2) return false;
  return true;
}

/**
 * May a face be learnt from? Only a clear one: YuNet over LEARN_SCORE and SFace's raw norm over LEARN_NORM (both known;
 * strictly over since 0.31.1 - a back of a head sat exactly on both), and its points like a face (plausible - when known).
 */
function learnable(f) {
  return !!f && Number(f.score) > LEARN_SCORE && Number(f.norm) > LEARN_NORM && f.lm !== false;
}

/** Why a face can't be learnt from ("low_score", "low_norm", "no_face": its points aren't a face's) - null when it can. */
function poorWhy(f) {
  if (!f || !(Number(f.score) > LEARN_SCORE)) return "low_score";
  if (!(Number(f.norm) > LEARN_NORM)) return "low_norm";
  if (f.lm === false) return "no_face";
  return null;
}

/** May a face be learnt as a secondary print (a hand-named face under the gate - see SECOND_SCORE)? */
function secondLearnable(f) {
  return !!f && Number(f.score) >= SECOND_SCORE && Number(f.norm) >= SECOND_NORM;
}

/** Why a face can't be a secondary print ("low_score", "low_norm") - null when it can. */
function secondPoorWhy(f) {
  if (!f || !(Number(f.score) >= SECOND_SCORE)) return "low_score";
  if (!(Number(f.norm) >= SECOND_NORM)) return "low_norm";
  return null;
}

/** A person's prints with near-copies (cosine > DUP to one already kept) counted once. */
function dedupe(prints) {
  const out = [];
  for (const p of prints || []) if (!out.some((q) => cosine(p, q) > DUP)) out.push(p);
  return out;
}

/** A print against one person's prints: the mean of the TOP best (after dedupe) -> {score, n} (n: their distinct prints). */
function personScore(print, prints) {
  const own = dedupe(prints);
  const c = own.map((p) => cosine(print, p)).sort((a, b) => b - a).slice(0, TOP);
  return { score: c.length ? c.reduce((a, b) => a + b, 0) / c.length : -1, n: own.length };
}

function normalize(v) {
  let s = 0;
  for (const x of v) s += x * x;
  s = Math.sqrt(s) || 1;
  return Array.from(v, (x) => Math.round((x / s) * 1e5) / 1e5);
}

function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;  // (both normalised)
}

/**
 * A print against the known people: {name, cosine, confidence, maybe, prints} or null. Each person's score is the mean of
 * their 2 best prints (near-copies once); the best person wins. Confidence on the same 0..1 scale as the other engines: 0.5
 * at the threshold, rising to 1; a "maybe" is under 0.5. Never sure (at most "maybe"):
 *  - a face under SURE_SCORE (opts.score: its YuNet score - when given)
 *  - a person with only one distinct print: one picture can't say how they vary (and an odd one can't be outvoted)
 */
function matchPrint(print, bank, same = SAME, band = MAYBE_BAND, opts = {}) {
  let best = null;
  for (const [name, prints] of Object.entries(bank || {})) {
    if (!prints || !prints.length) continue;
    const r = personScore(print, prints);
    if (negBlocked(print, (opts.neg || {})[name], r.score, same)) continue;  // ("Ikke X?" said about a face like this one)
    if (!best || r.score > best.cosine) best = { name, cosine: r.score, n: r.n };
  }
  const out = best ? normalMatch(best, same, band, opts) : null;
  return opts.second ? withSecond(out, print, opts.second, same, band, opts) : out;
}

/** The answer from the normal prints' best person (see matchPrint) - null when not even near. */
function normalMatch(best, same, band, opts) {
  const c = Math.round(best.cosine * 1e5) / 1e5;
  const conf = c >= same ? 0.5 + ((c - same) / (1 - same)) * 0.5 : 0.5 * Math.max(0, (c - (same - band)) / band);
  if (c < same - band) return null;
  const why = c < same ? "under" : opts.score !== undefined && !(Number(opts.score) >= SURE_SCORE) ? "low_score" : best.n < 2 ? "one_print" : null;
  const out = { name: best.name, cosine: c, confidence: Math.round(conf * 100) / 100, maybe: !!why, prints: best.n };
  if (why && why !== "under") { out.why = why; out.confidence = Math.min(out.confidence, 0.49); }
  return out;
}

/**
 * The secondary prints' say (opts.second: {name: [print]}, see SECOND_SCORE). They never make a name sure alone:
 *  - the normal prints already sure: unchanged
 *  - the normal prints' "maybe" for X (just under the threshold, a face under SURE_SCORE but at least SECOND_SCORE, or
 *    X with one print) and X's secondary prints at the threshold: sure (why gone, second: true)
 *  - else X's secondary prints at the threshold (none of the normal prints near, or nearer than the normal answer):
 *    "maybe" for X (why "second") - never sure
 * The owner's "Ikke X?" faces rule X's secondary prints out too.
 */
function withSecond(out, print, second, same, band, opts) {
  if (out && !out.maybe) return out;
  let best = null;
  for (const [name, prints] of Object.entries(second || {})) {
    if (!prints || !prints.length) continue;
    const s = personScore(print, prints).score;
    if (negBlocked(print, (opts.neg || {})[name], s, same)) continue;
    if (!best || s > best.score) best = { name, score: s };
  }
  if (!best || best.score < same) return out;
  const c2 = Math.round(best.score * 1e5) / 1e5;
  const faceOk = opts.score === undefined || Number(opts.score) >= SECOND_SCORE;
  if (out && out.name === best.name && faceOk && ["under", "low_score", "one_print", undefined].includes(out.why)) {
    const c = Math.max(out.cosine, same);
    const { why: _w, ...rest } = out;
    return { ...rest, maybe: false, second: true, second_cosine: c2, confidence: Math.max(0.5, Math.round((0.5 + ((c - same) / (1 - same)) * 0.5) * 100) / 100) };
  }
  if (out && out.cosine >= c2) return out;
  return { name: best.name, cosine: c2, confidence: 0.49, maybe: true, prints: 0, why: "second", second: true, second_cosine: c2 };
}

/** Is X ruled out for this face by one of X's negatives (see NEG_SAME)? own: the face's score for X's own prints. */
function negBlocked(print, negs, own, same = SAME) {
  for (const n of negs || []) {
    const c = cosine(print, n);
    if (c >= NEG_SAME || (c >= same && c > own)) return true;
  }
  return false;
}

/** Every person's score for one print ({name: score}), those ruled out by a negative left out. */
function scoreAll(print, bank, same = SAME, neg = {}) {
  const out = {};
  for (const [name, prints] of Object.entries(bank || {})) {
    if (!prints || !prints.length) continue;
    const s = personScore(print, prints).score;
    if (!negBlocked(print, (neg || {})[name], s, same)) out[name] = s;
  }
  return out;
}

/**
 * Several frames of one person (one track in a clip, the same face seen again - on other cameras too): one answer, not the
 * best single frame (0.26: one odd frame named the whole visit). frames: [{print, score: YuNet, same: that camera's
 * threshold}]. Each frame votes for its own best name (matchPrint: every gate of 0.25.2 kept per frame); the name on the most
 * frames wins, a tie by the sum of their scores. Sure only when it leads clearly: at least twice the frames of the next
 * name, its mean score over ALL frames VOTE_MARGIN above the next name's, and one of its own frames sure on its own (YuNet
 * >= SURE_SCORE, two prints). Else "maybe" (why: "vote" - two names close, or one strong frame against several); no frame
 * near anyone: null. -> like matchPrint, plus frames (voting) and agree (frames for the winner)
 */
function voteMatch(frames, bank, band = MAYBE_BAND, opts = {}) {
  const rows = (frames || []).filter((f) => f && Array.isArray(f.print)).map((f) => {
    const same = f.same || SAME;
    return { m: matchPrint(f.print, bank, same, band, { score: f.score, neg: opts.neg, second: opts.second }), all: scoreAll(f.print, bank, same, opts.neg) };
  });
  const votes = rows.filter((r) => r.m);
  if (!votes.length) return null;
  const tally = new Map();
  for (const { m } of votes) {
    const t = tally.get(m.name) || { name: m.name, n: 0, sum: 0, conf: 0, sure: false, prints: m.prints, why: null };
    t.n += 1; t.sum += m.cosine; t.conf += m.confidence; t.sure = t.sure || !m.maybe; t.why = t.why || m.why || null;
    if (m.second) t.second = true;
    tally.set(m.name, t);
  }
  const [a, b] = [...tally.values()].sort((x, y) => y.n - x.n || y.sum - x.sum);
  const mean = (name) => rows.reduce((s, r) => s + Math.max(0, r.all[name] ?? 0), 0) / rows.length;
  const clear = !b || (a.n >= 2 * b.n && mean(a.name) - mean(b.name) >= VOTE_MARGIN);
  const out = { name: a.name, cosine: Math.round((a.sum / a.n) * 1e5) / 1e5, confidence: Math.round((a.conf / a.n) * 100) / 100,
                maybe: !(a.sure && clear), prints: a.prints, frames: votes.length, agree: a.n };
  if (a.second) out.second = true;
  if (out.maybe) { out.why = clear ? a.why || "under" : "vote"; out.confidence = Math.min(out.confidence, 0.49); }
  return out;
}

/**
 * An ffmpeg crop (w:h:x:y) of a box found in the 640x640 picture (the source scaled down to fit, padded right/below), taken
 * from the source at its own full resolution: every number times max(iw, ih) / 640, kept inside the picture. `margin`:
 * the share of the box's size added on each side.
 */
function fullCrop(box, margin = 0) {
  const [x, y, w, h] = box;
  const cx = Math.max(0, x - w * margin), cy = Math.max(0, y - h * margin);
  const cw = Math.min(SIZE - cx, w * (1 + 2 * margin)), ch = Math.min(SIZE - cy, h * (1 + 2 * margin));
  const k = (n) => `${Math.round(n * 100) / 100}*max(iw,ih)/${SIZE}`;
  return `crop=w='min(${k(cw)},iw-${k(cx)})':h='min(${k(ch)},ih-${k(cy)})':x='${k(cx)}':y='${k(cy)}'`;
}

module.exports = { SIZE, TEMPLATE, SAME, OLD_SAME, FACE_MODEL, MAYBE_BAND, SURE_SCORE, LEARN_SCORE, LEARN_NORM, SECOND_SCORE, SECOND_NORM, DUP, TOP, NEG_SAME, VOTE_MARGIN,
                   yunetInput, decodeYunet, nms, similarity, alignToSface, normalize, rawNorm, plausible, learnable, poorWhy, secondLearnable, secondPoorWhy, dedupe, personScore, cosine,
                   matchPrint, negBlocked, scoreAll, voteMatch, fullCrop };
