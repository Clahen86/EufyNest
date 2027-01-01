"use strict";
/**
 * Where cars stand parked, per camera - kept in /data (car_spots.json), so a restart (an update) no longer forgets them.
 * Each spot: {box, space, at (last seen parked there), days (the days it was seen parked, newest last), cut, gone?}.
 * `space` says how its box is placed: "line" on the picture the camera's line was drawn on (a camera that turns: every
 * frame moved back by the view's shift), "raw<view>" as seen in that view of the camera.
 *  - a fresh spot (seen parked within FRESH_MS) hides a car standing on it, as before (memory only, a day);
 *  - a home spot: seen parked on HOME_DAYS different days, kept HOME_KEEP_MS from its last sighting - the household's
 *    own parking places. A car on one counts as parked, also cut off by the picture's edge, seen only once or twice, or
 *    in a still picture. Every sighting refreshes it.
 * Only a confirmed move frees a spot (moved()): the car's box moved on the line's picture, or it crossed a car line - a
 * single "left" or "arrived" from a car only partly seen does not. A freed spot hides nothing until a car is again seen
 * standing still on it (then at once - its days stay).
 */
const fs = require("node:fs");
const { iou } = require("./tracks");

const FRESH_MS = 24 * 3600e3;
const HOME_DAYS = 3;
const HOME_KEEP_MS = 14 * 24 * 3600e3;
const MAX_SPOTS = 12;  // per camera
const SAME_IOU = 0.6;
// a car cut off by the picture's edge (the camera panned): its visible part lies mostly inside the spot's box
const CUT_INSIDE = 0.75, CUT_SIZE = 0.35;

const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const inter = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const r4 = (n) => Math.round(n * 1e4) / 1e4;

/** Two boxes the same parked car: overlapping well - or, one of them cut off by the picture's edge, mostly inside the other. */
function samePlace(a, b, cut = false) {
  if (!a || !b) return false;
  if (iou(a, b) > SAME_IOU) return true;
  if (!cut) return false;
  const small = Math.min(area(a), area(b)), big = Math.max(area(a), area(b));
  return small > 0 && inter(a, b) >= CUT_INSIDE * small && small >= CUT_SIZE * big;
}

class Spots {
  constructor({ file = null, now = Date.now, day = null, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    this.file = file;
    this.now = now;
    this.day = day || ((ms) => new Date(ms).toISOString().slice(0, 10));  // (the home's own day: runtime gives the zone's)
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.cams = {};
    this._t = null;
    if (file) {
      try {
        const raw = JSON.parse(fs.readFileSync(file, "utf8"));
        if (raw && raw.v === 1 && raw.cams && typeof raw.cams === "object") this.cams = raw.cams;
      } catch (_e) { /* none yet */ }
    }
    this._prune();
  }

  _prune() {
    const now = this.now();
    for (const sn of Object.keys(this.cams)) {
      const list = (Array.isArray(this.cams[sn]) ? this.cams[sn] : []).filter((s) => s && Array.isArray(s.box) && now - (s.at || 0) < HOME_KEEP_MS);
      if (list.length) this.cams[sn] = list.slice(-MAX_SPOTS); else delete this.cams[sn];
    }
  }

  /** A home spot (HOME_DAYS days, within HOME_KEEP_MS, not freed). */
  isHome(s) { return !!s && !s.gone && (s.days || []).length >= HOME_DAYS && this.now() - (s.at || 0) < HOME_KEEP_MS; }

  /** A spot that hides a car on it now: fresh (a day) or a home spot - never a freed one. */
  _hides(s) { return !!s && !s.gone && (this.now() - (s.at || 0) < FRESH_MS || this.isHome(s)); }

  /**
   * The spot a car stands on: `box` placed in `space`; `cut` its box cut off by the picture's edge; `spaces` the spaces
   * that compare (a fixed camera: its line's picture is its first view as seen; a still picture of a turning camera: the
   * line's picture - it rests at its home position). `all`: freed spots too. -> the spot or null.
   */
  find(sn, box, space, { cut = false, spaces = null, all = false } = {}) {
    const ok = new Set(spaces || [space]);
    let best = null, bestI = 0;
    for (const s of this.cams[sn] || []) {
      if (!ok.has(s.space) || (!all && !this._hides(s))) continue;
      if (!samePlace(s.box, box, cut || !!s.cut)) continue;
      const v = iou(s.box, box) + (this.isHome(s) ? 1 : 0);
      if (!best || v > bestI) { best = s; bestI = v; }
    }
    return best;
  }

  /**
   * A car seen standing on a spot: the spot refreshed (its day counted) or a new one. `sure`: seen standing still (not only
   * taken as parked because a spot was there) - a freed spot takes it back only then.
   */
  seen(sn, box, space, { cut = false, sure = true } = {}) {
    const now = this.now(), day = this.day(now);
    let s = this.find(sn, box, space, { cut, all: true });
    if (s && s.gone && !sure) return s;
    if (!s) {
      s = { box: box.map(r4), space, at: now, first: now, days: [], cut: !!cut };
      (this.cams[sn] = this.cams[sn] || []).push(s);
    }
    s.at = now;
    delete s.gone;
    // (a whole box beats a cut one; a cut one never replaces the whole car's box)
    if (!cut || s.cut) { s.box = box.map(r4); s.cut = !!cut; }
    if (!(s.days || []).includes(day)) s.days = [...(s.days || []), day].slice(-14);
    this.cams[sn] = this.cams[sn].slice(-MAX_SPOTS);
    this._saveSoon();
    return s;
  }

  /** A confirmed move off (or onto) a spot: it hides nothing until a car is seen standing still there again. */
  moved(sn, s) {
    if (!s || s.gone) return;
    s.gone = this.now();
    this._saveSoon();
  }

  /** The camera's spots as they are (the page, the tests). */
  list(sn) { return (this.cams[sn] || []).map((s) => ({ ...s, home: this.isHome(s), hides: this._hides(s) })); }

  _saveSoon() {
    if (!this.file || this._t) return;
    this._t = this.setTimer(() => { this._t = null; this.save(); }, 2000);
    if (this._t && this._t.unref) this._t.unref();
  }

  save() {
    if (!this.file) return;
    this._prune();
    try { fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ v: 1, cams: this.cams })); fs.renameSync(`${this.file}.tmp`, this.file); } catch (_e) { /* next time */ }
  }

  stop() { if (this._t) { this.clearTimer(this._t); this._t = null; this.save(); } }
}

module.exports = { Spots, samePlace, FRESH_MS, HOME_DAYS, HOME_KEEP_MS };
