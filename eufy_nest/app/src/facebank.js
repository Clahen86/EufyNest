"use strict";
/**
 * The built-in face prints of the known people - 128 numbers per picture taught - in the add-on's own folder. A face nobody
 * named is never written here. Each print remembers where it came from (the visit), so a wrong name can be undone, and a
 * small picture of it (96 px, in faces/) so the household can see what was learnt and delete one. Only the people you named.
 */
const fs = require("node:fs");
const path = require("node:path");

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
    } catch (_e) { this.people = {}; }
    for (const [n, list] of Object.entries(this.people)) {  // (a bank from before 0.15.0: prints without an origin)
      const m = (this.meta[n] = this.meta[n] || []);
      while (m.length < list.length) m.unshift({ id: `old${m.length}${n.length}${Math.random().toString(36).slice(2, 8)}`, visit: null, at: null });
      m.length = list.length;
    }
  }

  _save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 2, people: this.people, meta: this.meta }), { mode: 0o600 });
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
    return [...(this.meta[name] || [])].reverse().map((m) => ({ ...m, picture: !!(this.thumb(m.id) && fs.existsSync(this.thumb(m.id))) }));
  }

  remove(name) {
    const had = Object.prototype.hasOwnProperty.call(this.people, name);
    for (const m of this.meta[name] || []) this._dropThumb(m);
    delete this.people[name];
    delete this.meta[name];
    this._save();
    return had;
  }

  rename(from, to) {
    const n = String(to || "").trim().slice(0, 60);
    if (!n || !this.people[from]) return false;
    this.people[n] = [...(this.people[n] || []), ...this.people[from]];
    this.meta[n] = [...(this.meta[n] || []), ...(this.meta[from] || [])];
    while (this.people[n].length > PER_PERSON) { this.people[n].shift(); this._dropThumb(this.meta[n].shift()); }
    delete this.people[from];
    delete this.meta[from];
    this._save();
    return true;
  }

  names() { return Object.fromEntries(Object.entries(this.people).map(([n, p]) => [n, p.length])); }
}

module.exports = { FaceBank, PER_PERSON };
