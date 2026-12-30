"use strict";
/**
 * The corrections log (0.27): each time the owner names someone on a visit by hand - "Det er …", "Ikke X?", a name added,
 * one of several people named - what the automatic answer was before it is kept: the name it gave (or none), where it came
 * from (eufy, builtin, compreface, hints with its clues: height, clothes, habit, car, look …), its score and whether it was
 * only "maybe". So the household can see which source gets it wrong, and which misses people. Kept in DATA_DIR as one JSON
 * line per correction (appended), the newest MAX entries within DAYS; and the visit's own record keeps its last few
 * (visits.noteFix). Nothing here changes a name - it only remembers.
 */
const fs = require("node:fs");
const path = require("node:path");

const MAX = 2000;
const DAYS = 60;
const DAY = 24 * 3600e3;

/** One people entry as the guess it was: {was, src, score, maybe, clues}. */
function asGuess(p) {
  if (!p) return { was: null, src: "none", score: null, maybe: false };
  let src = p.source || "unknown";
  if (p.second) src = `${src}_second`;  // (the secondary prints spoke - 0.27)
  const out = { was: p.name || null, src, score: Number.isFinite(p.score) ? Math.round(p.score * 1000) / 1000 : Number.isFinite(p.confidence) ? p.confidence : null,
                maybe: !!p.maybe };
  if (Array.isArray(p.why) && p.why.length) out.clues = p.why.slice(0, 6);
  if (p.match_why) out.why = p.match_why;
  return out;
}

/**
 * The automatic answer a name given by hand replaces, from the visit's names before it (`people`):
 *  - name: the name taken away ("Ikke X?") or the face's own name before (faceGuess) - its entry
 *  - else one person on the visit (crowd <= 1) with one name not given by hand: that name
 *  - else no name at all: was null (src: what saw the person without a name - an unknown face, Eufy's "unknown")
 *  - several names: null (which one was meant can't be told)
 * faceSrc: where the face's own name came from (faceGuess) when the visit's list doesn't have it.
 */
function priorGuess(people, { name = null, faceSrc = null, crowd = 0 } = {}) {
  const list = (people || []).filter(Boolean);
  if (name) {
    const p = list.find((x) => x.name === name);
    return p ? asGuess(p) : { was: name, src: faceSrc || "unknown", score: null, maybe: false };
  }
  const auto = list.filter((p) => p.name && p.source !== "manual");
  if (auto.length === 1 && crowd <= 1 && !list.some((p) => p.name && p.source === "manual")) return asGuess(auto[0]);
  if (!list.some((p) => p.name)) { const u = list.find((p) => !p.name); return { was: null, src: (u && u.source) || "none", score: null, maybe: false }; }
  return null;
}

/**
 * A name added beside the others (one person without a face, or one of several named): "confirmed" when an automatic
 * answer already had it, else it had no name (src: what saw them unnamed). Already given by hand: null (nothing new).
 */
function addedGuess(people, name) {
  const list = (people || []).filter(Boolean);
  const hit = list.find((p) => p.name === name);
  if (hit) return hit.source === "manual" ? null : asGuess(hit);
  const u = list.find((p) => !p.name);
  return { was: null, src: (u && u.source) || "none", score: null, maybe: false };
}

/** What kind of correction it was: "wrong" (another name, or nobody), "no_name" (it had none), "confirmed" (the same). */
function kindOf(was, to) {
  if (!was) return to ? "no_name" : null;
  return was === to ? "confirmed" : "wrong";
}

class Corrections {
  constructor(dir, { max = MAX, days = DAYS, now = () => Date.now() } = {}) {
    this.file = dir ? path.join(dir, "corrections.jsonl") : null;
    this.max = max;
    this.days = days;
    this.now = now;
    this.list = [];
    if (this.file) {
      try {
        this.list = fs.readFileSync(this.file, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_e) { return null; } }).filter((x) => x && x.at);
      } catch (_e) { /* none yet */ }
      if (this._trim()) this._rewrite();
    }
  }

  _trim() {
    const n = this.list.length, since = this.now() - this.days * DAY;
    this.list = this.list.filter((x) => x.at >= since);
    if (this.list.length > this.max) this.list = this.list.slice(-this.max);
    return this.list.length !== n;
  }

  _rewrite() {
    if (!this.file) return;
    try {
      fs.writeFileSync(`${this.file}.tmp`, this.list.map((x) => JSON.stringify(x)).join("\n") + (this.list.length ? "\n" : ""), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (_e) { /* memory */ }
  }

  /**
   * One correction: {visit, sn, how ("teach"|"correct"|"add_name"|"name_person"), prior (priorGuess), to}. A guess that
   * can't be told (prior null) or nothing changed and nothing guessed: not kept. -> the entry, or null
   */
  record({ visit = null, sn = null, how = null, prior = null, to = null } = {}) {
    if (!prior) return null;
    const kind = kindOf(prior.was, to || null);
    if (!kind) return null;
    const e = { at: this.now(), visit, ...(sn ? { sn } : {}), how, kind, was: prior.was, src: prior.src || "unknown", score: prior.score ?? null,
                maybe: !!prior.maybe, to: to || null, ...(prior.clues ? { clues: prior.clues } : {}), ...(prior.why ? { why: prior.why } : {}) };
    this.list.push(e);
    // (appended; the whole file written again only when it has grown a tenth over the cap, or an entry got too old)
    const old = this.list.length > this.max * 1.1 || (this.list[0] && this.list[0].at < this.now() - this.days * DAY);
    if (old) { this._trim(); this._rewrite(); } else if (this.file) { try { fs.appendFileSync(this.file, `${JSON.stringify(e)}\n`, { mode: 0o600 }); } catch (_e) { /* memory */ } }
    return e;
  }

  /**
   * The summary (GET /api/corrections): per source how often its name was wrong, how often it gave none, how often a
   * "maybe" was confirmed; per hint clue the same for "hints"; the newest `last` entries, newest first.
   */
  summary({ last = 50 } = {}) {
    if (this._trim()) this._rewrite();
    const by = {}, clues = {};
    const bump = (o, k, kind) => { const r = (o[k] = o[k] || { wrong: 0, no_name: 0, confirmed: 0 }); r[kind] += 1; };
    for (const e of this.list) {
      bump(by, e.src || "unknown", e.kind);
      for (const c of e.clues || []) bump(clues, c, e.kind);
    }
    const kinds = { wrong: 0, no_name: 0, confirmed: 0 };
    for (const e of this.list) kinds[e.kind] = (kinds[e.kind] || 0) + 1;
    return { total: this.list.length, days: this.days, kinds, by_source: by, by_clue: clues, last: this.list.slice(-Math.max(0, last)).reverse() };
  }
}

/**
 * A correction kept twice: in the log (corrections.record) and on the visit itself (visits.noteFix - its last few, in
 * visits.json). Never throws: the name the owner gave is what matters, the log is extra. -> the entry, or null
 */
function noteFix({ corrections = null, visits = null, raw = null, how, prior, to = null, sn = null } = {}) {
  try {
    if (!corrections || !raw) return null;
    const e = corrections.record({ visit: raw.id, sn: sn || (raw.cameras || [])[0] || null, how, prior, to });
    if (e && visits && visits.noteFix) visits.noteFix(raw.id, e);
    return e;
  } catch (_e) { return null; }
}

module.exports = { Corrections, priorGuess, addedGuess, asGuess, kindOf, noteFix, MAX, DAYS };
