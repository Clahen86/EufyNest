"use strict";
/**
 * "Sandsynligvis <navn>" when the face can't be used (turned away, dark, no clip): small clues learnt from visits where the
 * name WAS sure - the face always wins, these only fill in.
 *  - height: where the top of the head is on each camera when someone stands close (the median of their visits)
 *  - clothes: a light colour histogram of the person's body, kept for the same day only (forgotten the next)
 *  - habits: which camera, time of day and weekday each person usually comes
 *  - car: a saved car that just arrived, and who usually comes with it
 * Everything is computed on what was fetched anyway (the clip's best person frame) - no extra camera wakes. Kept in /data.
 */
const fs = require("node:fs");

const MAX_HEIGHTS = 20, MAX_CLOTHES = 6, NEAR_AREA = 0.04;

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

/** How alike two histograms are: 0..1 (their overlap). */
function overlap(a, b) { let s = 0; for (let i = 0; i < 64; i++) s += Math.min(a[i] || 0, b[i] || 0); return s; }

class Hints {
  constructor({ file = null, now = Date.now } = {}) {
    this.file = file;
    this.now = now;
    this.d = { height: {}, clothes: { day: null, by: {} }, habits: {}, cars: {} };
    if (file) { try { this.d = { ...this.d, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch (_e) { /* first start */ } }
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

  /** A visit whose name is sure (a face, Eufy's name, or a person's own answer): its clues learnt for that name. */
  learn(name, { sn, at, box = null, hist = null, plates = [] } = {}) {
    if (!name) return;
    if (sn && box && (box[2] - box[0]) * (box[3] - box[1]) >= NEAR_AREA) {
      const h = ((this.d.height[name] = this.d.height[name] || {})[sn] = this.d.height[name][sn] || []);
      h.push(Math.round(box[0] * 1000) / 1000);
      while (h.length > MAX_HEIGHTS) h.shift();
    }
    if (hist) { const c = (this._today()[name] = this._today()[name] || []); c.push(hist); while (c.length > MAX_CLOTHES) c.shift(); }
    if (sn && at) { const hb = (this.d.habits[name] = this.d.habits[name] || {}); const k = `${sn}|${slot(at)}`; hb[k] = (hb[k] || 0) + 1; }
    for (const p of plates || []) { const c = (this.d.cars[p] = this.d.cars[p] || {}); c[name] = (c[name] || 0) + 1; }
    this._save();
  }

  /**
   * The likeliest of `names` for a visit without a usable face, or null when the clues aren't clear enough.
   * -> {name, score, why: [..]} | null
   */
  suggest(names, { sn, at, box = null, hist = null, plates = [] } = {}) {
    const scores = names.map((name) => {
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
      return { name, score: Math.round(s * 100) / 100, why };
    }).sort((a, b) => b.score - a.score);
    const [a, b] = scores;
    if (!a || a.score < 1.5 || (b && a.score - b.score < 0.7)) return null;
    return a;
  }
}

module.exports = { Hints, histogram, overlap, median };
