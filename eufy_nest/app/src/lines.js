"use strict";
/**
 * Grænser 2.0: several lines per camera, each for one thing (its kind) - all optional, nothing changes without one.
 *   home   Hjemme/ude: someone is only away once their feet crossed it outwards (presence.py) - one per camera
 *   alert  a notification when a person crosses it (both ways, only out or only in; optionally only at night)
 *   kids   a notification only when one of the chosen persons crosses it outwards
 *   car    a car crossing it out "kørte", in "kom hjem" - on the visit (and who drove)
 *   count  person crossings per day and direction (a sensor in Home Assistant), from local midnight
 * A line: {id, sn, name, kind, enabled, points, out, dir, night_only, notify: {on, targets}, persons, created, at}.
 * The geometry is boundary-geo.js's; this is what each kind does with a crossing, and the store's shape and migration.
 */
const geo = require("../ui/boundary-geo");

const KINDS = ["home", "alert", "kids", "car", "count"];
const PERSON_KINDS = new Set(["alert", "kids", "count"]);  // (crossed by persons, besides home)
const DIRS = ["both", "out", "in"];
const MAX_LINES = 24;

const str = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, "").trim().slice(0, n);
const list = (v, n, m) => (Array.isArray(v) ? [...new Set(v.map((x) => str(x, m)).filter(Boolean))].slice(0, n) : []);

let seq = 0;
function newId(now = Date.now()) { seq = (seq + 1) % 1296; return `l${now.toString(36)}${seq.toString(36).padStart(2, "0")}`; }

/**
 * A line as kept: `body` over `was` (an update keeps what it doesn't say), checked - or throws {code: "invalid"}.
 * The geometry needs two points apart (boundary-geo clean).
 */
function cleanLine(body, was = null, { now = Date.now() } = {}) {
  const b = body || {}, w = was || {};
  const bad = (m) => { const e = new Error(m); e.code = "invalid"; throw e; };
  const kind = b.kind !== undefined ? String(b.kind) : w.kind || "home";
  if (!KINDS.includes(kind)) bad("unknown kind");
  const g = geo.clean(b.points !== undefined ? { points: b.points, out: b.out !== undefined ? b.out : w.out } : { points: w.points, out: b.out !== undefined ? b.out : w.out });
  if (!g) bad("a line needs at least two points apart");
  const sn = b.sn !== undefined && !w.sn ? str(b.sn, 32) : w.sn;
  if (!/^[A-Za-z0-9]{6,32}$/.test(String(sn || ""))) bad("no such camera");
  const n = b.notify !== undefined ? b.notify || {} : w.notify || {};
  const dir = b.dir !== undefined ? String(b.dir) : w.dir || (kind === "kids" ? "out" : "both");
  return {
    id: w.id || newId(now), sn, kind, name: b.name !== undefined ? str(b.name, 40) : w.name || "",
    enabled: b.enabled !== undefined ? !!b.enabled : w.enabled !== undefined ? !!w.enabled : true,
    points: g.points, out: g.out, dir: DIRS.includes(dir) ? dir : "both",
    night_only: b.night_only !== undefined ? !!b.night_only : !!w.night_only,
    notify: { on: n.on !== undefined ? !!n.on : kind === "alert" || kind === "kids", targets: list(n.targets, 10, 80) },
    persons: b.persons !== undefined ? list(b.persons, 12, 60) : list(w.persons, 12, 60),
    created: w.created || now, at: now,
  };
}

/** The store as kept in boundaries.json - an older file (one line per camera: {sn: {points, out, ptz, at, ref}}) made a home line. */
function migrate(raw, { now = Date.now() } = {}) {
  const empty = () => ({ v: 2, lines: [], cams: {}, auto: { suggest: true, recheck: false, ptz: true },
                         state: { suggested: null, answer: null, first: {}, recheck: {}, recheck_at: 0 }, counts: {}, counted: [] });
  if (!raw || typeof raw !== "object") return empty();
  if (raw.v === 2) {
    const s = empty();
    s.lines = Array.isArray(raw.lines) ? raw.lines.filter((l) => l && geo.clean(l) && KINDS.includes(l.kind)) : [];
    s.cams = raw.cams && typeof raw.cams === "object" ? raw.cams : {};
    s.auto = { ...s.auto, ...(raw.auto || {}) };
    s.state = { ...s.state, ...(raw.state || {}) };
    s.counts = raw.counts && typeof raw.counts === "object" ? raw.counts : {};
    s.counted = Array.isArray(raw.counted) ? raw.counted.slice(-800) : [];
    return s;
  }
  const s = empty();
  for (const [sn, l] of Object.entries(raw)) {
    const g = geo.clean(l);
    if (!g || !/^[A-Za-z0-9]{6,32}$/.test(sn)) continue;
    const at = l.at || now;
    s.lines.push({ id: newId(at), sn, kind: "home", name: "", enabled: true, points: g.points, out: g.out, dir: "both", night_only: false,
                   notify: { on: false, targets: [] }, persons: [], created: at, at });
    s.cams[sn] = { ptz: !!l.ptz, ...(l.ref ? { ref: l.ref } : {}) };
  }
  return s;
}

/** Does this crossing (dir "out"|"in") fire the line's notification? alert: its direction; kids: only out, only its persons. */
function wants(line, dir, { name = null, night = false } = {}) {
  if (!line || !line.enabled || !line.notify || !line.notify.on) return false;
  if (line.night_only && !night) return false;
  if (line.kind === "alert") return line.dir === "both" || line.dir === dir;
  if (line.kind === "kids") return dir === "out" && !!name && (line.persons || []).includes(name);
  if (line.kind === "car") return line.dir === "both" || line.dir === dir;
  return false;
}

/**
 * A detected car's crossings of a line: detect's car {frames (box per whole second, or null), ts (their seconds), offs
 * (the view's shift per frame - a turning camera)} -> [{dir, at}] (`start`: the clip's start, ms). The car's spot is its
 * box's bottom middle, as a person's feet.
 */
function carCrossings(car, line, start = 0) {
  if (!car || !Array.isArray(car.frames)) return [];
  const ts = Array.isArray(car.ts) ? car.ts : car.frames.map((_b, i) => i);
  const path = car.frames.map((box, j) => (box ? { t: ts[j], box, ...(car.offs ? { off: car.offs[j] === undefined ? null : car.offs[j] } : {}) } : null));
  const feet = geo.feetOf(path.map((p) => p || { box: null }), line);
  return geo.crossings(feet, line).map((c) => ({ dir: c.dir, at: Math.round(start + (ts[c.i] || 0) * 1000) }));
}

/** The day a moment is in, in the home's zone ("2026-12-31"). */
function dayOf(ms, zone = null) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: zone || undefined, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  } catch (_e) {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/** The local hour (0-23) of a moment in the home's zone. */
function hourOf(ms, zone = null) {
  try { return Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone || undefined, hour: "2-digit", hourCycle: "h23" }).format(new Date(ms))) % 24; } catch (_e) { return new Date(ms).getHours(); }
}

/**
 * The one-time suggestion "Jeg har fundet jeres udkørsel": when the house has no home line, nobody answered or refused
 * it before, and a camera (one watching outside first, else the one with most walks) has walked a week (or 40 walks) -
 * with a line found that catches at least 5 of them. -> {sn, points, out, caught, n} | null
 */
function suggestion({ auto, state, lines, cams, roles = {}, pathsOf, now = Date.now() }) {
  if (!auto || !auto.suggest || !state || state.suggested || state.answer) return null;
  if ((lines || []).some((l) => l.kind === "home")) return null;
  const outside = (sn) => /^outside/.test(roles[sn] || "");
  const cand = (cams || []).map((sn) => ({ sn, paths: pathsOf(sn) || [] })).filter((c) => c.paths.length)
    .sort((a, b) => (outside(b.sn) - outside(a.sn)) || b.paths.length - a.paths.length);
  for (const c of cand.slice(0, 2)) {
    const first = (state.first || {})[c.sn] || now;
    const week = now - first >= 7 * 864e5;
    if (!((week && c.paths.length >= 8) || c.paths.length >= 40)) continue;
    const s = geo.suggest(c.paths, { min: 8 });
    if (s && s.caught >= 5) return { sn: c.sn, points: s.points, out: s.out, caught: s.caught, n: s.n };
  }
  return null;
}

/**
 * The weekly check of each enabled home line: catching under half the walks that look like leaving (5 or more), while a
 * suggested line catches more - that one offered (an in-app badge). -> {[line id]: {points, out, caught, leaving, was, at}}
 */
function recheck({ lines, pathsOf, now = Date.now() }) {
  const out = {};
  for (const l of lines || []) {
    if (l.kind !== "home" || !l.enabled) continue;
    const paths = pathsOf(l.sn) || [];
    const q = geo.quality(paths, l);
    if (q.leaving < 5 || q.caught >= q.leaving / 2) continue;
    const s = geo.suggest(paths, { min: 5 });
    if (!s) continue;
    const q2 = geo.quality(paths, s);
    if (q2.caught > q.caught) out[l.id] = { points: s.points, out: s.out, caught: q2.caught, leaving: q2.leaving, was: q.caught, at: now };
  }
  return out;
}

module.exports = { KINDS, PERSON_KINDS, DIRS, MAX_LINES, cleanLine, migrate, wants, carCrossings, dayOf, hourOf, suggestion, recheck, newId };
