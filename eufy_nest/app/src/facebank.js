"use strict";
/**
 * The built-in face prints of the known people - 128 numbers per picture taught - in the add-on's own folder. A face nobody
 * named is never written here. Each print remembers where it came from (the visit), so a wrong name can be undone, and a
 * small picture of it (160 px since 0.25, 96 before - both read; in faces/) so the household can see what was learnt and
 * delete one. Only the people you named. Each print's YuNet score and SFace raw norm are kept beside it (since 0.25): a
 * poor one can be found (poor) - and none under the quality gate is learnt (faceprint.learnable).
 */
const fs = require("node:fs");
const path = require("node:path");
const { FACE_MODEL, learnable, poorWhy, secondLearnable, secondPoorWhy, cosine, DUP } = require("./faceprint");

const PER_PERSON = 30;  // the newest prints per person (more teach nothing new and only slow matching)
const NEG_PER_PERSON = 30;  // the newest "Ikke X?" faces kept per person (0.26) - the same cap as the prints
// secondary prints (0.27, faceprint.SECOND_SCORE): hand-named faces under the gate - side, hat, night. Kept apart from the
// normal prints (never in `people`: every rule on those stays as it was), at most this many per person, near-copies once
const SECOND_PER_PERSON = 10;

class FaceBank {
  constructor(dir) {
    this.file = path.join(dir, "faceprints.json");
    this.thumbs = path.join(dir, "faces");
    this.people = {};
    this.meta = {};  // name -> [{id, visit, at}] beside its prints, in the same order
    // name -> [{id, print, visit, sn, at}]: faces the owner said are NOT them ("Ikke X?", 0.26) - such a face never becomes X
    this.neg = {};
    // name -> [{id, print, visit, at, score, norm, full, second: true}]: the secondary prints (0.27)
    this.second = {};
    try {
      const j = JSON.parse(fs.readFileSync(this.file, "utf8"));
      this.people = j.people || {};
      this.meta = j.meta || {};
      this.neg = j.neg && typeof j.neg === "object" ? j.neg : {};
      this.second = j.second && typeof j.second === "object" && j.model === FACE_MODEL ? j.second : {};
      this.old = Array.isArray(j.old) ? j.old : [];  // prints still to be made again (from their small pictures)
      if (j.model !== FACE_MODEL && Object.keys(this.people).length) {
        // a bank from before 0.24 (SFace given another input scale): none of its prints is compared any more - each is
        // made again from its small picture (remake). The old print itself is kept beside it: one that can't be made
        // again (no usable picture) stays, never compared and never deleted, so nothing is ever lost
        for (const [n, list] of Object.entries(this.people)) {
          const m = this.meta[n] || [];
          list.forEach((p, i) => this.old.push({ name: n, meta: m[i - (list.length - m.length)] || null, print: p }));
        }
        this.people = {};
        this.meta = {};
      }
    } catch (_e) { this.people = {}; }
    this.neg = this.neg || {};
    this.second = this.second || {};
    this.old = this.old || [];
    for (const [n, list] of Object.entries(this.people)) {  // (a bank from before 0.15.0: prints without an origin)
      const m = (this.meta[n] = this.meta[n] || []);
      while (m.length < list.length) m.unshift({ id: `old${m.length}${n.length}${Math.random().toString(36).slice(2, 8)}`, visit: null, at: null });
      m.length = list.length;
    }
  }

  _save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 3, model: FACE_MODEL, people: this.people, meta: this.meta,
                                       ...(Object.keys(this.neg).length ? { neg: this.neg } : {}),
                                       ...(Object.keys(this.second).length ? { second: this.second } : {}), ...(this.old.length ? { old: this.old } : {}) }),
                     { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  thumb(id) { return /^[A-Za-z0-9]{4,40}$/.test(String(id)) ? path.join(this.thumbs, `${id}.jpg`) : null; }

  _dropThumb(m) { const f = m && this.thumb(m.id); if (f) { try { fs.unlinkSync(f); } catch (_e) { /* none */ } } }

  /** -> the new print's id (its small picture can be written to thumb(id)). */
  add(name, print, origin = {}) {
    const n = String(name || "").trim().slice(0, 60);
    if (!n || !Array.isArray(print) || print.length !== 128 || print.some((x) => typeof x !== "number")) throw new Error("bad print");
    const list = (this.people[n] = this.people[n] || []);
    const meta = (this.meta[n] = this.meta[n] || []);
    const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    list.push(print);
    meta.push({ id, visit: origin.visit || null, at: Date.now(), ...(origin.photo ? { photo: true } : {}), ...(origin.source ? { source: origin.source } : {}),
                ...quality(origin) });
    while (list.length > PER_PERSON) { list.shift(); this._dropThumb(meta.shift()); }
    this._save();
    return id;
  }

  /**
   * A secondary print (a hand-named face under the gate, faceprint.secondLearnable): kept apart, the newest
   * SECOND_PER_PERSON per person. A near-copy (cosine > DUP) of one of theirs - secondary or normal - isn't kept again.
   * -> its id (thumb(id): its picture), or null when it was a copy / not good enough even for this
   */
  addSecond(name, print, origin = {}) {
    const n = String(name || "").trim().slice(0, 60);
    if (!n || !Array.isArray(print) || print.length !== 128 || print.some((x) => typeof x !== "number")) throw new Error("bad print");
    if (!secondLearnable(origin)) return null;
    const list = (this.second[n] = this.second[n] || []);
    if (list.some((x) => cosine(x.print, print) > DUP) || (this.people[n] || []).some((p) => cosine(p, print) > DUP)) {
      if (!list.length) delete this.second[n];
      return null;
    }
    const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    list.push({ id, print, visit: origin.visit || null, at: Date.now(), second: true, ...quality(origin) });
    while (list.length > SECOND_PER_PERSON) this._dropThumb(list.shift());
    this._save();
    return id;
  }

  /** The secondary prints per person ({name: [print]}) - matchPrint's opts.second. */
  secondPrints() { return Object.fromEntries(Object.entries(this.second).map(([n, l]) => [n, l.map((x) => x.print)])); }

  /** Is this learnt picture one of the person's secondary prints? */
  isSecond(name, id) { return (this.second[name] || []).some((x) => x.id === id); }

  /** One learnt print replaced by a better one of the same face (made again from its full-resolution crop). */
  update(name, id, print, q = {}) {
    const meta = this.meta[name] || [];
    const i = meta.findIndex((m) => m.id === id);
    if (i < 0 || !Array.isArray(print) || print.length !== 128) return false;
    this.people[name][i] = print;
    meta[i] = { ...meta[i], ...quality(q) };
    this._save();
    return true;
  }

  /**
   * The learnt pictures that aren't clear enough - to be found and deleted (delete_print); nothing is deleted here:
   * [{name, id, visit, why, score, norm, from}]. why: "low_score" (YuNet < 0.85), "low_norm" (SFace raw norm < 7),
   * "no_face" (no face found again in its picture), "no_picture", "not_compared" (from before 0.24, can't be made again).
   * from: "meta" (its own numbers, kept since 0.25) or "picture" (an older print: its learnt picture checked again by
   * `printer` (file) -> {score, norm} | null - throws when the engine fails: the rest is then left unchecked).
   * -> {poor, checked, unchecked}
   */
  async poor(printer = null) {
    this._checked = this._checked || new Map();  // id -> the check of its picture (memory only)
    const all = [...Object.entries(this.meta).flatMap(([name, list]) => list.map((m) => ({ name, m, stuck: false }))),
                 ...this.old.filter((o) => o.meta).map((o) => ({ name: o.name, m: o.meta, stuck: true })),
                 // (the secondary prints: judged by their own, milder gate - faceprint.secondLearnable)
                 ...Object.entries(this.second).flatMap(([name, list]) => list.map((m) => ({ name, m, stuck: false, second: true })))];
    const out = [];
    let checked = 0, unchecked = 0, engine = !!printer;
    for (const { name, m, stuck, second } of all) {
      let q = null;
      if (m.score !== undefined && m.norm !== undefined) q = { score: m.score, norm: m.norm, from: "meta" };
      else {
        const file = this.thumb(m.id);
        if (!file || !fs.existsSync(file)) q = { from: "picture", why: "no_picture" };
        else if (this._checked.has(m.id)) q = this._checked.get(m.id);
        else if (engine) {
          try {
            const fp = await printer(file);
            q = fp && fp.print ? { score: Math.round((fp.score || 0) * 1000) / 1000, norm: fp.norm, from: "picture" } : { from: "picture", why: "no_face" };
            this._checked.set(m.id, q);
          } catch (_e) { engine = false; }
        }
      }
      if (!q) { unchecked += 1; continue; }
      checked += 1;
      const why = q.why || (second ? secondPoorWhy(q) : learnable(q) ? null : poorWhy(q)) || (stuck ? "not_compared" : null);
      if (why) out.push({ name, id: m.id, visit: m.visit || null, why, score: q.score ?? null, norm: q.norm ?? null, from: q.from, ...(second ? { second: true } : {}) });
    }
    return { poor: out, checked, unchecked };
  }

  /** A wrong name undone: the prints this visit taught (to that name, or any). -> how many went. */
  removeFrom(visit, name = null) {
    let n = 0;
    this.old = this.old.filter((o) => {
      if (!o.meta || o.meta.visit !== visit || (name && o.name !== name)) return true;
      this._dropThumb(o.meta); n += 1; return false;
    });
    for (const who of Object.keys(this.people)) {
      if (name && who !== name) continue;
      const meta = this.meta[who] || [];
      for (let i = meta.length - 1; i >= 0; i--) {
        if (meta[i] && meta[i].visit === visit) { this._dropThumb(meta[i]); meta.splice(i, 1); this.people[who].splice(i, 1); n += 1; }
      }
      if (!this.people[who].length) { delete this.people[who]; delete this.meta[who]; }
    }
    for (const who of Object.keys(this.second)) {
      if (name && who !== name) continue;
      const keep = this.second[who].filter((x) => x.visit !== visit || (this._dropThumb(x), (n += 1), false));
      if (keep.length) this.second[who] = keep; else delete this.second[who];
    }
    if (n) this._save();
    return n;
  }

  /** One learnt picture deleted (from the person's gallery). */
  removeId(name, id) {
    const oi = this.old.findIndex((o) => o.name === name && o.meta && o.meta.id === id);
    if (oi >= 0) { this._dropThumb(this.old[oi].meta); this.old.splice(oi, 1); this._save(); return true; }
    const si = (this.second[name] || []).findIndex((x) => x.id === id);
    if (si >= 0) {
      this._dropThumb(this.second[name][si]);
      this.second[name].splice(si, 1);
      if (!this.second[name].length) delete this.second[name];
      this._save();
      return true;
    }
    const meta = this.meta[name] || [];
    const i = meta.findIndex((m) => m.id === id);
    if (i < 0) return false;
    this._dropThumb(meta[i]);
    meta.splice(i, 1);
    this.people[name].splice(i, 1);
    if (!this.people[name].length) { delete this.people[name]; delete this.meta[name]; }
    this._save();
    return true;
  }

  /** A person's learnt pictures, newest first: [{id, visit, at, picture: bool}]. */
  gallery(name) {
    const second = (this.second[name] || []).map(({ print: _p, ...m }) => m);
    return [...(this.meta[name] || []), ...this.old.filter((o) => o.name === name && o.meta).map((o) => o.meta), ...second]
      .reverse().map((m) => ({ ...m, picture: !!(this.thumb(m.id) && fs.existsSync(this.thumb(m.id))) }));
  }

  /** "Ikke X?": this face is not X - kept as one of X's negatives (newest NEG_PER_PERSON). -> its id (thumb(id): its picture) */
  addNegative(name, print, origin = {}) {
    const n = String(name || "").trim().slice(0, 60);
    if (!n || !Array.isArray(print) || print.length !== 128 || print.some((x) => typeof x !== "number")) throw new Error("bad print");
    const list = (this.neg[n] = this.neg[n] || []);
    // (the same face corrected twice: once)
    const same = list.find((x) => origin.visit && x.visit === origin.visit && cosine(x.print, print) > 0.99);
    if (same) return same.id;
    const id = `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    list.push({ id, print, visit: origin.visit || null, sn: origin.sn || null, at: Date.now() });
    while (list.length > NEG_PER_PERSON) this._dropThumb(list.shift());
    this._save();
    return id;
  }

  /** A person's negatives without their prints, newest first: [{id, visit, sn, at, picture}] - to see and delete one. */
  negatives(name) {
    return [...(this.neg[name] || [])].reverse().map(({ print: _p, ...m }) => ({ ...m, picture: !!(this.thumb(m.id) && fs.existsSync(this.thumb(m.id))) }));
  }

  /** The negatives' prints per person ({name: [print]}) - matchPrint's opts.neg. */
  negPrints() { return Object.fromEntries(Object.entries(this.neg).map(([n, l]) => [n, l.map((x) => x.print)])); }

  /** One negative deleted (the owner was wrong after all): the face may become that person again. */
  removeNegative(name, id) {
    const list = this.neg[name] || [];
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) return false;
    this._dropThumb(list[i]);
    list.splice(i, 1);
    if (!list.length) delete this.neg[name];
    this._save();
    return true;
  }

  /** The negatives one visit gave a person - taken back when that face is taught to them after all. -> how many went */
  removeNegativesFrom(visit, name) {
    const list = this.neg[name] || [];
    const keep = list.filter((x) => !(visit && x.visit === visit) || (this._dropThumb(x), false));
    if (keep.length === list.length) return 0;
    if (keep.length) this.neg[name] = keep; else delete this.neg[name];
    this._save();
    return list.length - keep.length;
  }

  remove(name) {
    const had = Object.prototype.hasOwnProperty.call(this.people, name) || this.old.some((o) => o.name === name);
    this.old = this.old.filter((o) => (o.name === name ? (this._dropThumb(o.meta), false) : true));
    for (const m of this.meta[name] || []) this._dropThumb(m);
    for (const x of this.neg[name] || []) this._dropThumb(x);
    for (const x of this.second[name] || []) this._dropThumb(x);
    const hadSecond = !!this.second[name];
    delete this.second[name];
    delete this.people[name];
    delete this.meta[name];
    delete this.neg[name];
    this._save();
    return had || hadSecond;
  }

  rename(from, to) {
    const n = String(to || "").trim().slice(0, 60);
    const waiting = this.old.some((o) => o.name === from);
    if (!n || (!this.people[from] && !waiting && !this.second[from])) return false;
    if (this.second[from] && n !== from) {  // (the secondary prints follow the name, the newest kept)
      const all = [...(this.second[n] || []), ...this.second[from]];
      while (all.length > SECOND_PER_PERSON) this._dropThumb(all.shift());
      this.second[n] = all;
      delete this.second[from];
    }
    for (const o of this.old) if (o.name === from) o.name = n;
    if (this.neg[from] && n !== from) {  // (the negatives follow the name)
      this.neg[n] = [...(this.neg[n] || []), ...this.neg[from]].slice(-NEG_PER_PERSON);
      delete this.neg[from];
    }
    if (!this.people[from]) { this._save(); return true; }
    this.people[n] = [...(this.people[n] || []), ...this.people[from]];
    this.meta[n] = [...(this.meta[n] || []), ...(this.meta[from] || [])];
    while (this.people[n].length > PER_PERSON) { this.people[n].shift(); this._dropThumb(this.meta[n].shift()); }
    delete this.people[from];
    delete this.meta[from];
    this._save();
    return true;
  }

  names() {
    const out = Object.fromEntries(Object.entries(this.people).map(([n, p]) => [n, p.length]));
    for (const o of this.old) out[o.name] = out[o.name] || 0;  // (still being made again: the person is still known)
    return out;
  }

  /** How many learnt pictures still wait to be made again (not those kept because they can't be). */
  waiting() { return this.old.filter((o) => !o.stuck).length; }

  /** Learnt pictures from before 0.24 that can't be made again: kept (print and picture), never compared. */
  stuck() { return this.old.filter((o) => o.stuck).length; }

  /**
   * The prints from before 0.24 made again, each from its own small picture (96 px, the face and a margin): `printer`
   * (file) -> {print} | null finds the face in it (throws when the engine itself fails). One without a face found (or
   * no picture kept) is never deleted: it stays, marked stuck - its old print and picture kept, never compared (an
   * old-scale print matched almost anyone), still in the person's gallery. -> {made, kept} (null: nothing waited)
   */
  async remake(printer) {
    if (!this.waiting()) return null;
    let made = 0, kept = 0;
    for (;;) {
      const i = this.old.findIndex((o) => !o.stuck);
      if (i < 0) break;
      const o = this.old[i];
      const file = o.meta && this.thumb(o.meta.id);
      let fp = null;
      // (the engine failing - not started, no model - throws: everything left waits for the next time, nothing is lost)
      if (file && fs.existsSync(file)) { try { fp = await printer(file); } catch (_e) { return { made, kept, stopped: true }; } }
      // (made again only from a clear face: the quality gate - a poor one stays, not compared, like one without a face)
      if (fp && Array.isArray(fp.print) && fp.print.length === 128 && learnable(fp)) {
        this.old.splice(i, 1);
        (this.people[o.name] = this.people[o.name] || []).push(fp.print);
        (this.meta[o.name] = this.meta[o.name] || []).push({ ...o.meta, remade: true, ...quality(fp) });
        made += 1;
      } else {
        o.stuck = true;
        kept += 1;
      }
      this._save();
    }
    return { made, kept };
  }
}

/** A print's quality kept beside it: YuNet's score (3 decimals) and SFace's raw norm (2), and whether it was made full size. */
function quality(q) {
  const out = {};
  if (Number.isFinite(Number(q.score)) && q.score !== undefined && q.score !== null) out.score = Math.round(Number(q.score) * 1000) / 1000;
  if (Number.isFinite(Number(q.norm)) && q.norm !== undefined && q.norm !== null) out.norm = Math.round(Number(q.norm) * 100) / 100;
  if (q.full !== undefined) out.full = !!q.full;
  return out;
}

module.exports = { FaceBank, PER_PERSON, NEG_PER_PERSON, SECOND_PER_PERSON };
