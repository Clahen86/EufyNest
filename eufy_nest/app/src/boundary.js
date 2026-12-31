"use strict";
/**
 * The boundary line ("Grænse"), optional per camera: a line the owner draws on the camera's picture (at the drive's exit,
 * say) with an "out" side. With a line somewhere in the house, someone is only away once their feet crossed it outwards -
 * stepping out of the front door and straight back (the clip ended before the return) is no longer "away". Without a line
 * everything is as before. The geometry is shared with the page (ui/boundary-geo.js).
 *
 * A camera that turns (pan-tilt) shows the line's spot somewhere else in the picture when it has turned: the picture the
 * line was drawn on (the home position - a day one, and a night/IR one learnt later) is kept small, and each analysed frame
 * is matched against it (the picture's edges, downscaled, every shift tried - cheap) to move the line with the view. A
 * frame that can't be matched surely, or where the moved line is mostly out of the picture, doesn't use the line.
 *
 * Kept in DATA_DIR: boundaries.json (the lines and the small reference pictures), boundary_paths.json (the persons' feet
 * on the cameras with or without a line, the last 7 days - for drawing the line where people really walk), and the
 * reference pictures themselves (boundary/<sn>-day.jpg) for the page.
 */
const fs = require("node:fs");
const path = require("node:path");
const geo = require("../ui/boundary-geo");

const GW = 64, GH = 36;              // the reference picture's size for matching (16:9)
const MAX_DX = 22, MAX_DY = 12;      // the largest shift tried (cells): about a third of the picture
const MIN_OVERLAP = 0.5;             // a shift is only scored over at least half the picture
const SURE = 0.45, MARGIN = 0.06;    // a match: correlation at least SURE, and that much above any other spot
const KEEP_DAYS = 7, KEEP_PER_CAM = 400;
// Eufy's cameras that turn (pan-tilt) - a guess from the model; the page has a switch for the rest
const PTZ_MODELS = /^(T8410|T8411|T8414|T8416|T8419|T8423|T8425|T8170|T8171|T8172)/;

/** RGB (w x h) -> grey GW x GH (each cell the mean of its pixels). */
function gray(rgb, w, h) {
  const out = new Float32Array(GW * GH), n = new Uint16Array(GW * GH);
  if (!rgb || rgb.length < w * h * 3) return null;
  for (let y = 0; y < h; y += 2) {
    const gy = Math.min(GH - 1, Math.floor((y * GH) / h));
    for (let x = 0; x < w; x += 2) {
      const gx = Math.min(GW - 1, Math.floor((x * GW) / w)), i = 3 * (y * w + x), k = gy * GW + gx;
      out[k] += 0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2];
      n[k] += 1;
    }
  }
  for (let k = 0; k < out.length; k++) out[k] = n[k] ? out[k] / n[k] : 0;
  return out;
}

/** The grey picture's edges (how much it changes from cell to cell): the same in daylight and in the dark, mostly. */
function edges(g) {
  const out = new Float32Array(GW * GH);
  for (let y = 1; y < GH - 1; y++) for (let x = 1; x < GW - 1; x++) {
    const k = y * GW + x;
    out[k] = Math.abs(g[k + 1] - g[k - 1]) + Math.abs(g[k + GW] - g[k - GW]);
  }
  return out;
}

/**
 * How far the picture `cur` has moved against `ref` (both edges(), GW x GH): {dx, dy (share of the picture: the reference's
 * content shows up that far right/down), score} - or null when no shift matches surely (the camera turned too far, or the
 * picture has too little in it to tell).
 */
function shiftOf(ref, cur) {
  if (!ref || !cur) return null;
  let best = { s: -2, dx: 0, dy: 0 };
  const scores = [];
  for (let dy = -MAX_DY; dy <= MAX_DY; dy++) for (let dx = -MAX_DX; dx <= MAX_DX; dx++) {
    // cur(x, y) against ref(x - dx, y - dy), over where both are (inside the edge cells)
    const x0 = Math.max(1, 1 + dx), x1 = Math.min(GW - 1, GW - 1 + dx), y0 = Math.max(1, 1 + dy), y1 = Math.min(GH - 1, GH - 1 + dy);
    const n = (x1 - x0) * (y1 - y0);
    if (n < MIN_OVERLAP * (GW - 2) * (GH - 2)) continue;
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let y = y0; y < y1; y++) {
      const rc = y * GW, rr = (y - dy) * GW - dx;
      for (let x = x0; x < x1; x++) {
        const a = cur[rc + x], b = ref[rr + x];
        sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
      }
    }
    const va = saa - (sa * sa) / n, vb = sbb - (sb * sb) / n;
    const s = va > 1e-6 && vb > 1e-6 ? (sab - (sa * sb) / n) / Math.sqrt(va * vb) : -1;
    scores.push({ s, dx, dy });
    if (s > best.s) best = { s, dx, dy };
  }
  if (best.s < SURE) return null;
  // (another spot about as good - a repeating fence, an empty picture - says nothing)
  const other = scores.reduce((m, x) => (Math.abs(x.dx - best.dx) > 2 || Math.abs(x.dy - best.dy) > 2 ? Math.max(m, x.s) : m), -2);
  if (best.s - other < MARGIN) return null;
  return { dx: best.dx / GW, dy: best.dy / GH, score: Math.round(best.s * 100) / 100 };
}

const enc = (g) => Buffer.from(Uint8Array.from(g, (v) => Math.max(0, Math.min(255, Math.round(v))))).toString("base64");
const dec = (s) => { try { return Float32Array.from(Buffer.from(String(s || ""), "base64")); } catch (_e) { return null; } };

class Boundaries {
  constructor({ dataDir = null, now = Date.now, model = () => null } = {}) {
    this.dir = dataDir;
    this.now = now;
    this.model = model;  // sn -> the camera's model (for the pan-tilt guess)
    this.file = dataDir ? path.join(dataDir, "boundaries.json") : null;
    this.pathFile = dataDir ? path.join(dataDir, "boundary_paths.json") : null;
    this.lines = {};
    this.log = [];
    try { this.lines = JSON.parse(fs.readFileSync(this.file, "utf8")) || {}; } catch (_e) { this.lines = {}; }
    try { const l = JSON.parse(fs.readFileSync(this.pathFile, "utf8")); this.log = Array.isArray(l) ? l : []; } catch (_e) { this.log = []; }
    this._refs = new Map();  // sn -> {day, ir}: the reference pictures' edges, decoded once
  }

  _save() {
    if (!this.file) return;
    try { fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.lines)); fs.renameSync(`${this.file}.tmp`, this.file); } catch (_e) { /* next time */ }
  }

  _saveLog() {
    if (!this.pathFile || this._logT) return;
    this._logT = setTimeout(() => {
      this._logT = null;
      try { fs.writeFileSync(`${this.pathFile}.tmp`, JSON.stringify(this.log)); fs.renameSync(`${this.pathFile}.tmp`, this.pathFile); } catch (_e) { /* next time */ }
    }, 1000);
    if (this._logT.unref) this._logT.unref();
  }

  /** Does the model turn (pan-tilt)? A guess - the page's switch overrides it. */
  ptzGuess(sn) { return PTZ_MODELS.test(String(this.model(sn) || "")); }

  /** The camera's line as the page and the visits use it: {points, out, ptz, at, ref: {day, ir}} - or null. */
  get(sn) {
    const l = this.lines[sn];
    if (!l || !geo.clean(l)) return null;
    return { ...geo.clean(l), ptz: !!l.ptz, at: l.at || null, ref: { day: !!(l.ref && l.ref.day), ir: !!(l.ref && l.ref.ir) } };
  }

  /** The cameras with a line. */
  active() { return Object.keys(this.lines).filter((sn) => this.get(sn)); }

  /** Save a line ({points, out, ptz}) -> the line kept, or throws (code "invalid") when it isn't one. */
  set(sn, body) {
    const L = geo.clean(body);
    if (!L) { const e = new Error("a line needs at least two points apart"); e.code = "invalid"; throw e; }
    const was = this.lines[sn] || {};
    const ptz = body.ptz === undefined || body.ptz === null ? (was.ptz ?? this.ptzGuess(sn)) : !!body.ptz;
    this.lines[sn] = { ...L, ptz, at: this.now(), ref: was.ref || {} };
    this._save();
    return this.get(sn);
  }

  /** The line gone, with its reference pictures. */
  remove(sn) {
    const had = !!this.lines[sn];
    delete this.lines[sn];
    this._refs.delete(sn);
    for (const k of ["day", "ir"]) { const f = this.refFile(sn, k); if (f) { try { fs.unlinkSync(f); } catch (_e) { /* none */ } } }
    this._save();
    return had;
  }

  /** Where a reference picture is kept (the picture the line was drawn on). */
  refFile(sn, kind = "day") { return this.dir ? path.join(this.dir, "boundary", `${sn}-${kind}.jpg`) : null; }

  /** The picture the line was drawn on: copied from the camera's snapshot (`from`), the first time or when asked anew. */
  keepPicture(sn, from, kind = "day") {
    const to = this.refFile(sn, kind);
    if (!to || !from || !fs.existsSync(from)) return false;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    return true;
  }

  /** A reference picture for matching: the home position's frame (RGB w x h), kind "day" or "ir". */
  setRef(sn, kind, rgb, w, h) {
    const l = this.lines[sn];
    const g = gray(rgb, w, h);
    if (!l || !g) return false;
    l.ref = { ...(l.ref || {}), [kind]: { g: enc(g), at: this.now() } };
    this._refs.delete(sn);
    this._save();
    return true;
  }

  _refsOf(sn) {
    if (!this._refs.has(sn)) {
      const r = (this.lines[sn] || {}).ref || {};
      const d = (k) => { const g = r[k] && dec(r[k].g); return g && g.length === GW * GH ? edges(g) : null; };
      this._refs.set(sn, { day: d("day"), ir: d("ir") });
    }
    return this._refs.get(sn);
  }

  /**
   * For detect(): the camera's frames -> each frame's shift [dx, dy] (null: not known), or null when the camera has no line.
   * A camera that doesn't turn: no shift, except a frame after the camera switched its view (close to wide) - not known.
   * A turning one: each frame matched against its reference (a night frame against the night one when there is one).
   * A night frame matched surely at the home position (no shift) becomes the night reference when there is none yet (and a
   * day frame the day one, when the line was drawn on a night picture).
   */
  aligner(sn) {
    const line = this.get(sn);
    if (!line) return null;
    // (need: which frames have a person - only those are matched)
    return (frames, ir, views, w, h, need = null) => {
      const n = (frames || []).length;
      if (!line.ptz) return Array.from({ length: n }, (_v, i) => ((views || [])[i] ? null : [0, 0]));
      const refs = this._refsOf(sn);
      if (!refs.day && !refs.ir) return Array.from({ length: n }, () => null);  // (no picture to match: the line can't be placed)
      let learnt = false;
      return frames.map((rgb, i) => {
        if (need && !need[i]) return null;
        const g = gray(rgb, w, h);
        if (!g) return null;
        const e = edges(g), night = !!(ir && ir[i]);
        const ref = night ? refs.ir || refs.day : refs.day || refs.ir;
        const s = shiftOf(ref, e);
        // (the other light's reference learnt: a frame matched surely at the home position itself)
        const kind = night ? "ir" : "day";
        if (!refs[kind] && !learnt && s && s.dx === 0 && s.dy === 0) {
          learnt = true;
          this.setRef(sn, kind, rgb, w, h);
        }
        return s ? [Math.round(s.dx * 1e4) / 1e4, Math.round(s.dy * 1e4) / 1e4] : null;
      });
    };
  }

  /**
   * The persons' feet of one clip (detect's `people`), kept for the page's "where people walk" - in the picture the line
   * is drawn on (moved back by each frame's shift). Any camera: the line may be drawn later. Only the last 7 days.
   */
  record(sn, clip, start, people, visit = null) {
    const line = this.get(sn);
    for (const [k, t] of (people || []).entries()) {
      if (!t || !Array.isArray(t.path) || t.path.length < 2) continue;
      const feet = geo.feetOf(t.path, line);
      if (feet.filter(Boolean).length < 2) continue;
      this.log = this.log.filter((x) => !(x.clip === clip && x.k === k));
      this.log.push({ sn, clip, k, visit, at: Math.round((start || this.now()) + (t.path[0].t || 0) * 1000), t: t.path.map((p) => p.t), feet });
    }
    this._prune();
    this._saveLog();
  }

  _prune() {
    const old = this.now() - KEEP_DAYS * 864e5, per = new Map();
    this.log = this.log.filter((x) => x.at >= old).sort((a, b) => b.at - a.at).filter((x) => {
      const n = (per.get(x.sn) || 0) + 1;
      per.set(x.sn, n);
      return n <= KEEP_PER_CAM;
    });
  }

  /**
   * The persons' paths on a camera in the last 7 days: [{id, at, visit, feet, name}] - the kept ones, plus the visits'
   * own tracks (visits.json) of clips not kept here (from before the boundary existed). `visits`: the raw visits;
   * `nameOf(visit, clip, at)` the name a visit's track got (null: none).
   */
  paths(sn, { visits = [], nameOf = () => null } = {}) {
    this._prune();
    const old = this.now() - KEEP_DAYS * 864e5, seen = new Set(), out = [];
    for (const x of this.log) {
      if (x.sn !== sn) continue;
      seen.add(x.clip);
      out.push({ id: `${x.clip}-${x.k}`, at: x.at, visit: x.visit, feet: x.feet, name: x.visit ? nameOf(x.visit, x.clip, x.at) : null });
    }
    const line = this.get(sn);
    for (const v of visits || []) {
      for (const c of v.ptracks || []) {
        if (c.sn !== sn || seen.has(c.clip) || (c.start || v.start || 0) < old) continue;
        c.tracks.forEach((t, k) => {
          const feet = geo.feetOf(t.path, line);
          if (feet.filter(Boolean).length < 2) return;
          const at = Math.round((c.start || v.start) + (t.path[0].t || 0) * 1000);
          out.push({ id: `${c.clip}-${k}`, at, visit: v.id, feet, name: nameOf(v.id, c.clip, at) });
        });
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }

  stop() { if (this._logT) clearTimeout(this._logT); }
}

module.exports = { Boundaries, gray, edges, shiftOf, GW, GH, PTZ_MODELS };
