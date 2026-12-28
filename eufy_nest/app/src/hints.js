"use strict";
/**
 * "Sandsynligvis <navn>" when the face can't be used (turned away, dark, no clip): small clues learnt from visits where the
 * name WAS sure - the face always wins, these only fill in.
 *  - height: where the top of the head is on each camera when someone stands close (the median of their visits)
 *  - clothes: a light colour histogram of the person's body, kept for the same day only (forgotten the next)
 *  - habits: which camera, time of day and weekday each person usually comes
 *  - car: a saved car that just arrived, and who usually comes with it
 *  - look (re-ID, recognition Normal/Høj): a print of the whole person, body and clothes - strong the same day, some help after
 *  - presence: someone already home is less likely to be the one arriving
 * Each sure visit's clues are logged by visit, so a correction ("Ikke Bo?") takes all of them back.
 * Everything is computed on what was fetched anyway (the clip's best person frame) - no extra camera wakes. Kept in /data.
 */
const fs = require("node:fs");

const MAX_HEIGHTS = 20, MAX_CLOTHES = 6, NEAR_AREA = 0.04, MAX_LOOK = 30;
// the re-ID model the body prints come from: a print from another model (ViT-Tiny before 0.24) can't be compared - dropped
const REID_MODEL = "osnet_ain_x1_0";
// OSNet-AIN cosine on this household's clips (43 crops, 7 clips): different persons mostly 0.3-0.55 (99 % under 0.63, max
// 0.69); the same person in one clip mostly 0.6-0.9, across visits never under 0.55. So: sure above 0.72 (no different pair
// got there), likely above 0.65 (0.6 % of different pairs), another day only above 0.75 (other clothes), unlike under 0.4
const LOOK = { sure: 0.72, likely: 0.65, anyDay: 0.75, unlike: 0.4 };

function median(a) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; }
function day(ms) { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }
function slot(ms) { const d = new Date(ms); return `${Math.floor(d.getHours() / 3)}|${d.getDay()}`; }  // 3-hour bucket and weekday

/** RGB bytes -> a 4x4x4 colour histogram (64 numbers, summing to 1). */
function histogram(rgb) {
  const h = new Array(64).fill(0);
  const n = Math.floor(rgb.length / 3);
  for (let i = 0; i < n; i++) h[(rgb[3 * i] >> 6) * 16 + (rgb[3 * i + 1] >> 6) * 4 + (rgb[3 * i + 2] >> 6)] += 1;
  return h.map((x) => x / Math.max(1, n));
}

/** How alike two re-ID prints are (both unit length): -1..1. */
function cosine(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * (b[i] || 0); return s; }

/** How alike two histograms are: 0..1 (their overlap). */
function overlap(a, b) { let s = 0; for (let i = 0; i < 64; i++) s += Math.min(a[i] || 0, b[i] || 0); return s; }

class Hints {
  constructor({ file = null, now = Date.now } = {}) {
    this.file = file;
    this.now = now;
    this.d = { height: {}, clothes: { day: null, by: {} }, habits: {}, cars: {}, look: {}, byVisit: {} };
    if (file) { try { this.d = { ...this.d, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch (_e) { /* first start */ } }
    delete this.d.gait;  // (gait was taken out in 0.24: what it learnt is let go)
    this.d.look = this.d.look || {};
    this._lookModel();
    this.d.byVisit = this.d.byVisit || {};
  }

  /** Body prints from another re-ID model taken out (and their visits' "learnt" marks, so they can be learnt again). */
  _lookModel() {
    let gone = false;
    for (const name of Object.keys(this.d.look)) {
      const keep = (this.d.look[name] || []).filter((l) => l && l.m === REID_MODEL);
      if (keep.length !== (this.d.look[name] || []).length) gone = true;
      if (keep.length) this.d.look[name] = keep; else delete this.d.look[name];
    }
    if (!gone) return;
    for (const log of Object.values(this.d.byVisit || {})) for (const mine of Object.values(log || {})) if (mine && mine.look) delete mine.look;
    this._save();
  }

  _save() {
    if (!this.file) return;
    try { fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.d)); fs.renameSync(`${this.file}.tmp`, this.file); } catch (_e) { /* memory */ }
  }

  _today() {
    const today = day(this.now());
    if (this.d.clothes.day !== today) this.d.clothes = { day: today, by: {} };  // (yesterday's clothes forgotten)
    return this.d.clothes.by;
  }

  /**
   * A visit whose name is sure (a face, Eufy's name, or a person's own answer): its clues learnt for that name. With
   * `visit`, what was learnt is logged under it (once per visit and name) - unlearn() takes it back.
   */
  learn(name, { sn, at, box = null, hist = null, plates = [], look = null, visit = null } = {}) {
    if (!name) return;
    const log = visit ? (this.d.byVisit[visit] = this.d.byVisit[visit] || {}) : null;
    if (log && log[name] && !(look && !log[name].look)) return;  // (this visit's clues are in already)
    const mine = log ? (log[name] = log[name] || {}) : {};
    if (!mine.done) {
      if (sn && box && (box[2] - box[0]) * (box[3] - box[1]) >= NEAR_AREA) {
        const h = ((this.d.height[name] = this.d.height[name] || {})[sn] = this.d.height[name][sn] || []);
        const v = Math.round(box[0] * 1000) / 1000;
        h.push(v);
        while (h.length > MAX_HEIGHTS) h.shift();
        mine.height = [sn, v];
      }
      if (hist) { const c = (this._today()[name] = this._today()[name] || []); c.push(hist); while (c.length > MAX_CLOTHES) c.shift(); mine.clothes = true; }
      if (sn && at) { const hb = (this.d.habits[name] = this.d.habits[name] || {}); const k = `${sn}|${slot(at)}`; hb[k] = (hb[k] || 0) + 1; mine.habit = k; }
      for (const p of plates || []) { const c = (this.d.cars[p] = this.d.cars[p] || {}); c[name] = (c[name] || 0) + 1; }
      if ((plates || []).length) mine.plates = [...plates];
      mine.done = true;
    }
    if (look && !mine.look) {
      const l = (this.d.look[name] = this.d.look[name] || []);
      l.push({ p: look, day: day(at || this.now()), visit, m: REID_MODEL });
      while (l.length > MAX_LOOK) l.shift();
      mine.look = true;
    }
    if (log) {
      const keys = Object.keys(this.d.byVisit);
      for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete this.d.byVisit[k];
    }
    this._save();
  }

  /** "Ikke Bo?": every clue this visit taught Bo is taken back (height, clothes today, habit, car, body). */
  unlearn(visit, name) {
    const mine = ((this.d.byVisit[visit] || {})[name]);
    if (!mine) return false;
    if (mine.height) {
      const h = ((this.d.height[name] || {})[mine.height[0]]) || [];
      const i = h.lastIndexOf(mine.height[1]);
      if (i >= 0) h.splice(i, 1);
    }
    if (mine.clothes) { const c = this._today()[name]; if (c && c.length) c.pop(); }
    if (mine.habit) { const hb = this.d.habits[name] || {}; if (hb[mine.habit] > 1) hb[mine.habit] -= 1; else delete hb[mine.habit]; }
    for (const p of mine.plates || []) { const c = this.d.cars[p] || {}; if (c[name] > 1) c[name] -= 1; else delete c[name]; }
    if (mine.look) this.d.look[name] = (this.d.look[name] || []).filter((l) => l.visit !== visit);
    delete this.d.byVisit[visit][name];
    this._save();
    return true;
  }

  /**
   * The likeliest of `names` for a visit without a usable face, or null when the clues aren't clear enough.
   * -> {name, score, why: [..]} | null
   */
  suggest(names, clues = {}) {
    const scores = this.scores(names, clues);
    const [a, b] = scores;
    if (!a || a.score < 1.5 || (b && a.score - b.score < 0.7)) return null;
    return a;
  }

  /**
   * One scored vote per name over every clue: height, clothes today, habits, the car that just arrived, body and clothes,
   * and who is already home. -> [{name, score, why}] best first. `why` lists the clues that spoke for the name.
   */
  scores(names, { sn, at, box = null, hist = null, plates = [], look = null, home = [] } = {}) {
    const thisDay = day(at || this.now());
    return names.map((name) => {
      let s = 0;
      const why = [];
      const hs = box && sn && (((this.d.height[name] || {})[sn]) || []);
      if (hs && hs.length >= 3 && (box[2] - box[0]) * (box[3] - box[1]) >= NEAR_AREA) {
        const d = Math.abs(box[0] - median(hs));
        if (d < 0.04) { s += 1; why.push("height"); } else if (d < 0.08) s += 0.4; else s -= 0.6;
      }
      const today = this._today()[name] || [];
      if (hist && today.length) {
        const o = Math.max(...today.map((x) => overlap(x, hist)));
        if (o > 0.75) { s += 1.5; why.push("clothes"); } else if (o > 0.6) s += 0.6;
      }
      const hb = this.d.habits[name] || {};
      const total = Object.values(hb).reduce((a, b) => a + b, 0);
      if (total >= 3 && sn && at) {
        const p = (hb[`${sn}|${slot(at)}`] || 0) / total;
        if (p > 0) { s += Math.min(1, p * 3); if (p > 0.2) why.push("habit"); }
      }
      for (const p of plates || []) {
        const c = this.d.cars[p] || {};
        const all = Object.values(c).reduce((a, b) => a + b, 0);
        if (all >= 2 && c[name]) { s += c[name] / all; if (c[name] / all > 0.5) why.push("car"); }
      }
      const looks = (this.d.look[name] || []).filter((l) => l.m === REID_MODEL);
      if (look && looks.length) {
        // the whole person, body and clothes: the same day it's nearly as good as a face; after that, build and style
        const same = Math.max(-1, ...looks.filter((l) => l.day === thisDay).map((l) => cosine(l.p, look)));
        const any = Math.max(-1, ...looks.map((l) => cosine(l.p, look)));
        if (same > LOOK.sure) { s += 2; why.push("look"); } else if (same > LOOK.likely) { s += 1; why.push("look"); }
        else if (any > LOOK.anyDay) { s += 0.8; why.push("look"); } else if (any > -1 && any < LOOK.unlike) s -= 0.4;
      }
      if ((home || []).includes(name)) s -= 0.5;  // already home: less likely the one arriving
      return { name, score: Math.round(s * 100) / 100, why };
    }).sort((a, b) => b.score - a.score);
  }
}

module.exports = { Hints, histogram, overlap, median, cosine, REID_MODEL, LOOK };
