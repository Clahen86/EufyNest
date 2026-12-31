"use strict";
/**
 * ALL of EufyNest's settings, in one place: /data/settings.json in the add-on. The add-on's own page writes them, and so
 * does the integration (its advanced form) - both through here, and both are told every change, so no setting ever has two
 * values. Until anything is saved, the add-on's own old options count (an existing install keeps its settings).
 *
 * Dependencies are automatic: faces, plates and home/away need detection, detection needs the clips - turning one on turns
 * what it needs on, and what is needed can't be turned off (the reason is given instead).
 */
const fs = require("node:fs");
const path = require("node:path");

const isBool = (v) => typeof v === "boolean";
const isInt = (lo, hi) => (v) => Number.isInteger(v) && v >= lo && v <= hi;
const isNum = (lo, hi) => (v) => typeof v === "number" && v >= lo && v <= hi;
const isStr = (max) => (v) => typeof v === "string" && v.length <= max;
const isList = (item, max = 30) => (v) => Array.isArray(v) && v.length <= max && v.every(item);
const isOneOf = (...xs) => (v) => xs.includes(v);

// key: [default, check]
const SPEC = {
  // the app
  clips: [false, isBool],
  clip_hours: [24, isInt(0, 168)],
  clip_max_mb: [500, isInt(50, 5000)],
  visit_gap_seconds: [90, isInt(30, 600)],
  detect: [false, isBool],
  keep_ready: [false, isBool],
  frigate: [false, isBool],
  live_max_seconds: [120, isInt(20, 300)],
  check_minutes: [10, isInt(5, 60)],
  // notifications
  notify: [[], isList(isStr(80), 10)],
  // ("package": only cameras with Eufy's package detection have it - on by default, nothing happens without one)
  notify_on: [["person", "ring", "package"], isList(isOneOf("person", "car", "animal", "ring", "package", "any"), 6)],
  notify_skip_known: [false, isBool],
  // a ring's notification: the doorbell's own quick responses as buttons - per doorbell, up to 3 voice ids (none picked: its first 3)
  quick_responses: [{}, (v) => v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every(isList(isInt(0, 2 ** 31), 3))],
  // the household's animals: an animal nobody knows may notify (off by default)
  animals_notify_unknown: [false, isBool],
  // faces
  faces: [false, isBool],
  face_engines: ["builtin", isOneOf("builtin", "compreface", "both")],
  builtin_threshold: [0.4, isNum(0.2, 0.9)],
  compreface_url: ["", isStr(200)],
  compreface_key: ["", isStr(200)],
  face_threshold: [0.85, isNum(0.5, 0.99)],
  household: [[], isList((n) => typeof n === "string" && n.trim().length > 0 && n.length <= 40, 20)],
  household_persons: [[], isList(isStr(80), 20)],
  // the household's guests (grandparents, friends): named and recognised like everyone, but they don't live here - no
  // home/away, "Besøg af …" on a visit, "(gæst)" in a notification. A subset of household; everyone else lives here.
  guests: [[], isList((n) => typeof n === "string" && n.trim().length > 0 && n.length <= 40, 20)],
  // home / away
  presence: [false, isBool],
  // home/away also for Home Assistant's people: each linked person follows EufyNest's tracker (camera + phone) - off by default
  presence_persons: [false, isBool],
  // recognition level (recognition.js): auto picks what the machine can carry; custom = the parts set by hand
  recognition: ["auto", isOneOf("auto", "low", "normal", "high", "custom")],
  reid: [false, isBool],
  bodyplus: [false, isBool],  // (the stronger body print, SigLIP2 - recognition.js)
  allframes: [false, isBool],
  camera_roles: [{}, (v) => v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every(isOneOf("none", "door", "outside_in", "outside_out"))],
  // plates
  plates: [false, isBool],
  motorapi_key: ["", isStr(200)],
  vegvesen_key: ["", isStr(200)],
  dvla_key: ["", isStr(200)],
  // Frigate
  frigate_findings: [false, isBool],
  // the first-run guide
  guide_done: [false, isBool],
  // the log: debug also says why (live readers, clips not matched …)
  log_level: ["info", isOneOf("info", "debug")],
};
const ADDON_KEYS = ["clips", "clip_hours", "clip_max_mb", "visit_gap_seconds", "detect", "keep_ready", "frigate", "live_max_seconds", "check_minutes"];

// what each feature needs, and why (shown when someone tries to turn the needed one off)
const NEEDS = {
  faces: ["detect", "clips"],
  plates: ["detect", "clips"],
  presence: ["faces", "detect", "clips"],
  presence_persons: ["presence", "faces", "detect", "clips"],
  reid: ["detect", "clips"],
  bodyplus: ["detect", "clips"],
  allframes: ["faces", "detect", "clips"],
  detect: ["clips"],
};

function fromOptions(o) {
  const out = {};
  for (const [k, [def, ok]] of Object.entries(SPEC)) out[k] = o && o[k] !== undefined && ok(o[k]) ? o[k] : structuredClone(def);
  return out;
}

/** Turning something on turns on what it needs. -> the settings with those added. */
function withNeeds(s) {
  const out = { ...s };
  for (let changed = true; changed;) {
    changed = false;
    for (const [k, needs] of Object.entries(NEEDS)) {
      if (!out[k]) continue;
      for (const n of needs) if (!out[n]) { out[n] = true; changed = true; }
    }
  }
  return out;
}

/** What needs `key` (on) in these settings - why it can't be turned off. */
function neededBy(s, key) {
  return Object.entries(NEEDS).filter(([k, needs]) => s[k] && needs.includes(key)).map(([k]) => k);
}

class Settings {
  constructor(dir, options = {}) {
    this.file = path.join(dir, "settings.json");
    this.options = fromOptions(options);
    this.saved = null;
    try { this.saved = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch (_e) { this.saved = null; }
  }

  get() {
    const merged = { ...this.options, ...(this.saved || {}) };
    const s = withNeeds(merged);
    delete s.gait;  // (taken out in 0.24)
    delete s._integration;
    delete s._by;
    delete s._at;
    return s;
  }

  /** Who changed the settings last ("ui" - the page, "integration" - Home Assistant's form) and when. */
  lastChange() { return this.saved && this.saved._by ? { by: this.saved._by, at: this.saved._at || null } : null; }

  hasSaved() { return !!this.saved; }

  /** The integration's settings were taken over (first sync) - before that, the integration may bring its own. */
  hasIntegration() { return !!(this.saved && this.saved._integration); }

  /**
   * Changes - checked, dependencies applied, kept. Turning off something another setting needs is refused with
   * {blocked: {key: [needed by ...]}} instead of silently breaking it. -> {changed, settings}
   */
  set(incoming, { from = "ui" } = {}) {
    const now = this.get(), next = { ...now }, bad = [];
    for (const [k, v] of Object.entries(incoming || {})) {
      if (!SPEC[k]) continue;
      let val = (k === "household" || k === "guests") && Array.isArray(v) ? [...new Set(v.map((n) => String(n).trim()).filter(Boolean))] : v;
      // the same shape as the integration keeps them: 24.0 is 24, "0.85" is 0.85
      const def = SPEC[k][0];
      if (typeof def === "number" && typeof val === "string" && val.trim() !== "" && Number.isFinite(Number(val))) val = Number(val);
      if (typeof def === "number" && Number.isInteger(def) && typeof val === "number" && Math.abs(val - Math.round(val)) < 1e-9 && !String(def).includes(".")) val = Math.round(val);
      if (!SPEC[k][1](val)) { bad.push(k); continue; }
      next[k] = val;
    }
    if (bad.length) throw Object.assign(new Error(`invalid: ${bad.join(", ")}`), { code: "invalid", keys: bad });
    // turning off what something still needs (and that something isn't being turned off too): refused, with why
    const blocked = {};
    for (const k of Object.keys(incoming || {})) {
      if (SPEC[k] && now[k] === true && next[k] === false) {
        const by = neededBy(next, k);
        if (by.length) blocked[k] = by;
      }
    }
    if (Object.keys(blocked).length) throw Object.assign(new Error("needed"), { code: "needed", blocked });
    // a guest is always one of the household's names (renamed or removed there: gone here too)
    next.guests = (next.guests || []).filter((n) => (next.household || []).includes(n));
    const final = withNeeds(next);
    const changedKeys = Object.keys(SPEC).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(final[k]));
    if (!changedKeys.length && this.saved && (this.hasIntegration() || from !== "integration")) return { changed: {}, settings: final };  // nothing new: not even written
    const by = changedKeys.length ? { _by: from, _at: Date.now() } : { _by: this.saved && this.saved._by, _at: this.saved && this.saved._at };
    this.saved = { ...final, ...by, _integration: this.hasIntegration() || from === "integration" };
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.saved), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    const changed = Object.fromEntries(changedKeys.map((k) => [k, final[k]]));
    return { changed, settings: final };
  }
}

module.exports = { Settings, SPEC, NEEDS, ADDON_KEYS, fromOptions, withNeeds, neededBy };
