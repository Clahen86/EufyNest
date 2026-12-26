"use strict";
/**
 * The add-on's feature settings - set from Home Assistant's EufyNest integration (all settings in one place), kept in
 * /data/settings.json. Until the integration has sent them, the add-on's own old options count (and the integration takes
 * them over the first time, so nothing changes for an existing install).
 */
const fs = require("node:fs");
const path = require("node:path");

// key: [default, check] - the same names the add-on's options used
const SPEC = {
  clips: [false, (v) => typeof v === "boolean"],
  clip_hours: [24, (v) => Number.isInteger(v) && v >= 0 && v <= 168],
  clip_max_mb: [500, (v) => Number.isInteger(v) && v >= 50 && v <= 5000],
  visit_gap_seconds: [90, (v) => Number.isInteger(v) && v >= 30 && v <= 600],
  detect: [false, (v) => typeof v === "boolean"],
  keep_ready: [false, (v) => typeof v === "boolean"],
  frigate: [false, (v) => typeof v === "boolean"],
  live_max_seconds: [120, (v) => Number.isInteger(v) && v >= 20 && v <= 300],
  check_minutes: [10, (v) => Number.isInteger(v) && v >= 5 && v <= 60],
};

function fromOptions(o) {
  const out = {};
  for (const [k, [def, ok]] of Object.entries(SPEC)) out[k] = o && o[k] !== undefined && ok(o[k]) ? o[k] : def;
  return out;
}

class Settings {
  constructor(dir, options = {}) {
    this.file = path.join(dir, "settings.json");
    this.options = fromOptions(options);
    this.saved = null;
    try { this.saved = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch (_e) { this.saved = null; }
  }

  /** What counts now: the integration's settings when it has sent them, else the old add-on options. */
  get() { return { ...this.options, ...(this.saved || {}) }; }

  hasSaved() { return !!this.saved; }

  /** From the integration: checked, kept, and the changes returned (only known keys with valid values are taken). */
  set(incoming) {
    const now = this.get(), next = { ...now }, bad = [];
    for (const [k, v] of Object.entries(incoming || {})) {
      if (!SPEC[k]) continue;
      if (!SPEC[k][1](v)) { bad.push(k); continue; }
      next[k] = v;
    }
    if (bad.length) throw new Error(`invalid: ${bad.join(", ")}`);
    if (next.detect && !next.clips) next.clips = true;  // detection runs on the clips
    this.saved = next;
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    return Object.fromEntries(Object.keys(SPEC).filter((k) => now[k] !== next[k]).map((k) => [k, next[k]]));
  }
}

module.exports = { Settings, SPEC, fromOptions };
