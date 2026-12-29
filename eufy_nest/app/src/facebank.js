"use strict";
/**
 * The built-in face prints of the known people - 128 numbers per picture taught - in the add-on's own folder. A face nobody
 * named is never written here. Each print remembers where it came from (the visit), so a wrong name can be undone, and a
 * small picture of it (96 px, in faces/) so the household can see what was learnt and delete one. Only the people you named.
 */
const fs = require("node:fs");
const path = require("node:path");
const { FACE_MODEL } = require("./faceprint");

const PER_PERSON = 30;  // the newest prints per person (more teach nothing new and only slow matching)

class FaceBank {
  constructor(dir) {
    this.file = path.join(dir, "faceprints.json");
    this.thumbs = path.join(dir, "faces");
    this.people = {};
    this.meta = {};  // name -> [{id, visit, at}] beside its prints, in the same order
    try {
      const j = JSON.parse(fs.readFileSync(this.file, "utf8"));
      this.people = j.people || {};
      this.meta = j.meta || {};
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
    this.old = this.old || [];
    for (const [n, list] of Object.entries(this.people)) {  // (a bank from before 0.15.0: prints without an origin)
      const m = (this.meta[n] = this.meta[n] || []);
      while (m.length < list.length) m.unshift({ id: `old${m.length}${n.length}${Math.random().toString(36).slice(2, 8)}`, visit: null, at: null });
      m.length = list.length;
    }
  }

  _save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 3, model: FACE_MODEL, people: this.people, meta: this.meta, ...(this.old.length ? { old: this.old } : {}) }),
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
    meta.push({ id, visit: origin.visit || null, at: Date.now(), ...(origin.photo ? { photo: true } : {}), ...(origin.source ? { source: origin.source } : {}) });
    while (list.length > PER_PERSON) { list.shift(); this._dropThumb(meta.shift()); }
    this._save();
    return id;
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
    if (n) this._save();
    return n;
  }

  /** One learnt picture deleted (from the person's gallery). */
  removeId(name, id) {
    const oi = this.old.findIndex((o) => o.name === name && o.meta && o.meta.id === id);
    if (oi >= 0) { this._dropThumb(this.old[oi].meta); this.old.splice(oi, 1); this._save(); return true; }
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
    return [...(this.meta[name] || []), ...this.old.filter((o) => o.name === name && o.meta).map((o) => o.meta)].reverse().map((m) => ({ ...m, picture: !!(this.thumb(m.id) && fs.existsSync(this.thumb(m.id))) }));
  }

  remove(name) {
    const had = Object.prototype.hasOwnProperty.call(this.people, name) || this.old.some((o) => o.name === name);
    this.old = this.old.filter((o) => (o.name === name ? (this._dropThumb(o.meta), false) : true));
    for (const m of this.meta[name] || []) this._dropThumb(m);
    delete this.people[name];
    delete this.meta[name];
    this._save();
    return had;
  }

  rename(from, to) {
    const n = String(to || "").trim().slice(0, 60);
    const waiting = this.old.some((o) => o.name === from);
    if (!n || (!this.people[from] && !waiting)) return false;
    for (const o of this.old) if (o.name === from) o.name = n;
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
      if (fp && Array.isArray(fp.print) && fp.print.length === 128) {
        this.old.splice(i, 1);
        (this.people[o.name] = this.people[o.name] || []).push(fp.print);
        (this.meta[o.name] = this.meta[o.name] || []).push({ ...o.meta, remade: true });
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

module.exports = { FaceBank, PER_PERSON };
