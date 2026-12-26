"use strict";
/**
 * The built-in face prints of the known people - only numbers (128 per picture taught), never a picture - in the add-on's
 * own folder. A face nobody named is never written here. One person can be deleted, or all.
 */
const fs = require("node:fs");
const path = require("node:path");

const PER_PERSON = 30;  // the newest prints per person (more teach nothing new and only slow matching)

class FaceBank {
  constructor(dir) {
    this.file = path.join(dir, "faceprints.json");
    this.people = {};
    try { this.people = JSON.parse(fs.readFileSync(this.file, "utf8")).people || {}; } catch (_e) { this.people = {}; }
  }

  _save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, people: this.people }), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  add(name, print) {
    const n = String(name || "").trim().slice(0, 60);
    if (!n || !Array.isArray(print) || print.length !== 128 || print.some((x) => typeof x !== "number")) throw new Error("bad print");
    const list = (this.people[n] = this.people[n] || []);
    list.push(print);
    while (list.length > PER_PERSON) list.shift();
    this._save();
    return list.length;
  }

  remove(name) {
    const had = Object.prototype.hasOwnProperty.call(this.people, name);
    delete this.people[name];
    this._save();
    return had;
  }

  rename(from, to) {
    const n = String(to || "").trim().slice(0, 60);
    if (!n || !this.people[from]) return false;
    this.people[n] = [...(this.people[n] || []), ...this.people[from]].slice(-PER_PERSON);
    delete this.people[from];
    this._save();
    return true;
  }

  names() { return Object.fromEntries(Object.entries(this.people).map(([n, p]) => [n, p.length])); }
}

module.exports = { FaceBank, PER_PERSON };
