"use strict";
/**
 * "Sandsynligvis <navn>" when the face can't be used (turned away, dark, no clip): small clues learnt from visits where the
 * name WAS sure - the face always wins, these only fill in.
 *  - height: each camera learns how tall people look where they stand (box height against where the feet are: further
 *    off = higher up in the picture = smaller), from the sure names; a person is then their size against that camera's
 *    average - wherever they stand. Under 5 samples on a camera: as before, where the top of the head is when someone
 *    stands close (the median of their visits)
 *  - clothes: a light colour histogram of the person's body, kept for the same day only (forgotten the next)
 *  - habits: which camera, time of day and weekday each person usually comes
 *  - car: a saved car that just arrived, and who usually comes with it
 *  - look (re-ID): a print of the whole person, body and clothes, read through the household layer (household.js) learnt
 *    from the sure visits' prints. OSNet-AIN (every level) only says "sandsynligvis"; SigLIP2 (Normal/Høj, only when the
 *    face is missing) may give a sure name when its two views agree (body())
 *  - presence: someone already home is less likely to be the one arriving
 * Each sure visit's clues are logged by visit, so a correction ("Ikke Bo?") takes all of them back.
 * Everything is computed on what was fetched anyway (the clip's best person frame) - no extra camera wakes. Kept in /data.
 */
const fs = require("node:fs");

const { Layer } = require("./household");

const MAX_HEIGHTS = 20, MAX_CLOTHES = 6, NEAR_AREA = 0.04, MAX_LOOK = 30;
// height per camera: at most 60 samples a camera (newest kept), at least 5 before it is used, 2 of the person there; a box
// under a tenth of the picture tall (too far off to tell) or with the head cut off by the top edge is never a sample
const SIZE = { max: 60, minCam: 5, minPerson: 2, minH: 0.1, edge: 0.01 };
// the re-ID models the body prints come from: a print from another model (ViT-Tiny before 0.24) can't be compared - dropped
const REID_MODEL = "osnet_ain_x1_0";
const STRONG_MODEL = require("./siglip").MODEL_ID;  // SigLIP2 person re-ID, int8 (quantize.js) - a new quantiser = a new id
// prints kept per person and day: newest first, at most 30 a person; a few a day, so one long day can't fill it - and
// SigLIP2 (1 s a crop) runs on at most 2 sure visits a person a day just to learn
const PER_DAY = { [REID_MODEL]: 3, [STRONG_MODEL]: 2 };
// Fixed cosine thresholds are gone (0.24's 0.72/0.65/0.75 for OSNet were too high: test 3, 2026-12-29 - different people
// at most ~0.68, the same person on another visit median 0.50-0.55 - so they almost never spoke). The household layer's
// threshold comes from the household's own prints (household.js); these are only its floors, in the layer's space:
//  - floor: the likeness never needed below 0.1 (different people sit around 0 once centred and whitened)
//  - minLead: ahead of the next person by at least 0.05
//  - minPairs: at least 10 likenesses between prints of different people (2 persons, a few visits) before it says anything
// A sure name (SigLIP2 only) also needs: the plain and the "nuisance-free" view agree (test 3: nuis5 18 right / 0 wrong / 6
// none of 24), the person's prints from 2+ visits, and the plain cosine >= 0.5 (test 2's fixed 0.50/0.10: 15/1/8).
// OSNet's layer names a person only with prints from 2+ of their visits (1 visit: no better than raw, test 3).
const LOOK = { floor: 0.1, minLead: 0.05, minPairs: 10, sureRaw: 0.5, sureVisits: 2, osnetVisits: 2,
               unlike: 0.4 };  // (unlike: across.js - the same person on another camera, see there)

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
    this.d = { height: {}, size: {}, clothes: { day: null, by: {} }, habits: {}, cars: {}, look: {}, strong: {}, byVisit: {} };
    if (file) { try { this.d = { ...this.d, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch (_e) { /* first start */ } }
    delete this.d.gait;  // (gait was taken out in 0.24: what it learnt is let go)
    this.d.look = this.d.look || {};
    this.d.strong = this.d.strong || {};
    this._layers = {};  // the household layers (look, strong), fitted again when their prints change
    this._lookModel();
    this.d.byVisit = this.d.byVisit || {};
    this.d.size = this.d.size || {};
  }

  /**
   * A camera's size model from its samples: the expected box height where the feet are (a straight line - a camera
   * looking down a path sees people smaller the higher up their feet are). Feet nearly always on one line (a doorbell's
   * close-up is cut at the bottom): one average height. -> (feet) => expected height | null (too few samples)
   */
  _sizeModel(sn) {
    const l = (this.d.size || {})[sn] || [];
    if (l.length < SIZE.minCam) return null;
    const mf = l.reduce((a, x) => a + x.f, 0) / l.length, mh = l.reduce((a, x) => a + x.h, 0) / l.length;
    const vf = l.reduce((a, x) => a + (x.f - mf) ** 2, 0) / l.length;
    const k = vf < 0.0025 ? 0 : l.reduce((a, x) => a + (x.f - mf) * (x.h - mh), 0) / l.length / vf;
    return (f) => { const e = mh + k * (f - mf); return e > 0.05 ? e : null; };
  }

  /** A box as a size sample: {f: where the feet are, h: how tall} - or null (too small, head cut off). */
  _sample(box) {
    if (!box) return null;
    const h = box[2] - box[0];
    if (h < SIZE.minH || box[0] < SIZE.edge) return null;
    return { f: Math.round(box[2] * 1000) / 1000, h: Math.round(h * 1000) / 1000 };
  }

  /** How tall `name` looks on this camera against its average (1 = average; 2+ samples there) -> number | null */
  _sizeOf(name, sn, model) {
    const r = ((this.d.size || {})[sn] || []).filter((x) => x.n === name).map((x) => { const e = model(x.f); return e ? x.h / e : null; }).filter((x) => x != null);
    return r.length >= SIZE.minPerson ? median(r) : null;
  }

  /** Body prints from another re-ID model taken out (and their visits' "learnt" marks, so they can be learnt again). */
  _lookModel() {
    let gone = false;
    for (const [kind, model] of [["look", REID_MODEL], ["strong", STRONG_MODEL]]) {
      let lost = false;
      for (const name of Object.keys(this.d[kind])) {
        const keep = (this.d[kind][name] || []).filter((l) => l && l.m === model);
        if (keep.length !== (this.d[kind][name] || []).length) lost = true;
        if (keep.length) this.d[kind][name] = keep; else delete this.d[kind][name];
      }
      if (!lost) continue;
      gone = true;
      for (const log of Object.values(this.d.byVisit || {})) for (const mine of Object.values(log || {})) if (mine && mine[kind]) delete mine[kind];
    }
    if (gone) this._save();
  }

  /** The household layer of one kind of print ("look" OSNet, "strong" SigLIP2), fitted when its prints changed. */
  _layer(kind) {
    if (!this._layers[kind]) {
      const items = [];
      for (const [name, list] of Object.entries(this.d[kind] || {})) for (const l of list || []) items.push({ name, p: l.p, visit: l.visit || l.day });
      this._layers[kind] = new Layer(items, { floor: LOOK.floor, minLead: LOOK.minLead, minPairs: LOOK.minPairs });
    }
    return this._layers[kind];
  }

  /** How many different visits (or days) a person's prints of one kind come from. */
  _visits(kind, name) { return new Set((this.d[kind][name] || []).map((l) => l.visit || l.day)).size; }

  /** Room today for one more SigLIP2 print of this person (at most 2 a day): only then is it worth reading for learning. */
  wantsStrong(name, at = null) {
    const today = day(at || this.now());
    return !!name && (this.d.strong[name] || []).filter((l) => l.day === today).length < PER_DAY[STRONG_MODEL];
  }

  /** A body print kept for a name (newest first, capped a day and in all). -> true when kept */
  _keep(kind, model, name, p, at, visit) {
    const l = (this.d[kind][name] = this.d[kind][name] || []);
    const today = day(at || this.now());
    if (l.filter((x) => x.day === today).length >= PER_DAY[model]) return false;
    l.push({ p, day: today, visit, m: model });
    while (l.length > MAX_LOOK) l.shift();
    delete this._layers[kind];
    return true;
  }

  /**
   * Who the body prints say it is, through the household layer: SigLIP2 first (when there is one), else OSNet.
   * -> {name, sure, model, sim} | null. Only names in `names` (someone else learnt: nobody of these).
   */
  body(names, { look = null, strong = null } = {}) {
    if (strong && strong.length) {
      const L = this._layer("strong");
      const d = L.decide(strong, "wccn");
      if (d) {
        if (!names.includes(d.name)) return null;
        const n = L.decide(strong, "nuis");
        const sure = !!(n && n.name === d.name && this._visits("strong", d.name) >= LOOK.sureVisits && L.rawBest(strong, d.name) >= LOOK.sureRaw);
        return { name: d.name, sure, model: STRONG_MODEL, sim: d.sim };
      }
    }
    if (look && look.length) {
      const d = this._layer("look").decide(look, "wccn");
      if (d && names.includes(d.name) && this._visits("look", d.name) >= LOOK.osnetVisits) return { name: d.name, sure: false, model: REID_MODEL, sim: d.sim };
    }
    return null;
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
  learn(name, { sn, at, box = null, hist = null, plates = [], look = null, strong = null, visit = null } = {}) {
    if (!name) return;
    const log = visit ? (this.d.byVisit[visit] = this.d.byVisit[visit] || {}) : null;
    if (log && log[name] && !(look && !log[name].look) && !(strong && !log[name].strong)) return;  // (this visit's clues are in already)
    const mine = log ? (log[name] = log[name] || {}) : {};
    if (!mine.done) {
      if (sn && box && (box[2] - box[0]) * (box[3] - box[1]) >= NEAR_AREA) {
        const h = ((this.d.height[name] = this.d.height[name] || {})[sn] = this.d.height[name][sn] || []);
        const v = Math.round(box[0] * 1000) / 1000;
        h.push(v);
        while (h.length > MAX_HEIGHTS) h.shift();
        mine.height = [sn, v];
      }
      const smp = sn ? this._sample(box) : null;
      if (smp) {
        const l = (this.d.size[sn] = this.d.size[sn] || []);
        l.push({ n: name, ...smp });
        while (l.length > SIZE.max) l.shift();
        mine.size = [sn, smp.f, smp.h];
      }
      if (hist) { const c = (this._today()[name] = this._today()[name] || []); c.push(hist); while (c.length > MAX_CLOTHES) c.shift(); mine.clothes = true; }
      if (sn && at) { const hb = (this.d.habits[name] = this.d.habits[name] || {}); const k = `${sn}|${slot(at)}`; hb[k] = (hb[k] || 0) + 1; mine.habit = k; }
      for (const p of plates || []) { const c = (this.d.cars[p] = this.d.cars[p] || {}); c[name] = (c[name] || 0) + 1; }
      if ((plates || []).length) mine.plates = [...plates];
      mine.done = true;
    }
    if (look && !mine.look && this._keep("look", REID_MODEL, name, look, at, visit)) mine.look = true;
    if (strong && !mine.strong && this._keep("strong", STRONG_MODEL, name, strong, at, visit)) mine.strong = true;
    if (log) {
      const keys = Object.keys(this.d.byVisit);
      for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete this.d.byVisit[k];
    }
    this._save();
  }

  /** The stronger body print of a visit already learnt as `name` (it is read after): kept unless that was taken back. */
  learnStrong(visit, name, p, at = null) {
    const mine = (this.d.byVisit[visit] || {})[name];
    if (!mine || mine.strong || !p) return false;
    if (!this._keep("strong", STRONG_MODEL, name, p, at, visit)) return false;
    mine.strong = true;
    this._save();
    return true;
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
    if (mine.size) {
      const l = this.d.size[mine.size[0]] || [];
      const i = l.findIndex((x) => x.n === name && x.f === mine.size[1] && x.h === mine.size[2]);
      if (i >= 0) l.splice(i, 1);
    }
    if (mine.clothes) { const c = this._today()[name]; if (c && c.length) c.pop(); }
    if (mine.habit) { const hb = this.d.habits[name] || {}; if (hb[mine.habit] > 1) hb[mine.habit] -= 1; else delete hb[mine.habit]; }
    for (const p of mine.plates || []) { const c = this.d.cars[p] || {}; if (c[name] > 1) c[name] -= 1; else delete c[name]; }
    for (const kind of ["look", "strong"]) {
      if (!mine[kind]) continue;
      this.d[kind][name] = (this.d[kind][name] || []).filter((l) => l.visit !== visit);
      if (!this.d[kind][name].length) delete this.d[kind][name];
      delete this._layers[kind];  // (the household layer learnt again without them)
    }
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
    return a.sure ? a : { name: a.name, score: a.score, why: a.why };
  }

  /**
   * One scored vote per name over every clue: height, clothes today, habits, the car that just arrived, body and clothes,
   * and who is already home. -> [{name, score, why}] best first. `why` lists the clues that spoke for the name.
   */
  scores(names, { sn, at, box = null, hist = null, plates = [], look = null, strong = null, home = [] } = {}) {
    const b = (look || strong) ? this.body(names, { look, strong }) : null;
    // this camera's size model (5+ samples): the person's size against the camera's average, wherever they stand
    const model = sn ? this._sizeModel(sn) : null;
    const smp = model ? this._sample(box) : null;
    const seen = smp && model(smp.f) ? smp.h / model(smp.f) : null;
    return names.map((name) => {
      let s = 0;
      const why = [];
      const mine = seen != null ? this._sizeOf(name, sn, model) : null;
      const hs = mine == null && box && sn && (((this.d.height[name] || {})[sn]) || []);
      if (mine != null) {
        // 0.05 = 5 % of the average: about 9 cm on an adult - a child or a much taller grown-up stands out clearly
        const d = Math.abs(seen - mine);
        if (d < 0.05) { s += 1; why.push("height"); } else if (d < 0.1) s += 0.4; else s -= 0.6;
      } else if (hs && hs.length >= 3 && (box[2] - box[0]) * (box[3] - box[1]) >= NEAR_AREA) {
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
      // the whole person, body and clothes, through the household layer: SigLIP2 alone is enough for "sandsynligvis",
      // OSNet alone too (1.5); a sure SigLIP2 answer outweighs the rest
      if (b && b.name === name) { s += b.sure ? 3 : b.model === STRONG_MODEL ? 2 : 1.5; why.push("look"); }
      if ((home || []).includes(name)) s -= 0.5;  // already home: less likely the one arriving
      return { name, score: Math.round(s * 100) / 100, why, ...(b && b.sure && b.name === name ? { sure: true } : {}) };
    }).sort((a, b) => b.score - a.score);
  }
}

module.exports = { Hints, histogram, overlap, median, cosine, REID_MODEL, STRONG_MODEL, PER_DAY, LOOK, SIZE };
