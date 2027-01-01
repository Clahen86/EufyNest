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
 * Grænser 2.0 (lines.js): several lines per camera, each with its kind (home, alert, kids, car, count). The reference
 * pictures and the pan-tilt switch belong to the camera; a camera's pictures go with its last line.
 *
 * Kept in DATA_DIR: boundaries.json ({v: 2, lines, cams: {sn: {ptz, ptz_by, ref, turns}}, auto, state, counts}),
 * boundary_paths.json (the persons' feet - and the moving cars' - on every camera, the last 7 days: for drawing the line
 * where people really walk, the suggestion and the editor's playback), and the reference pictures (boundary/<sn>-day.jpg).
 *
 * Automatic (each switch in auto, on the page's Grænser → Automatisk): the one-time suggestion of the drive's line
 * (suggest, on), a weekly re-check of the home lines (recheck, off) and finding a turning camera by itself (ptz, on).
 */
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const geo = require("../ui/boundary-geo");
const L = require("./lines");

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

const TURN_CELLS = 2;   // a fixed camera's frame matched this many cells off its picture: it turned
const TURNS_TO_PTZ = 2;  // clips seen turned before the camera counts as one that turns

class Boundaries extends EventEmitter {
  constructor({ dataDir = null, now = Date.now, model = () => null, zone = () => null, roles = () => ({}), cams = () => [], tracking = () => false } = {}) {
    super();
    this.dir = dataDir;
    this.now = now;
    this.model = model;  // sn -> the camera's model (for the pan-tilt guess)
    this.tracking = tracking;  // sn -> Eufy's motionTracking switch is on (the camera follows people: it turns)
    this.zone = zone;    // () -> the home's time zone (the counts' day)
    this.roles = roles;  // () -> {sn: role} (the suggestion prefers a camera watching outside)
    this.cams = cams;    // () -> every camera's sn
    this.file = dataDir ? path.join(dataDir, "boundaries.json") : null;
    this.pathFile = dataDir ? path.join(dataDir, "boundary_paths.json") : null;
    this.log = [];
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch (_e) { raw = null; }
    this.s = L.migrate(raw, { now: this.now() });
    if (raw && raw.v !== 2 && this.s.lines.length) this._save();  // (migrated once: kept in the new shape)
    try { const l = JSON.parse(fs.readFileSync(this.pathFile, "utf8")); this.log = Array.isArray(l) ? l : []; } catch (_e) { this.log = []; }
    this._refs = new Map();  // sn -> {day, ir}: the reference pictures' edges, decoded once
    this.alsoUses = () => false;  // sn -> something else drawn on the camera's picture (masks.js): its pictures stay, its frames are placed
  }

  /** (older callers: the lines by camera, read only) */
  get lines() { return Object.fromEntries(this.s.lines.map((l) => [l.sn, l])); }

  _save() {
    if (!this.file) return;
    try { fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s)); fs.renameSync(`${this.file}.tmp`, this.file); } catch (_e) { /* next time */ }
  }

  _changed() { this._save(); this.emit("lines", this.forHa()); }

  _saveLog() {
    if (!this.pathFile || this._logT) return;
    this._logT = setTimeout(() => {
      this._logT = null;
      try { fs.writeFileSync(`${this.pathFile}.tmp`, JSON.stringify(this.log)); fs.renameSync(`${this.pathFile}.tmp`, this.pathFile); } catch (_e) { /* next time */ }
    }, 1000);
    if (this._logT.unref) this._logT.unref();
  }

  /** Does the model turn (pan-tilt), or does Eufy say it follows people (motionTracking)? A guess - the page's switch overrides it. */
  ptzGuess(sn) {
    if (PTZ_MODELS.test(String(this.model(sn) || ""))) return true;
    try { return !!this.tracking(sn); } catch (_e) { return false; }
  }

  _cam(sn) { return this.s.cams[sn] || (this.s.cams[sn] = {}); }

  /** Does the camera turn: the switch (by hand, or found by itself), else the model's guess. */
  ptzOf(sn) { const c = this.s.cams[sn]; return c && c.ptz !== undefined ? !!c.ptz : this.ptzGuess(sn); }

  /** The camera's pan-tilt switch set by hand (never changed by itself after that). */
  setPtz(sn, on) {
    const c = this._cam(sn);
    if (c.ptz === !!on && c.ptz_by === "user") return;
    c.ptz = !!on;
    c.ptz_by = "user";
    this._changed();
  }

  _view(l) {
    const c = this.s.cams[l.sn] || {};
    return { ...l, notify: { ...l.notify, targets: [...l.notify.targets] }, persons: [...l.persons], points: l.points.map((p) => [...p]),
             ptz: this.ptzOf(l.sn), ptz_by: c.ptz_by || null, count: l.kind === "count" ? this.today(l.id) : undefined,
             better: (this.s.state.recheck || {})[l.id] || null };
  }

  /** Every line, as the page shows them. */
  list() { return this.s.lines.map((l) => this._view(l)); }

  line(id) { const l = this.s.lines.find((x) => x.id === id); return l ? this._view(l) : null; }

  linesOf(sn, kinds = null) { return this.s.lines.filter((l) => l.sn === sn && l.enabled && (!kinds || kinds.has(l.kind))); }

  _home(sn) { return this.s.lines.find((l) => l.sn === sn && l.kind === "home") || null; }

  /** The camera's home line (enabled) as the visits and presence use it: {id, points, out, ptz, at, ref: {day, ir}} - or null. */
  get(sn) {
    const l = this._home(sn);
    if (!l || !l.enabled || !geo.clean(l)) return null;
    const c = this.s.cams[sn] || {};
    return { ...geo.clean(l), id: l.id, ptz: this.ptzOf(sn), at: l.at || null, ref: { day: !!(c.ref && c.ref.day), ir: !!(c.ref && c.ref.ir) } };
  }

  /** The cameras with an enabled home line (presence.py: with one, away needs the feet crossing it outwards). */
  active() { return [...new Set(this.s.lines.filter((l) => l.kind === "home" && l.enabled).map((l) => l.sn))].filter((sn) => this.get(sn)); }

  /** A camera has any enabled line (its frames are then placed on the line's picture). */
  hasAny(sn) { return this.s.lines.some((l) => l.sn === sn && l.enabled); }

  /** A new line -> the line kept; throws {code: "invalid"|"exists"|"full"}. One home line per camera. */
  create(body) {
    const l = L.cleanLine(body, null, { now: this.now() });
    if (l.kind === "home" && this._home(l.sn)) { const e = new Error("the camera has a home line"); e.code = "exists"; throw e; }
    if (this.s.lines.length >= L.MAX_LINES) { const e = new Error("too many lines"); e.code = "full"; throw e; }
    this.s.lines.push(l);
    const cam = this._cam(l.sn);
    if (body && body.ptz !== undefined && body.ptz !== null) { cam.ptz = !!body.ptz; cam.ptz_by = "user"; }
    else if (cam.ptz === undefined) cam.ptz = this.ptzGuess(l.sn);  // (the model's guess kept: the same after a restart)
    if (l.kind === "home" && this.s.state.suggested && !this.s.state.answer) this.s.state.answer = "drawn";  // (a line drawn: no suggestion anymore)
    this._changed();
    return this._view(l);
  }

  /** A line changed (what the body says) -> the line kept, or null when there is none; throws {code: "invalid"}. */
  update(id, body) {
    const i = this.s.lines.findIndex((x) => x.id === id);
    if (i < 0) return null;
    const { kind: _k, sn: _s, ...rest } = body || {};  // (a line keeps its kind and camera)
    const l = L.cleanLine(rest, this.s.lines[i], { now: this.now() });
    this.s.lines[i] = l;
    if (body && body.ptz !== undefined && body.ptz !== null) { const c = this._cam(l.sn); if (c.ptz !== !!body.ptz || c.ptz_by !== "user") { c.ptz = !!body.ptz; c.ptz_by = "user"; } }
    if (body && body.points && this.s.state.recheck) delete this.s.state.recheck[id];  // (moved: the badge goes)
    this._changed();
    return this._view(l);
  }

  /** A line gone - and the camera's pictures with its last line. */
  delete(id) {
    const l = this.s.lines.find((x) => x.id === id);
    if (!l) return false;
    this.s.lines = this.s.lines.filter((x) => x !== l);
    delete this.s.counts[id];
    if (this.s.state.recheck) delete this.s.state.recheck[id];
    if (!this.s.lines.some((x) => x.sn === l.sn) && !this.alsoUses(l.sn)) this._dropPictures(l.sn);
    this._changed();
    return true;
  }

  _dropPictures(sn) {
    this._refs.delete(sn);
    const c = this.s.cams[sn];
    if (c) delete c.ref;
    for (const k of ["day", "ir"]) { const f = this.refFile(sn, k); if (f) { try { fs.unlinkSync(f); } catch (_e) { /* none */ } } }
  }

  /** (older callers) Save the camera's home line ({points, out, ptz}) -> the line kept, or throws (code "invalid"). */
  set(sn, body) {
    const was = this._home(sn);
    const b = { ...(body || {}) };
    if (b.ptz === undefined || b.ptz === null) delete b.ptz;
    if (was) this.update(was.id, b);
    else this.create({ ...b, sn, kind: "home" });
    return this.get(sn);
  }

  /** (older callers) The camera's home line gone. */
  remove(sn) {
    const was = this._home(sn);
    return was ? this.delete(was.id) : false;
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
    const g = gray(rgb, w, h);
    if (!(this.s.lines.some((l) => l.sn === sn) || this.alsoUses(sn)) || !g) return false;
    const c = this._cam(sn);
    c.ref = { ...(c.ref || {}), [kind]: { g: enc(g), at: this.now() } };
    this._refs.delete(sn);
    this._save();
    return true;
  }

  _refsOf(sn) {
    if (!this._refs.has(sn)) {
      const r = (this.s.cams[sn] || {}).ref || {};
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
   * Found by itself (auto.ptz, the switch never set by hand): a fixed camera whose frames match its picture clearly moved,
   * in two clips, turns - its switch goes on (the next clips are matched).
   */
  aligner(sn) {
    if (!this.hasAny(sn) && !this.alsoUses(sn)) return null;
    const ptz = this.ptzOf(sn);
    // (need: which frames have a person or a car - only those are matched)
    return (frames, ir, views, w, h, need = null) => {
      const n = (frames || []).length;
      if (!ptz) {
        const fixed = Array.from({ length: n }, (_v, i) => ((views || [])[i] ? null : [0, 0]));
        try { this._watchTurn(sn, frames, ir, w, h, need); } catch (_e) { /* only a guess */ }
        return fixed;
      }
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

  /** A fixed camera's clip: did it turn? Three of its frames (with someone on) matched against the line's picture. */
  _watchTurn(sn, frames, ir, w, h, need) {
    const c = this.s.cams[sn] || {};
    if (!this.s.auto.ptz || c.ptz_by === "user") return false;
    const refs = this._refsOf(sn);
    if (!refs.day && !refs.ir) return false;
    const idx = (frames || []).map((_f, i) => i).filter((i) => !need || need[i]);
    if (!idx.length) return false;
    const pick = [...new Set([idx[0], idx[Math.floor(idx.length / 2)], idx[idx.length - 1]])];
    let turned = false;
    for (const i of pick) {
      const g = gray(frames[i], w, h);
      if (!g) continue;
      const night = !!(ir && ir[i]), ref = night ? refs.ir || refs.day : refs.day || refs.ir;
      const s = shiftOf(ref, edges(g));
      if (s && (Math.abs(s.dx * GW) >= TURN_CELLS || Math.abs(s.dy * GH) >= TURN_CELLS)) { turned = true; break; }
    }
    if (!turned) return false;
    const cam = this._cam(sn);
    cam.turns = (cam.turns || 0) + 1;
    if (cam.turns >= TURNS_TO_PTZ) {
      cam.ptz = true;
      cam.ptz_by = "auto";
      console.log(`boundary: camera …${String(sn).slice(-4)} turns (seen in ${cam.turns} clips) - its line now moves with the view`);
      this._changed();
    } else this._save();
    return true;
  }

  /**
   * The persons' feet of one clip (detect's `people`), kept for the page's "where people walk" - in the picture the line
   * is drawn on (moved back by each frame's shift). Any camera: the line may be drawn later. Only the last 7 days.
   * The moving cars (detect's `cars`, parked ones already gone) too, marked car - for a car line.
   * Each count line on the camera counts the persons' crossings here (once per clip and person).
   */
  record(sn, clip, start, people, visit = null, cars = null) {
    const line = this.get(sn);
    const t0 = start || this.now();
    let added = 0;
    for (const [k, t] of (people || []).entries()) {
      if (!t || !Array.isArray(t.path) || t.path.length < 2) continue;
      const feet = geo.feetOf(t.path, line);
      if (feet.filter(Boolean).length < 2) continue;
      this.log = this.log.filter((x) => !(x.clip === clip && x.k === k));
      this.log.push({ sn, clip, k, visit, at: Math.round(t0 + (t.path[0].t || 0) * 1000), t: t.path.map((p) => p.t), feet });
      added += 1;
      this._count(sn, clip, k, t.path, t0);
    }
    for (const [j, c] of (cars || []).entries()) {
      if (!c || !Array.isArray(c.frames)) continue;
      const ts = Array.isArray(c.ts) ? c.ts : c.frames.map((_b, i) => i);
      const path = c.frames.map((box, i) => (box ? { t: ts[i], box, ...(c.offs ? { off: c.offs[i] === undefined ? null : c.offs[i] } : {}) } : { box: null }));
      const feet = geo.feetOf(path, null);
      if (feet.filter(Boolean).length < 2) continue;
      const k = `c${j}`;
      this.log = this.log.filter((x) => !(x.clip === clip && x.k === k));
      this.log.push({ sn, clip, k, car: true, visit, at: Math.round(t0 + (ts.find((_x, i) => c.frames[i]) || 0) * 1000), t: ts, feet });
    }
    if (added) {
      const st = this.s.state;
      st.first = st.first || {};
      if (!st.first[sn]) { st.first[sn] = this.now(); this._save(); }
    }
    this._prune();
    this._saveLog();
  }

  /** A count line's crossings by one person of a clip: counted once (re-reading the same clip counts nothing more). */
  _count(sn, clip, k, path, t0) {
    const lines = this.linesOf(sn, new Set(["count"]));
    if (!lines.length) return;
    let changed = false;
    for (const l of lines) {
      if (this.ptzOf(sn) && !path.some((x) => x.off !== undefined)) continue;
      const feet = geo.feetOf(path, l);
      geo.crossings(feet, l).forEach((c, n) => {
        const key = `${l.id}|${clip}|${k}|${n}`;
        if (this.s.counted.includes(key)) return;
        this.s.counted.push(key);
        this.count(l.id, c.dir, Math.round(t0 + (path[c.i].t || 0) * 1000), false);
        changed = true;
      });
    }
    if (this.s.counted.length > 800) this.s.counted = this.s.counted.slice(-800);
    if (changed) this._changed();
  }

  /** One crossing counted on a count line (dir "out"|"in", at ms) - the day is the home's own (from local midnight). */
  count(id, dir, at = this.now(), tell = true) {
    const day = L.dayOf(at, this.zone()), today = L.dayOf(this.now(), this.zone());
    if (day !== today) return false;  // (an old clip read late: not today's)
    const was = this.s.counts[id];
    const c = was && was.day === today ? was : { day: today, in: 0, out: 0, last: null };
    c[dir === "out" ? "out" : "in"] += 1;
    c.last = { dir: dir === "out" ? "out" : "in", at };
    this.s.counts[id] = c;
    if (tell) this._changed();
    return true;
  }

  /** A count line's crossings today: {day, in, out, total, last} - nothing yet today (or since midnight): zeros. */
  today(id) {
    const today = L.dayOf(this.now(), this.zone()), c = this.s.counts[id];
    const x = c && c.day === today ? c : { day: today, in: 0, out: 0, last: null };
    return { day: x.day, in: x.in, out: x.out, total: x.in + x.out, last: x.last || null };
  }

  /** What Home Assistant hears of the lines: their settings, a count line's today. */
  forHa() {
    return this.s.lines.map((l) => ({ id: l.id, sn: l.sn, name: l.name, kind: l.kind, enabled: l.enabled, dir: l.dir, night_only: l.night_only,
                                      notify: { on: l.notify.on, targets: [...l.notify.targets] }, persons: [...l.persons],
                                      ...(l.kind === "count" ? { count: this.today(l.id) } : {}) }));
  }

  _prune() {
    const old = this.now() - KEEP_DAYS * 864e5, per = new Map();
    this.log = this.log.filter((x) => x.at >= old).sort((a, b) => b.at - a.at).filter((x) => {
      const key = `${x.sn}${x.car ? "c" : ""}`, n = (per.get(key) || 0) + 1;
      per.set(key, n);
      return n <= KEEP_PER_CAM;
    });
  }

  /**
   * The persons' paths on a camera in the last 7 days: [{id, at, visit, feet, t, name}] - the kept ones, plus the visits'
   * own tracks (visits.json) of clips not kept here (from before the boundary existed). `visits`: the raw visits;
   * `nameOf(visit, clip, at)` the name a visit's track got (null: none). cars: the moving cars' paths instead.
   */
  paths(sn, { visits = [], nameOf = () => null, cars = false } = {}) {
    this._prune();
    const old = this.now() - KEEP_DAYS * 864e5, seen = new Set(), out = [];
    for (const x of this.log) {
      if (x.sn !== sn || !!x.car !== !!cars) continue;
      seen.add(x.clip);
      out.push({ id: `${x.clip}-${x.k}`, at: x.at, visit: x.visit, feet: x.feet, t: x.t, name: x.visit && !cars ? nameOf(x.visit, x.clip, x.at) : null });
    }
    if (cars) return out.sort((a, b) => b.at - a.at);
    const line = this.get(sn);
    for (const v of visits || []) {
      for (const c of v.ptracks || []) {
        if (c.sn !== sn || seen.has(c.clip) || (c.start || v.start || 0) < old) continue;
        c.tracks.forEach((t, k) => {
          const feet = geo.feetOf(t.path, line);
          if (feet.filter(Boolean).length < 2) return;
          const at = Math.round((c.start || v.start) + (t.path[0].t || 0) * 1000);
          out.push({ id: `${c.clip}-${k}`, at, visit: v.id, feet, t: t.path.map((p) => p.t), name: nameOf(v.id, c.clip, at) });
        });
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /* ---------- automatic ---------- */

  /** The automatic parts' switches: {suggest, recheck, ptz}. */
  auto() { return { ...this.s.auto }; }

  setAuto(patch) {
    for (const k of ["suggest", "recheck", "ptz"]) if (patch && patch[k] !== undefined) this.s.auto[k] = !!patch[k];
    this._changed();
    return this.auto();
  }

  /** The one-time suggestion as the page shows it: {sn, points, out, caught, n, at, sent} - null when none waits (answered). */
  pending() {
    const st = this.s.state;
    return st.suggested && !st.answer ? { ...st.suggested } : null;
  }

  /**
   * After new walks: is it time for the one suggestion (lines.js suggestion)? Kept, and told once ("suggest") - Home
   * Assistant sends the one notification. Also the weekly re-check, when on. -> the suggestion made now, or null.
   */
  check({ visits = [] } = {}) {
    const now = this.now(), st = this.s.state;
    let made = null;
    const pathsOf = (sn) => this.paths(sn, { visits });
    if (!st.suggested && !st.answer && this.s.auto.suggest && !(this._sugAt && now - this._sugAt < 30 * 60e3)) {
      this._sugAt = now;  // (looked for at most every half hour)
      const s = L.suggestion({ auto: this.s.auto, state: st, lines: this.s.lines, cams: this.cams(), roles: this.roles() || {}, pathsOf, now });
      if (s) {
        st.suggested = { ...s, at: now, sent: false };
        made = st.suggested;
        this._save();
        console.log(`boundary: a line suggested for camera …${String(s.sn).slice(-4)} (catches ${s.caught} of ${s.n} walks)`);
        this.emit("suggest", { ...made });
      }
    }
    if (this.s.auto.recheck && now - (st.recheck_at || 0) >= 7 * 864e5 && this.s.lines.some((l) => l.kind === "home" && l.enabled)) {
      st.recheck_at = now;
      st.recheck = L.recheck({ lines: this.s.lines, pathsOf, now });
      this._changed();
    }
    return made;
  }

  /** The suggestion answered: "use" (a home line made from it), "refuse" (never asked again) or "sent" (notified). */
  answer(what) {
    const st = this.s.state, s = st.suggested;
    if (what === "sent") { if (s) { s.sent = true; this._save(); } return null; }
    if (!s || st.answer) return null;
    let line = null;
    if (what === "use") {
      st.answer = "used";
      if (!this._home(s.sn)) line = this.create({ sn: s.sn, kind: "home", points: s.points, out: s.out });
    } else st.answer = "refused";
    this._changed();
    return line;
  }

  /** A re-check's better line dismissed (or taken: the line moved). */
  dismissBetter(id) { if (this.s.state.recheck && this.s.state.recheck[id]) { delete this.s.state.recheck[id]; this._changed(); } }

  stop() { if (this._logT) clearTimeout(this._logT); }
}

module.exports = { Boundaries, gray, edges, shiftOf, GW, GH, PTZ_MODELS };
