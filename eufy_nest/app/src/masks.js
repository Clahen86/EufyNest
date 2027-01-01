"use strict";
/**
 * "Ignorer områder" (masks), optional per camera: areas the owner paints on the camera's picture (the road far off, the
 * neighbour's drive, a tree that waves). A detection whose spot falls inside an enabled mask is no detection: not on the
 * visit, not counted, not notified, never over a line. The spot is a person's or an animal's feet (their box's bottom
 * centre), a car's (or anything else's) box centre - and a car's box mostly inside a mask counts too (a car on the road
 * whose centre just touches the verge). Never a person's: somebody on this side of the fence covers the neighbour's garden
 * with the whole body, but the feet are here. Only the box's own jitter is allowed for (FOOT_SLACK).
 *
 * A camera that turns (pan-tilt): the masks are drawn on the picture the camera's lines are drawn on (its home position,
 * boundary.js) and moved with each frame's shift exactly as the lines are. A frame whose shift isn't known is left as it
 * is - better a passing car on the road than a person hidden because the mask landed on the door.
 *
 * Suggestions (auto.suggest, on): where many small, far-off detections kept coming on several days, on visits nobody cared
 * about (no name, no ring, no correction, no saved car, nothing over a line), one area is offered on the page - "Brug det"
 * makes it a mask, "Nej tak" never offers that place again. Nothing is masked without that tap.
 *
 * Kept in DATA_DIR: masks.json ({v: 1, masks: [{id, sn, name, points, enabled, at, by}], auto: {suggest}, pending,
 * refused: [{sn, box}], hits: [{sn, at, p, a, k, v}]}) - hits are the last 14 days' spots (for the suggestion only).
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const geo = require("../ui/boundary-geo");

const MAX_MASKS = 24;           // in all
const MAX_POINTS = 16;          // per mask
const MOSTLY = 0.6;             // a box this share inside a mask counts as inside
const FOOT_SLACK = 0.12;        // feet this share of the body's height under the mask, the rest inside: still in it
const FOOT_LABELS = new Set(["person", "animal"]);
const HIT_DAYS = 14, MAX_HITS = 4000, DAY = 24 * 3600e3;
const SMALL = 0.03;             // a detection this small (share of the picture) is far off: only those make a suggestion
// the suggestion: a grid over the picture, a place with this many small hits on this many days, none on a visit that mattered
const GX = 16, GY = 9, SUG_HITS = 30, SUG_DAYS = 4, SUG_MAX_SHARE = 0.25, CHECK_MS = 6 * 3600e3;

const r4 = (n) => Math.round(n * 1e4) / 1e4;

/** A detection's box [y0, x0, y1, x1] placed on the masks' picture by the frame's shift [dx, dy] (null: as it is). */
function placed(box, off) {
  return Array.isArray(off) ? [box[0] - off[1], box[1] - off[0], box[2] - off[1], box[3] - off[0]] : box;
}

/** The detection's own spot [x, y]: the feet for persons and animals, the box's centre for the rest. */
function spotOf(box, label) {
  const x = (box[1] + box[3]) / 2;
  return FOOT_LABELS.has(label) ? [x, box[2]] : [x, (box[0] + box[2]) / 2];
}

/** The share of the box inside the polygon (a 7 x 7 grid over the box). */
function shareInside(box, poly) {
  const N = 7;
  let n = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = box[1] + ((j + 0.5) / N) * (box[3] - box[1]), y = box[0] + ((i + 0.5) / N) * (box[2] - box[0]);
    if (geo.inPoly([x, y], poly)) n += 1;
  }
  return n / (N * N);
}

/** Is the detection (box on the masks' picture already) in the mask's polygon: its spot, or most of its box. */
function hitPoly(poly, box, label) {
  if (!Array.isArray(poly) || poly.length < 3 || !Array.isArray(box)) return false;
  const [x, y] = spotOf(box, label);
  if (geo.inPoly([x, y], poly)) return true;
  if (FOOT_LABELS.has(label) && !geo.inPoly([x, y - FOOT_SLACK * (box[2] - box[0])], poly)) return false;
  return shareInside(box, poly) >= MOSTLY;
}

/** A mask's polygon as kept: 3..MAX_POINTS points inside the picture, or null. */
function cleanPoints(points) {
  if (!Array.isArray(points)) return null;
  const pts = points.filter((p) => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1]))
    .slice(0, MAX_POINTS).map((p) => [r4(Math.max(0, Math.min(1, +p[0]))), r4(Math.max(0, Math.min(1, +p[1])))]);
  if (pts.length < 3 || geo.centroid(pts).area < 1e-4) return null;
  return pts;
}

const bboxOf = (pts) => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
function boxIou(a, b) {
  const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])), h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const i = w * h, u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i;
  return u > 0 ? i / u : 0;
}

/** A visit somebody cared about: a name on it, a ring, a correction, a saved car, a line crossed, a car that drove. */
function cared(v) {
  if (!v) return false;
  if (v.rang || (v.fixes || []).length || (v.car_moves || []).length || v.drove) return true;
  if ((v.people || []).some((p) => p && p.name)) return true;
  if ((v.cars || []).some((c) => c && c.name)) return true;
  if ((v.person_tracks || []).some((t) => t && (t.crossed || (t.lines || []).length))) return true;
  return false;
}

class Masks extends EventEmitter {
  constructor({ dataDir = null, now = Date.now, day = null, ptz = () => false } = {}) {
    super();
    this.file = dataDir ? path.join(dataDir, "masks.json") : null;
    this.now = now;
    this.day = day || ((ms) => new Date(ms).toISOString().slice(0, 10));
    this.ptz = ptz;  // sn -> the camera turns (boundary.js ptzOf)
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch (_e) { raw = null; }
    const ok = raw && raw.v === 1;
    this.s = { v: 1, masks: ok && Array.isArray(raw.masks) ? raw.masks.filter((m) => m && m.sn && cleanPoints(m.points)) : [],
               auto: { suggest: !(ok && raw.auto && raw.auto.suggest === false) }, pending: ok ? raw.pending || null : null,
               refused: ok && Array.isArray(raw.refused) ? raw.refused.slice(-50) : [], hits: ok && Array.isArray(raw.hits) ? raw.hits : [],
               checked: ok ? raw.checked || 0 : 0 };
    this._t = null;
  }

  _save() {
    if (!this.file) return;
    try { fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s)); fs.renameSync(`${this.file}.tmp`, this.file); } catch (_e) { /* next time */ }
  }
  _saveSoon() {
    if (!this.file || this._t) return;
    this._t = setTimeout(() => { this._t = null; this._save(); }, 3000);
    if (this._t.unref) this._t.unref();
  }
  _changed() { this._save(); this.emit("masks", this.list()); }
  stop() { if (this._t) { clearTimeout(this._t); this._t = null; this._save(); } }

  /** Every mask, as the page shows them. */
  list() { return this.s.masks.map((m) => ({ ...m, points: m.points.map((p) => [...p]), ptz: !!this.ptz(m.sn) })); }
  /** The camera has any mask (its picture and reference are then kept, even without a line). */
  has(sn) { return this.s.masks.some((m) => m.sn === sn); }
  enabledOf(sn) { return this.s.masks.filter((m) => m.sn === sn && m.enabled); }

  /** A new mask {sn, name, points, enabled} -> the mask; throws {code: "invalid"|"full"}. */
  create(body, by = "user") {
    const pts = cleanPoints(body && body.points);
    if (!pts || !body.sn) { const e = new Error("a mask needs a camera and 3 points or more"); e.code = "invalid"; throw e; }
    if (this.s.masks.length >= MAX_MASKS) { const e = new Error("too many masks"); e.code = "full"; throw e; }
    const m = { id: crypto.randomBytes(5).toString("hex"), sn: String(body.sn), name: String(body.name || "").trim().slice(0, 40),
                points: pts, enabled: body.enabled !== false, at: this.now(), by };
    this.s.masks.push(m);
    this._changed();
    return { ...m };
  }

  update(id, body) {
    const m = this.s.masks.find((x) => x.id === id);
    if (!m) return null;
    if (body && body.points !== undefined) {
      const pts = cleanPoints(body.points);
      if (!pts) { const e = new Error("a mask needs 3 points or more"); e.code = "invalid"; throw e; }
      m.points = pts;
    }
    if (body && body.name !== undefined) m.name = String(body.name || "").trim().slice(0, 40);
    if (body && body.enabled !== undefined) m.enabled = !!body.enabled;
    m.at = this.now();
    this._changed();
    return { ...m };
  }

  delete(id) {
    const n = this.s.masks.length;
    this.s.masks = this.s.masks.filter((m) => m.id !== id);
    if (this.s.masks.length === n) return false;
    this._changed();
    return true;
  }

  /**
   * For detect(): the camera's enabled masks as a test -> {ptz, test(box, label, off) -> true when masked}, or null when the
   * camera has none. A turning camera's frame without a known shift (off null/undefined) is never masked.
   */
  tester(sn) {
    const ms = this.enabledOf(sn);
    if (!ms.length) return null;
    const ptz = !!this.ptz(sn);
    const polys = ms.map((m) => m.points);
    return {
      ptz,
      test: (box, label, off) => {
        if (ptz && !Array.isArray(off)) return false;
        const b = placed(box, ptz ? off : null);
        return polys.some((p) => hitPoly(p, b, label));
      },
    };
  }

  /* ---------- the suggestion ---------- */

  setAuto(patch) {
    if (patch && patch.suggest !== undefined) { this.s.auto.suggest = !!patch.suggest; if (!this.s.auto.suggest) this.s.pending = null; }
    this._changed();
    return { ...this.s.auto };
  }
  auto() { return { ...this.s.auto }; }
  pending() { return this.s.pending ? { ...this.s.pending, points: this.s.pending.points.map((p) => [...p]) } : null; }

  /**
   * One clip's detections kept for the suggestion: small ones only (far off), each at its spot on the masks' picture
   * (each one's `off`, or `offs[frame]`: its frame's shift on a turning camera - unknown: not kept). `dets`: [{box, label, off|frame}].
   */
  record(sn, visit, dets, offs = null) {
    if (!this.s.auto.suggest) return 0;
    const ptz = !!this.ptz(sn);
    let n = 0;
    const at = this.now();
    for (const d of dets || []) {
      if (!d || !Array.isArray(d.box)) continue;
      const a = Math.max(0, d.box[2] - d.box[0]) * Math.max(0, d.box[3] - d.box[1]);
      if (a > SMALL) continue;
      const off = d.off !== undefined ? d.off : Array.isArray(offs) ? offs[d.frame] : null;
      if (ptz && !Array.isArray(off)) continue;
      const p = spotOf(placed(d.box, ptz ? off : null), d.label);
      if (p[0] < 0 || p[0] > 1 || p[1] < 0 || p[1] > 1) continue;
      this.s.hits.push({ sn, at, p: [r4(p[0]), r4(p[1])], a: r4(a), k: d.label, v: visit || null });
      n += 1;
    }
    if (n) {
      const since = at - HIT_DAYS * DAY;
      this.s.hits = this.s.hits.filter((h) => h.at >= since).slice(-MAX_HITS);
      this._saveSoon();
    }
    return n;
  }

  /**
   * The suggestion looked for (every CHECK_MS at most; `force` in tests): per camera the grid's cells with small hits on
   * visits nobody cared about (and none on one that mattered), joined into places; the largest place with SUG_HITS hits
   * on SUG_DAYS days, not over a mask already there or a refused place, not most of the picture -> the pending one.
   * `visits`: the recent visits (raw), by id. -> the new suggestion, or null
   */
  check({ visits = [], force = false } = {}) {
    if (!this.s.auto.suggest || this.s.pending) return null;
    if (!force && this.now() - (this.s.checked || 0) < CHECK_MS) return null;
    this.s.checked = this.now();
    const byId = new Map((visits || []).map((v) => [v.id, v]));
    const bySn = new Map();
    for (const h of this.s.hits) (bySn.get(h.sn) || bySn.set(h.sn, []).get(h.sn)).push(h);
    let best = null;
    for (const [sn, hits] of bySn) {
      const cells = new Map();  // cell -> {n, days, bad}
      for (const h of hits) {
        const cx = Math.min(GX - 1, Math.floor(h.p[0] * GX)), cy = Math.min(GY - 1, Math.floor(h.p[1] * GY)), k = cy * GX + cx;
        const c = cells.get(k) || { n: 0, days: new Set(), bad: 0 };
        if (cared(byId.get(h.v))) c.bad += 1; else { c.n += 1; c.days.add(this.day(h.at)); }
        cells.set(k, c);
      }
      // a cell joins the place with 2+ uncared hits and none cared; places are 4-connected
      const good = new Set([...cells].filter(([, c]) => c.n >= 2 && !c.bad).map(([k]) => k));
      const seen = new Set();
      for (const k of good) {
        if (seen.has(k)) continue;
        const comp = [], stack = [k];
        seen.add(k);
        while (stack.length) {
          const q = stack.pop();
          comp.push(q);
          const x = q % GX, y = Math.floor(q / GX);
          for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
            const nk = ny * GX + nx;
            if (nx >= 0 && nx < GX && ny >= 0 && ny < GY && good.has(nk) && !seen.has(nk)) { seen.add(nk); stack.push(nk); }
          }
        }
        const n = comp.reduce((s, q) => s + cells.get(q).n, 0);
        const days = new Set(comp.flatMap((q) => [...cells.get(q).days]));
        if (n < SUG_HITS || days.size < SUG_DAYS || comp.length / (GX * GY) > SUG_MAX_SHARE) continue;
        const xs = comp.map((q) => q % GX), ys = comp.map((q) => Math.floor(q / GX));
        const box = [Math.min(...xs) / GX, Math.min(...ys) / GY, (Math.max(...xs) + 1) / GX, (Math.max(...ys) + 1) / GY].map(r4);
        if (this.s.refused.some((r) => r.sn === sn && boxIou(r.box, box) > 0.3)) continue;
        if (this.s.masks.some((m) => m.sn === sn && boxIou(bboxOf(m.points), box) > 0.3)) continue;
        if (!best || n > best.n) best = { sn, box, n, days: days.size };
      }
    }
    if (!best) { this._saveSoon(); return null; }
    const [x0, y0, x1, y1] = best.box;
    this.s.pending = { sn: best.sn, points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], box: best.box, n: best.n, days: best.days, at: this.now() };
    this._changed();
    this.emit("suggest", this.pending());
    console.log(`masks: an area to ignore suggested on camera …${String(best.sn).slice(-4)} (${best.n} detections on ${best.days} days)`);
    return this.pending();
  }

  /** The page's answer: "use" makes the mask (its points as shown, maybe moved), "refuse" never offers that place again. */
  answer(what, points = null) {
    const p = this.s.pending;
    if (!p) return null;
    this.s.pending = null;
    if (what === "use") return this.create({ sn: p.sn, points: points || p.points, name: "" }, "suggest");
    this.s.refused = [...this.s.refused, { sn: p.sn, box: p.box }].slice(-50);
    this._changed();
    return null;
  }
}

module.exports = { Masks, hitPoly, spotOf, placed, shareInside, cleanPoints, cared, MOSTLY, SMALL, SUG_HITS, SUG_DAYS };
