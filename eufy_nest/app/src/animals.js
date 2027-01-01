"use strict";
/**
 * The household's own animals: "Felix" instead of "Dyr".
 *
 * An animal on a clip: its box cropped from the best frame, its picture print made (DINOv2-small, 384 numbers) and held
 * against the animals the house has taught. A close match names it ("Felix"), a weaker one is "maybe" Felix, the rest is
 * an unknown animal (the page asks "Hvilket dyr?"). Teaching keeps the print and a small picture of that animal under
 * its name, in /data/animals.json and /data/animals/<id>.jpg; a correction ("Ikke Felix?") takes back what that visit taught.
 * An unknown animal's crop lives only beside the clip (and goes with it) - nothing of it is kept in the bank (only its
 * print, with the visit's other animals, for the last 100 visits - so it can still be named after a restart).
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

// DINOv2 cosine on the household's dog against 27 other dogs and cats (12 boxers): no other animal reached 0.75 (the
// closest boxer 0.74 - at 0.72 a strange dog of the same breed could be "sure"); the same dog camera to camera ~0.69
const SURE = 0.76;
const MAYBE = 0.6;   // below: another animal
// a picture taught indoors (a photo) is ~0.47 like the camera's: a sure camera sighting is learnt too (once a day per animal)
const AUTO_PER_DAY = 1;
const MAX_PRINTS = 20;
const KINDS = ["cat", "dog", "other"];

function cos(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

class Animals {
  /**
   * @param {object} o  dataDir, store (ClipStore, for the crops beside the clips), printer: async (frameFile, box, cropOut) -> {print}|null
   */
  constructor({ dataDir = null, store = null, printer = null } = {}) {
    Object.assign(this, { store, printer });
    this.file = dataDir ? path.join(dataDir, "animals.json") : null;
    this.dir = dataDir ? path.join(dataDir, "animals") : null;
    this.bank = {};      // name -> {kind, prints: [{id, visit, at, print}]}
    this.visits = new Map();  // visit -> [{crop, print, species, name, maybe, score}]  (memory; the view keeps names)
    if (this.file) {
      try {
        const d = JSON.parse(fs.readFileSync(this.file, "utf8"));
        this.bank = d.animals || {};
        this.visits = new Map(d.visits || []);  // (the last 100 visits' animals: teachable after a restart too)
      } catch (_e) { /* none yet */ }
    }
  }

  _save() {
    if (!this.file) return;
    try { fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ animals: this.bank, visits: [...this.visits] })); fs.renameSync(`${this.file}.tmp`, this.file); } catch (_e) { /* next time */ }
  }

  /** How many animals the household has taught (with a print). */
  known() { return Object.values(this.bank).filter((a) => a && (a.prints || []).length).length; }

  /** The best known animal for a print -> {name, score, maybe} or null. A cat is never matched to a dog (when both are known). */
  match(print, species = null) {
    let bestName = null, best = -1;
    for (const [name, a] of Object.entries(this.bank)) {
      if (species && a.kind && a.kind !== "other" && (species === "cat" || species === "dog") && a.kind !== species) continue;
      for (const p of a.prints) { const s = cos(print, p.print); if (s > best) { best = s; bestName = name; } }
    }
    if (!bestName || best < MAYBE) return null;
    return { name: bestName, score: Math.round(best * 1000) / 1000, maybe: best < SURE };
  }

  /** An animal on a clip of a visit: cropped, printed, matched. -> the visit's animals, or null when nothing could be read. */
  async clip(visitId, clipId, frameFile, hit) {
    if (!this.printer || !this.store || !frameFile || !hit || !hit.box) return null;
    const list = this.visits.get(visitId) || [];
    if (list.length >= 3) return list;
    const crop = `${clipId}-animal`;
    const r = await this.printer(frameFile, hit.box, this.store.file(crop, "jpg")).catch(() => null);
    if (!r || !r.print) return null;
    // the same animal on another camera of the visit: once (the larger box stays)
    const same = list.find((a) => a.print && cos(a.print, r.print) >= SURE);
    if (same) return list;
    const m = this.match(r.print, hit.species);
    list.push({ crop, print: r.print, species: hit.species || null, name: m ? m.name : null, maybe: m ? m.maybe : false, score: m ? m.score : 0 });
    if (m && !m.maybe) this._learnSighting(m.name, visitId, r.print, this.store.file(crop, "jpg"));
    this.visits.set(visitId, list);
    if (this.visits.size > 100) this.visits.delete(this.visits.keys().next().value);
    this._save();
    return list;
  }

  /**
   * A visit split in two (visits.split): its animals seen on the moved clips (their crops are named after the clip) go to
   * the new visit; one picked in the group's frames goes with the group (`group`: the group moved).
   */
  split(from, to, clipIds, { group = false } = {}) {
    const list = this.visits.get(from);
    if (!list || !list.length) return false;
    const mine = (a) => (a.crop ? (clipIds || []).some((id) => String(a.crop).startsWith(`${id}-`)) : group && a.box != null);
    const go = list.filter(mine);
    if (!go.length) return false;
    this.visits.set(from, list.filter((a) => !go.includes(a)));
    this.visits.set(to, [...(this.visits.get(to) || []), ...go]);
    this._save();
    return true;
  }

  /** What the page and Home Assistant see: [{name, kind, maybe}] (a crop by index: api/animal/<visit>.jpg?i=N). */
  of(visitId) {
    return (this.visits.get(visitId) || []).map((a) => ({ name: a.name, maybe: !!a.maybe, kind: a.name && this.bank[a.name] ? this.bank[a.name].kind : a.species }));
  }

  /** "Ikke et dyr": no animal on this visit at all - each one off it, what the visit taught any name taken back. */
  dropVisit(visitId) {
    const list = this.visits.get(visitId) || [];
    for (const a of list) {
      const entry = a.name && this.bank[a.name];
      if (!entry) continue;
      for (const p of entry.prints.filter((x) => x.visit === visitId)) this._dropPrint(entry, p.id);
      if (!entry.prints.length) delete this.bank[a.name];
    }
    this.visits.delete(visitId);
    this._save();
    return list.length > 0;
  }

  cropFile(visitId, i = 0) {
    const a = (this.visits.get(visitId) || [])[i];
    return a && a.crop && this.store ? this.store.file(a.crop, "jpg") : null;
  }

  /**
   * One box of a visit's coloured frames named as one of the household's animals ("the red one is Rex" - the dog was taken
   * for a person): the visit's animal for that box - the one already found on the clip when it is the same animal, else a
   * new one - gets the name and teaches it from the box's crop, as naming an animal on the visit does. `box`: the group's
   * index; `shot`: {crop, print, species} of that box (no print: named on the visit, nothing taught). -> true when named.
   */
  nameBox(visitId, box, shot, name, kind) {
    name = String(name || "").trim().slice(0, 40);
    if (!name) return false;
    const { crop = null, print = null, species = null } = shot || {};
    const list = this.visits.get(visitId) || [];
    let i = list.findIndex((a) => a.box === box);
    if (i < 0 && print) i = list.findIndex((a) => a.box == null && a.print && cos(a.print, print) >= SURE);
    if (i < 0) { list.push({ crop, print, species, name: null, maybe: false, score: 0, box, added: true }); i = list.length - 1; }
    const a = list[i];
    a.box = box;
    if (!a.print && print) { a.print = print; a.crop = crop; }
    this.visits.set(visitId, list);
    if (this.visits.size > 100) this.visits.delete(this.visits.keys().next().value);
    const taught = (n) => !!(this.bank[n] && this.bank[n].prints.some((p) => p.visit === visitId));
    if (a.name === name && !a.maybe && (!a.print || taught(name))) { this._save(); return true; }
    if (!a.print) { a.name = name; a.maybe = false; this._save(); return true; }
    if (a.name && a.name !== name) return this.correct(visitId, i, a.name, name, kind);
    return this.teach(visitId, i, name, kind);
  }

  /**
   * A box's animal pick taken back (it was a person after all, or the pick was undone): what that visit taught the name goes;
   * an animal only the pick added leaves the visit, one found on the clip is unknown again. -> true when there was one.
   */
  unpickBox(visitId, box) {
    const list = this.visits.get(visitId) || [];
    const i = list.findIndex((a) => a.box === box);
    if (i < 0) return false;
    const a = list[i];
    const entry = a.name && this.bank[a.name];
    if (entry) {
      for (const p of entry.prints.filter((x) => x.visit === visitId)) this._dropPrint(entry, p.id);
      if (!entry.prints.length) delete this.bank[a.name];
    }
    if (a.added) list.splice(i, 1);
    else { a.name = null; a.maybe = false; delete a.box; }
    this._save();
    return true;
  }

  /** "Hvilket dyr?" -> "Felix" (a cat): its print and a small picture kept under that name; the visit says Felix. */
  teach(visitId, i, name, kind) {
    const a = (this.visits.get(visitId) || [])[i || 0];
    name = String(name || "").trim().slice(0, 40);
    if (!a || !name) return false;
    kind = KINDS.includes(kind) ? kind : (this.bank[name] && this.bank[name].kind) || (KINDS.includes(a.species) ? a.species : "other");
    const entry = this.bank[name] || (this.bank[name] = { kind, prints: [] });
    entry.kind = kind;
    const id = crypto.randomBytes(6).toString("hex");
    entry.prints.push({ id, visit: visitId, at: Date.now(), print: a.print });
    while (entry.prints.length > MAX_PRINTS) this._dropPrint(entry, entry.prints[0].id);
    if (this.dir) {
      try { fs.mkdirSync(this.dir, { recursive: true }); fs.copyFileSync(this.store.file(a.crop, "jpg"), path.join(this.dir, `${id}.jpg`)); } catch (_e) { /* the print is kept anyway */ }
    }
    a.name = name;
    a.maybe = false;
    this._save();
    return true;
  }

  /**
   * Animals → Add with a picture: an uploaded photo's animal (its print and crop, found by the caller) taught under the
   * name - so the household's dog is known from its first visit. The photo itself is never kept, only the small crop.
   */
  teachPhoto(name, kind, print, cropFile) {
    name = String(name || "").trim().slice(0, 40);
    if (!name || !print) return false;
    kind = KINDS.includes(kind) ? kind : (this.bank[name] && this.bank[name].kind) || "other";
    const entry = this.bank[name] || (this.bank[name] = { kind, prints: [] });
    entry.kind = kind;
    const id = crypto.randomBytes(6).toString("hex");
    entry.prints.push({ id, visit: null, at: Date.now(), print });
    while (entry.prints.length > MAX_PRINTS) this._dropPrint(entry, entry.prints[0].id);
    if (this.dir && cropFile) {
      try { fs.mkdirSync(this.dir, { recursive: true }); fs.copyFileSync(cropFile, path.join(this.dir, `${id}.jpg`)); } catch (_e) { /* the print is kept anyway */ }
    }
    this._save();
    return true;
  }

  /** "Ikke Felix?": what this visit taught Felix is taken back; the right name taught instead (or left unknown). */
  correct(visitId, i, from, to, kind) {
    const a = (this.visits.get(visitId) || [])[i || 0];
    if (!a) return false;
    const entry = this.bank[from];
    if (entry) {
      for (const p of entry.prints.filter((x) => x.visit === visitId)) this._dropPrint(entry, p.id);
      if (!entry.prints.length) delete this.bank[from];
    }
    a.name = null;
    a.maybe = false;
    if (to) return this.teach(visitId, i, to, kind);
    this._save();
    return true;
  }

  /**
   * A sure sighting on a camera learnt under its name (at most AUTO_PER_DAY a day per animal, marked "auto"): the bank
   * gets the camera's own view of it, not only the photos taught indoors. "Ikke Felix?" takes it back like any teach.
   */
  _learnSighting(name, visitId, print, cropFile, now = Date.now()) {
    const entry = this.bank[name];
    if (!entry) return false;
    const day = new Date(now).toDateString();
    if (entry.prints.filter((p) => p.auto === day).length >= AUTO_PER_DAY) return false;
    if (entry.prints.some((p) => p.visit === visitId)) return false;
    const id = crypto.randomBytes(6).toString("hex");
    entry.prints.push({ id, visit: visitId, at: now, print, auto: day });
    // (full: the oldest sighting goes first - what the household taught by hand stays)
    while (entry.prints.length > MAX_PRINTS) this._dropPrint(entry, (entry.prints.find((p) => p.auto) || entry.prints[0]).id);
    if (this.dir && cropFile) {
      try { fs.mkdirSync(this.dir, { recursive: true }); fs.copyFileSync(cropFile, path.join(this.dir, `${id}.jpg`)); } catch (_e) { /* the print is kept anyway */ }
    }
    return true;
  }

  _dropPrint(entry, id) {
    entry.prints = entry.prints.filter((p) => p.id !== id);
    if (this.dir) { try { fs.unlinkSync(path.join(this.dir, `${id}.jpg`)); } catch (_e) { /* none */ } }
  }

  /** The "Dyr" section: [{name, kind, pictures, thumbs: [id]}] */
  list() {
    return Object.entries(this.bank).map(([name, a]) => ({ name, kind: a.kind, pictures: a.prints.length, thumbs: a.prints.slice(-5).reverse().map((p) => p.id) }));
  }

  thumb(id) { return this.dir && /^[0-9a-f]{12}$/.test(String(id)) ? path.join(this.dir, `${id}.jpg`) : null; }

  removePicture(name, id) {
    const entry = this.bank[name];
    if (!entry) return false;
    this._dropPrint(entry, id);
    if (!entry.prints.length) delete this.bank[name];
    this._save();
    return true;
  }

  rename(from, to) {
    to = String(to || "").trim().slice(0, 40);
    if (!this.bank[from] || !to || this.bank[to]) return false;
    this.bank[to] = this.bank[from];
    delete this.bank[from];
    for (const list of this.visits.values()) for (const a of list) if (a.name === from) a.name = to;
    this._save();
    return true;
  }

  forget(name) {
    const entry = this.bank[name];
    if (!entry) return false;
    for (const p of [...entry.prints]) this._dropPrint(entry, p.id);
    delete this.bank[name];
    for (const list of this.visits.values()) for (const a of list) if (a.name === name) { a.name = null; a.maybe = false; }
    this._save();
    return true;
  }
}

module.exports = { Animals, SURE, MAYBE, KINDS };
