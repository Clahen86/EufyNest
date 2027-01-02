"use strict";
/**
 * Faces - off unless turned on, and only on the cameras whose switch is on.
 *
 * Three sources, whichever are there: Eufy's own (the name on the person event), the built-in one (YuNet + SFace in this
 * add-on: only face prints - numbers - of the people you taught are kept, never a picture) and CompreFace (self-hosted).
 * The original two: Eufy's own face recognition (the HomeBase's "familiar faces": a name on the person event, "Unknown"
 * otherwise) and, if set up, CompreFace (self-hosted): the person in the visit's best frames is cropped and sent to its
 * recognize endpoint - at most 3 per visit, the largest first. A face goes nowhere else, and is kept only as long as its
 * clip (it is deleted with it).
 *
 * Combined: Eufy's name first; CompreFace when Eufy has none; both with a name and different - the higher confidence
 * (Eufy's counts as 0.9). A match just under the threshold (within 0.1) is "maybe <name>". No name: unknown person.
 */
const { spawn } = require("node:child_process");
const { matchPrint, voteMatch, personScore, negBlocked, cosine, SAME, OLD_SAME, SURE_SCORE, learnable, poorWhy, secondLearnable, fullCrop,
        FACE_MODEL, MAYBE_BAND: NEAR } = require("./faceprint");
const { clarity } = require("./bestface");
const { LEARN_NORM } = require("./faceprint");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Corrections } = require("./corrections");

const EUFY_CONFIDENCE = 0.9;
const MAX_CROPS = 5;  // faces per visit (0.16.0: 5 - several people at the door, each named)
const MAX_FACES = 5;
const EUFY_PIC_SURE = 0.5;  // Eufy's picture this close to a face: safe to learn from (SFace: the same person is mostly far above)
// (a face is learnt only when clear: faceprint.learnable - YuNet >= 0.85 and SFace's raw norm >= 7, face test 2)
const THUMB = 160;  // px: a learnt face's picture (the gallery, and a print made again from it); 96 before 0.25 - still read
const TWO_PEOPLE = 0.2;  // two clear faces less alike than this: two people (one person's two clear frames: 0.4 and up)
const MAYBE_BAND = 0.1;
const MIN_FACE = 60;  // px wide in the 640 picture: smaller (far away, blurred at night) isn't recognised nor taught
// Eufy's name on a single person learnt from (0.26: more often than once a day - but only a clear face, see autoTeach)
const EUFY_PER_DAY = 4;
const EUFY_GAP = 3600e3;  // ms between two of them per person
// each camera's own threshold, learnt from the owner's corrections (0.26): the built-in threshold stays the base, a camera
// moves only a little from it - "Ikke X?" on its face a step stricter, a name added by hand that its face just missed
// half a step milder (a wrong name is worse than a missed one, so milder is smaller and capped lower) - and the offset
// halves every CAM_HALF without new corrections (a camera moved or got cleaned: it shouldn't stay off forever)
const CAM_UP = 0.01, CAM_DOWN = 0.005, CAM_MAX_UP = 0.05, CAM_MAX_DOWN = 0.03;
const CAM_HALF = 30 * 86400e3;
// each visit's faces kept in /data (0.31.1: memory only before - every restart or update left the visits faceless, nothing
// to name or correct): as many visits as the visit list and the clips' week can hold, written a second after a change
const KEEP_VISITS = 200;
const SAVE_MS = 1000;
const VISITS_FILE = "faces_visits.json";

/**
 * A print on disk: its numbers as float32, base64 (684 characters for SFace's 128, not ~1 100 as text). Read back rounded to
 * 5 decimals - the precision faceprint.normalize gives them - so a print read back is the very print that was written.
 */
function packPrint(p) { return Buffer.from(Float32Array.from(p).buffer).toString("base64"); }
function unpackPrint(s) {
  const b = Buffer.from(String(s), "base64");
  const f = new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4));
  return Array.from(f, (x) => Math.round(x * 1e5) / 1e5);
}
const isPrint = (a) => Array.isArray(a) && a.length >= 32 && a.every((x) => typeof x === "number");

/** The person box's IoU - boxes as [y0, x0, y1, x1] (0..1), as the tracks keep them (visits.js). */
function boxIou(a, b) {
  const iy = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])), ix = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - iy * ix;
  return u > 0 ? (iy * ix) / u : 0;
}

/**
 * The person track a face's spot lies on ("<clip>#<i>") - the rule visits.personTracksView ties a name to a track by: the
 * same clip, about the same second, the boxes overlapping. -> null when none.
 */
function trackKey(ptracks, spot) {
  if (!spot || !spot.file || !Array.isArray(spot.box)) return null;
  for (const c of ptracks || []) {
    if (!String(spot.file).startsWith(`${c.clip}-`)) continue;
    const i = (c.tracks || []).findIndex((t) => (t.path || []).some((p) => Math.abs(p.t - spot.t) < 0.13 && boxIou(p.box, spot.box) > 0.5));
    if (i >= 0) return `${c.clip}#${i}`;
  }
  return null;
}

/** Eufy's person name: a real one, or null ("Unknown", empty). */
function eufyName(n) {
  const s = String(n || "").trim();
  return s && !/^unknown$/i.test(s) ? s : null;
}

/** One CompreFace answer -> {name, confidence, maybe} | null, by the threshold. */
function cfMatch(subjects, threshold) {
  const top = (subjects || []).slice().sort((a, b) => (b.similarity || 0) - (a.similarity || 0))[0];
  if (!top || !top.subject) return null;
  const sim = Number(top.similarity) || 0;
  if (sim >= threshold) return { name: top.subject, confidence: sim, maybe: false };
  if (sim >= threshold - MAYBE_BAND) return { name: top.subject, confidence: sim, maybe: true };
  return null;
}

/**
 * One face crop, two engines: the built-in and CompreFace ({name, confidence, maybe} | null each, undefined = didn't run).
 * The same name: sure. Different: the more confident. Only one: that one (a maybe stays a maybe). Neither: unknown (null).
 */
function cropResult(r) {
  if (!r || (r.name !== undefined && r.confidence !== undefined)) return r || null;  // (one engine's match, as before)
  const b = r.builtin, c = r.cf;
  if (b === undefined && c === undefined) return undefined;
  if (b && c) {
    if (b.name === c.name) return { name: b.name, confidence: Math.max(b.confidence, c.confidence), maybe: false, source: "builtin+compreface" };
    const win = b.confidence >= c.confidence ? { ...b, source: "builtin" } : { ...c, source: "compreface" };
    return win;
  }
  if (b) return { ...b, source: "builtin" };
  if (c) return { ...c, source: "compreface" };
  return null;
}

/**
 * The visit's people: [{name, source, confidence, maybe}] - one per name; unknown faces as {name: null}.
 * eufyNames: the names on the visit's person events; crops: per face crop - a match, null (no one known), or
 * {builtin, cf} with each engine's answer.
 */
function combine(eufyNames, crops) {
  const cf = (crops || []).map(cropResult).filter((x) => x !== undefined);
  const people = new Map();
  const add = (p) => {
    const was = people.get(p.name);
    if (!was || (was.maybe && !p.maybe) || (was.maybe === p.maybe && p.confidence > was.confidence)) people.set(p.name, p);
  };
  const eufy = [...new Set((eufyNames || []).map(eufyName).filter(Boolean))];
  for (const n of eufy) add({ name: n, source: "eufy", confidence: EUFY_CONFIDENCE, maybe: false });
  let unknown = 0;
  for (const m of cf || []) {
    if (!m) { unknown += 1; continue; }
    // a CompreFace name that Eufy contradicts (Eufy named one person, CompreFace another): the higher confidence wins
    if (eufy.length === 1 && m.name !== eufy[0]) {
      if (m.maybe || m.confidence <= EUFY_CONFIDENCE) continue;
      people.delete(eufy[0]);
    }
    if (eufy.includes(m.name)) {  // Eufy and an engine agree: sure
      people.set(m.name, { name: m.name, source: `eufy+${m.source || "compreface"}`,
                           confidence: Math.round(Math.max(EUFY_CONFIDENCE, m.confidence) * 100) / 100, maybe: false });
      continue;
    }
    // (its cosine, why it is only "maybe" and whether secondary prints spoke: kept for the corrections log)
    add({ name: m.name, source: m.source || "compreface", confidence: Math.round(m.confidence * 100) / 100, maybe: m.maybe,
          ...(Number.isFinite(m.cosine) ? { score: m.cosine } : {}), ...(m.why ? { match_why: m.why } : {}), ...(m.second ? { second: true } : {}) });
  }
  const out = [...people.values()];
  if (!out.length && (unknown || (eufyNames || []).length)) out.push({ name: null, source: unknown ? "compreface" : "eufy", confidence: 0, maybe: false });
  return out;
}

/** The person's crops to send: the largest boxes first, at most MAX_CROPS - from the visit's per-clip best person hits. */
function pickCrops(hits, max = MAX_CROPS) {
  return (hits || []).filter((h) => h && h.box && h.file).sort((a, b) => b.area - a.area).slice(0, max);
}

/** The built-in threshold from the settings: 0.363 was everyone's default before 0.24 (another input scale) -> today's. */
function builtinThreshold(x) {
  const n = Number(x);
  return n > 0 && Math.abs(n - OLD_SAME) > 1e-6 ? n : SAME;
}

class Faces {
  /**
   * @param {object} opts  store (ClipStore), ffmpeg, fetchFn (tests), cropFn (tests: (frameFile, box, out) -> bool)
   */
  constructor({ store, ffmpeg = "ffmpeg", fetchFn = fetch, cropFn = null, printer = null, bank = null, clipFace = null, dataDir = null, allFaces = null,
                learnPrinter = null } = {}) {
    this.store = store;
    // (file) -> {print, score, norm, box} | null: a face about to be learnt printed again from its full-resolution crop -
    // not skipped when busy (the printer above may skip)
    this.learnPrinter = learnPrinter;
    this.allFaces = allFaces;  // (picture, cropPath(i)) -> [{print, size, crop}] every face in a picture (YuNet + SFace)
    this.clipFace = clipFace;  // (clip file, crop out) -> {print, size} | null: a face from the clip's whole frames (the fallback)
    this.printer = printer;  // crop file -> {print, score, size} | null (the built-in engine: YuNet + SFace)
    this.bank = bank;        // FaceBank: the taught people's prints
    this.tracksOf = null;    // (visit) -> its person tracks (visits' ptracks): a face's frames voted on per track
    this._fid = 0;
    this.ffmpeg = ffmpeg;
    this.fetch = fetchFn;
    this._crop = cropFn;
    this.cfg = { enabled: false, url: null, key: null, threshold: 0.85, cameras: {}, engines: "builtin", builtin_threshold: SAME };
    this.byVisit = new Map();  // visit -> {eufy: [names], sent: n, matches: [], crops: [files], prints: [..]} - kept in /data (VISITS_FILE)
    // the last settings Home Assistant sent, kept: an add-on started (updated) before the integration is back keeps faces
    // on for the cameras that had them (0.14.1 switched them off: "off for this camera" until the entry was reloaded)
    // what the automatic answer was each time the owner named someone by hand (0.27, corrections.js)
    this.corrections = new Corrections(dataDir || null);
    this.cfgFile = dataDir ? path.join(dataDir, "faces_config.json") : null;
    this.dataDir = dataDir;
    if (this.cfgFile) {
      try { this.configure(JSON.parse(fs.readFileSync(this.cfgFile, "utf8")), { keep: false }); } catch (_e) { /* first start */ }
    }
    this.visitsFile = dataDir ? path.join(dataDir, VISITS_FILE) : null;
    this._saveT = null;
    this._written = null;
    this.visitIds = null;  // () -> the visit list's ids (runtime): the faces of the others let go when written
    this._load();
  }

  /** The visits' faces from /data (none yet - an add-on from before 0.31.1 - or prints of another kind: none, as before). */
  _load() {
    if (!this.visitsFile) return;
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(this.visitsFile, "utf8")); } catch (_e) { return; }
    if (!saved || saved.model !== FACE_MODEL || !Array.isArray(saved.visits)) return;
    const table = Array.isArray(saved.prints) ? saved.prints.map(unpackPrint) : [];
    // (one print shared by a face, its votes and the visit's list is written once and read back as one array again)
    const back = (x) => {
      if (Array.isArray(x)) return x.map(back);
      if (x && typeof x === "object") {
        if (Object.keys(x).length === 1 && Number.isInteger(x.$p)) return table[x.$p] || null;
        return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, back(v)]));
      }
      return x;
    };
    for (const [id, v] of saved.visits.slice(-KEEP_VISITS)) {
      if (!id || !v || !Array.isArray(v.faces)) continue;
      const one = back(v);
      this.byVisit.set(id, { eufy: [], sent: 0, matches: [], crops: [], prints: [], ...one });
    }
    for (const v of this.byVisit.values()) for (const f of v.faces) if (Number(f.id) > this._fid) this._fid = Number(f.id);
    this._sweep();
    this._written = this._json();
  }

  /**
   * Faces whose crop has gone (the clip's hours are over) taken out, with their frames' votes; a visit with nothing left
   * goes. known: the visits that still exist (the visit list) - the others go too. -> how many visits went
   */
  _sweep(known = null) {
    let gone = 0;
    for (const [id, v] of [...this.byVisit]) {
      if (known && !known.has(id)) { this.byVisit.delete(id); gone += 1; continue; }
      const has = (crop) => { const f = crop ? this.store && this.store.file(crop, "jpg") : null; return !!f && fs.existsSync(f); };
      const keep = v.faces.filter((f) => has(f.crop));
      if (keep.length !== v.faces.length) {
        const ids = new Set(keep.map((f) => f.id));
        v.matches = (v.matches || []).filter((m) => (m.fid != null ? ids.has(m.fid) : has(m.crop)));
        v.faces = keep;
        v.crops = (v.crops || []).filter((c) => keep.some((f) => f.crop === c));
        v.prints = keep.map((f) => f.print).filter(Boolean);
      }
      if (!v.faces.length && !(v.eufy || []).length && !(v.matches || []).length) { this.byVisit.delete(id); gone += 1; }
    }
    return gone;
  }

  /** The visits that still exist (the visit list, after a start): the faces of the others are let go. */
  prune(ids) {
    const n = this._sweep(new Set(ids || []));
    this._saveSoon();
    return n;
  }

  _json() {
    const table = [], at = new Map();
    const pack = (x) => {
      if (isPrint(x)) {
        if (!at.has(x)) { at.set(x, table.length); table.push(packPrint(x)); }
        return { $p: at.get(x) };
      }
      if (Array.isArray(x)) return x.map(pack);
      if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined).map(([k, v]) => [k, pack(v)]));
      return x;
    };
    const visits = [...this.byVisit].map(([id, v]) => [id, pack(v)]);
    return JSON.stringify({ version: 1, model: FACE_MODEL, visits, prints: table });
  }

  /** Written a second after a change (once for many), atomically; nothing when nothing changed. */
  _saveSoon() {
    if (!this.visitsFile || this._saveT) return;
    this._saveT = setTimeout(() => { this._saveT = null; this.save(); }, SAVE_MS);
    if (this._saveT.unref) this._saveT.unref();
  }

  save() {
    if (!this.visitsFile) return false;
    if (this._saveT) { clearTimeout(this._saveT); this._saveT = null; }
    // (visitIds: the visit list's ids, when told - the faces of visits that fell off it aren't kept)
    if (this.visitIds) { try { const ids = this.visitIds(); if (Array.isArray(ids) && ids.length) this._sweep(new Set(ids)); } catch (_e) { /* all kept */ } }
    const out = this._json();
    if (out === this._written) return false;
    try {
      fs.writeFileSync(`${this.visitsFile}.tmp`, out, { mode: 0o600 });
      fs.renameSync(`${this.visitsFile}.tmp`, this.visitsFile);
      this._written = out;
      return true;
    } catch (_e) { return false; /* next time */ }
  }

  /** The add-on stopping: what is still to be written, written now. */
  stop() { this.save(); }

  /** Home Assistant's settings: on/off, CompreFace (url + key), threshold, and which cameras may. */
  configure(c, { keep = true } = {}) {
    this.cfg = { enabled: !!c.enabled, url: c.url ? String(c.url).replace(/\/+$/, "") : null, key: c.key || null,
                 threshold: Number(c.threshold) > 0 ? Number(c.threshold) : 0.85, cameras: { ...(c.cameras || {}) },
                 engines: ["builtin", "compreface", "both"].includes(c.engines) ? c.engines : (c.url && c.key ? "both" : "builtin"),
                 builtin_threshold: builtinThreshold(c.builtin_threshold) };
    if (keep && this.cfgFile) {
      try { fs.writeFileSync(`${this.cfgFile}.tmp`, JSON.stringify(this.cfg), { mode: 0o600 }); fs.renameSync(`${this.cfgFile}.tmp`, this.cfgFile); } catch (_e) { /* memory */ }
    }
  }

  allowed(sn) { return this.cfg.enabled && this.cfg.cameras[sn] !== false; }

  useBuiltin() { return !!(this.printer && this.bank) && this.cfg.engines !== "compreface"; }
  useCf() { return !!(this.cfg.url && this.cfg.key) && this.cfg.engines !== "builtin"; }

  _v(visit) {
    if (!this.byVisit.has(visit)) this.byVisit.set(visit, { eufy: [], sent: 0, matches: [], crops: [], prints: [], faces: [] });
    if (this.byVisit.size > KEEP_VISITS) this.byVisit.delete(this.byVisit.keys().next().value);
    this._saveSoon();
    return this.byVisit.get(visit);
  }

  /** A face found on the visit: its crop and (built-in) print kept together - so the one tapped is the one taught. */
  _push(v, crop, print, front = false, size = 0, matched = null, score = 0, spot = null, norm = 0, sn = null, lm = null, track = null) {
    this._last = null;
    this._saveSoon();  // (the face this one is - new, or the one it was merged into: its frame votes with it)
    if (v.faces.some((f) => f.crop === crop)) return false;
    // the same person seen twice (two clips, the person box and the whole frame): one face - the clearer kept (the larger,
    // when how clear they are isn't known). Also one followed person's (track) two frames that don't look alike, one of
    // them turned away - unless both are clear and plainly two people (two tracks mixed up)
    if (print) {
      const now = clarity({ score, norm, lm });
      const mixed = (f) => learnable(f) && learnable({ score, norm, lm }) && cosine(f.print, print) < TWO_PEOPLE;
      const same = v.faces.find((f) => f.print && cosine(f.print, print) >= this.cfg.builtin_threshold)
        || (track ? v.faces.find((f) => f.print && f.track === track && !mixed(f)) : null);
      if (same) {
        const was = clarity(same);
        if (now != null && was != null && Math.abs(now - was) > 0.05 * was ? now > was : size > (same.size || 0)) {
          same.crop = crop; same.print = print; same.size = size; same.score = score || same.score || 0; same.norm = norm || same.norm || 0;
          if (lm === true || lm === false) same.lm = lm; else delete same.lm;
        }
        if (matched && !same.matched) same.matched = matched;
        if (spot) same.spots = [...(same.spots || []), spot].slice(-8);
        this._last = same;
        return false;
      }
    }
    // spots: where this face's person box was ({clip file, t: the second, box}) - ties the name to its track (spotsOf)
    // id: stays while its crop may be swapped for a larger one; sn: its camera (that camera's own threshold)
    const f = { id: ++this._fid, crop, print: print || null, size: size || 0, matched: matched || null, score: score || 0, norm: norm || 0, eufy: null,
                spots: spot ? [spot] : [], sn: sn || null };
    if (track) f.track = track;
    if (lm === true || lm === false) f.lm = lm;  // (whether its points look like a face - the learn gate, faceprint.plausible)
    this._last = f;
    if (front) { v.faces.unshift(f); v.crops.unshift(crop); if (print) v.prints.unshift(print); }
    else { v.faces.push(f); v.crops.push(crop); if (print) v.prints.push(print); }
    return true;
  }

  /**
   * A print against the taught people, its face's YuNet score included (under 0.85: at most "maybe"), at its camera's own
   * threshold, the owner's "Ikke X?" faces ruling X out.
   */
  _match(print, score, sn = null) {
    return matchPrint(print, this.bank.people, this._thr(sn), undefined, { score: score || 0, neg: this._neg(), second: this._second() });
  }

  _neg() { return this.bank && this.bank.negPrints ? this.bank.negPrints() : {}; }

  /** The secondary prints (hand-named faces under the gate, 0.27): at most "maybe" alone - faceprint.matchPrint. */
  _second() { return this.bank && this.bank.secondPrints ? this.bank.secondPrints() : null; }

  now() { return Date.now(); }

  /** A camera's sure threshold: the built-in threshold (the setting) and the camera's learnt offset. */
  _thr(sn) { return this.cfg.builtin_threshold + (sn ? this.camOffset(sn) : 0); }

  _cams() {
    if (!this._camOff) {
      this._camOff = {};
      if (this.dataDir) { try { this._camOff = JSON.parse(fs.readFileSync(path.join(this.dataDir, "face_cameras.json"), "utf8")) || {}; } catch (_e) { /* none yet */ } }
    }
    return this._camOff;
  }

  /** A camera's offset now: what was learnt, halved every CAM_HALF since. */
  camOffset(sn, now = this.now()) {
    const c = this._cams()[sn];
    if (!c || !Number.isFinite(c.off)) return 0;
    return c.off * Math.pow(0.5, Math.max(0, now - (c.at || now)) / CAM_HALF);
  }

  /** One correction's step on a camera (+ stricter, - milder), within the caps; kept on disk. */
  _camStep(sn, d, now = this.now()) {
    if (!sn) return 0;
    const off = Math.round(Math.min(CAM_MAX_UP, Math.max(-CAM_MAX_DOWN, this.camOffset(sn, now) + d)) * 1e4) / 1e4;
    this._cams()[sn] = { off, at: now };
    if (this.dataDir) {
      const f = path.join(this.dataDir, "face_cameras.json");
      try { fs.writeFileSync(`${f}.tmp`, JSON.stringify(this._camOff)); fs.renameSync(`${f}.tmp`, f); } catch (_e) { /* memory */ }
    }
    return off;
  }

  /** Every camera's offset now (3 decimals; the add-on's state) - {sn: offset}. */
  cameraOffsets(now = this.now()) {
    const out = {};
    for (const sn of Object.keys(this._cams())) { const o = Math.round(this.camOffset(sn, now) * 1000) / 1000; if (o) out[sn] = o; }
    return out;
  }

  /**
   * Was this face a near miss for `name`: a clear face (YuNet >= SURE_SCORE) whose score for them came just under its
   * camera's threshold (within the maybe band) - and none of their "Ikke" faces rules it out.
   */
  _nearMiss(f, name) {
    if (!f || !f.print || !f.sn || !this.bank || !(Number(f.score) >= SURE_SCORE)) return false;
    const prints = this.bank.people[name];
    if (!prints || !prints.length) return false;
    const s = personScore(f.print, prints).score, thr = this._thr(f.sn);
    return s < thr && s >= thr - NEAR && !negBlocked(f.print, this._neg()[name], s, thr);
  }

  /**
   * A name added by hand on a visit (no face tapped): each camera whose unnamed face just missed them gets a little milder.
   * No such face: nothing changes. -> the cameras moved
   */
  nearMiss(visit, name) {
    const v = this.byVisit.get(visit);
    if (!v || !name) return [];
    const cams = new Set(this._usable(v).filter((f) => !f.name && !f.matched && this._nearMiss(f, name)).map((f) => f.sn));
    for (const sn of cams) this._camStep(sn, -CAM_DOWN);
    return [...cams];
  }

  /**
   * The visit's built-in answers voted per person (0.26): every frame of one person - the same track in a clip, or the
   * same face seen again (merged in _push) - gives one answer (faceprint.voteMatch), not each frame its own. Made again
   * each time from the prints kept, so an "Ikke X?" or a camera's new threshold counts at once. Each face carries its
   * group's sure name (matched). Older matches without a print (and CompreFace's answers) stay as they were.
   */
  _voted(visit, v) {
    const ms = v.matches || [];
    if (!this.bank || !ms.some((m) => m.print)) return ms;
    const tracks = (this.tracksOf && this.tracksOf(visit)) || [];
    const up = new Map();
    const root = (k) => { if (!up.has(k)) up.set(k, k); while (up.get(k) !== k) k = up.get(k); return k; };
    for (const m of ms) {
      if (!m.print) continue;
      const t = trackKey(tracks, m.spot), a = root(`f${m.fid}`);
      if (t) { const b = root(`t${t}`); if (a !== b) up.set(b, a); }
    }
    const groups = new Map(), out = [];
    for (const m of ms) {
      if (!m.print) { out.push(m); continue; }
      const g = root(`f${m.fid}`);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(m);
    }
    for (const list of groups.values()) {
      const b = list.length === 1 ? this._match(list[0].print, list[0].q, list[0].sn)
        : voteMatch(list.map((m) => ({ print: m.print, score: m.q || 0, same: this._thr(m.sn) })), this.bank.people, undefined, { neg: this._neg(), second: this._second() });
      out.push({ ...list[0], builtin: b });
      for (const m of list.slice(1)) if (m.cf !== undefined) out.push({ cf: m.cf, crop: m.crop });
      const sure = this._sure(v, b), fids = new Set(list.map((m) => m.fid));
      for (const f of v.faces) if (fids.has(f.id) && f.matched !== sure) { f.matched = sure; this._saveSoon(); }
    }
    return out;
  }

  /** The sure name of a match on this visit - none when the body said it is someone else (veto). */
  _sure(v, m) { return m && !m.maybe && !((v && v.veto) || []).includes(m.name) ? m.name : null; }

  /**
   * The body's sure print names someone else than the face's sure name (one person on the visit): the face's name becomes
   * "maybe" on this visit, and its face can be named again. -> whether the visit is known
   */
  veto(visit, name) {
    const v = this.byVisit.get(visit);
    if (!v || !name) return false;
    v.veto = [...new Set([...(v.veto || []), name])];
    this._saveSoon();
    for (const f of v.faces) if (f.matched === name) f.matched = null;
    return true;
  }

  /**
   * The whole best frame searched for faces too (resized, all of them): a face at the edge of the picture, or one whose
   * person box was cut off, is found. Merged with the crop faces - the same person only once.
   */
  async wholeFrame(visit, sn, frameFile) {
    if (!visit || !this.allFaces || !this.useBuiltin() || (sn && !this.allowed(sn)) || !frameFile || !fs.existsSync(frameFile)) return 0;
    const base = path.basename(frameFile, ".jpg");
    const found = await this.allFaces(frameFile, (i) => this.store.file(`${base}-whole-${i}`, "jpg"));
    const v = this._v(visit);
    let n = 0;
    for (const f of found || []) {
      if (f.size < MIN_FACE) { try { fs.unlinkSync(f.crop); } catch (_e) { /* gone */ } continue; }
      const m = this._match(f.print, f.score, sn);
      const crop = path.basename(f.crop, ".jpg");
      // (its frame, for the vote: _voted - its size, norm and points too: a face of its own after a split, _twin)
      const vote = { builtin: m, crop, print: f.print, q: f.score || 0, sn: sn || null, size: f.size || 0, norm: f.norm || 0, ...(f.lm === true || f.lm === false ? { lm: f.lm } : {}) };
      if (this._push(v, crop, f.print, false, f.size, this._sure(v, m), f.score || 0, null, f.norm || 0, sn, f.lm)) {
        v.matches.push({ ...vote, fid: this._last.id });
        n += 1;
      } else {
        // the same person as a face already here: not a face of its own, but its frame still votes with that face
        if (this._last && this._last.id) v.matches.push({ ...vote, fid: this._last.id });
        if (this._last && this._last.crop === crop) continue;  // (the better picture of that face: its crop is kept - it was deleted, and the face vanished)
        try { fs.unlinkSync(f.crop); } catch (_e) { /* gone */ }
      }
    }
    return n;
  }

  _usable(v) {
    const all = (v ? v.faces : []).filter((f) => { const file = this.store.file(f.crop, "jpg"); return file && fs.existsSync(file) && (f.print || !this.useBuiltin()); });
    // with a clear face on the visit, the poor ones (the back of a head, a hood: under even the secondary gate) aren't
    // shown beside it, nor asked about - a name on them teaches nothing. Only poor ones, or one with a name: as they are
    if (!all.some((f) => learnable(f))) return all;
    return all.filter((f) => f.name || !(f.score > 0 && f.norm > 0) || (secondLearnable(f) && f.lm !== false));
  }

  /** The visit's usable faces (at most 3): one thumbnail each on "Who is it?" - tap one, then the name. */
  facesOf(visit) { return this._usable(this.byVisit.get(visit)).slice(0, MAX_FACES).map((f, i) => ({ i, crop: f.crop, name: f.name || f.matched || f.eufy || null })); }

  /**
   * Where each named face's person was: [{file, t, box, name}] - the visit's tracks get their names from these (visits.view,
   * per-person home/away). The name is the face's own (taught, matched, or Eufy's placed on it); none: left out.
   */
  spotsOf(visit) {
    const v = this.byVisit.get(visit);
    if (!v) return [];
    return v.faces.flatMap((f) => { const name = f.name || f.matched || f.eufy || f.cf; return name ? (f.spots || []).map((x) => ({ ...x, name })) : []; });
  }

  /** A face's name on this visit (the one taught to it, or corrected): set, or cleared with null. */
  nameFace(visit, faceIndex, name) {
    const f = this._usable(this.byVisit.get(visit))[Number(faceIndex) || 0];
    if (f) { f.name = name || null; this._saveSoon(); }
    return !!f;
  }

  /**
   * The visit's people after naming: each named face once, then whoever else was already sure (Eufy, a match), then one
   * "unknown" per face still without a name.
   */
  namedPeople(visit, before = [], crowd = 0) {
    const faces = this.facesOf(visit);
    const named = [...new Set(faces.filter((f) => f.name).map((f) => f.name))];
    const out = named.map((name) => ({ name, source: "manual", confidence: 1, maybe: false }));
    // never more names than people seen at once (crowd: the most in one frame): one person with a face named "Anna"
    // kept the name the visit had before too - "Anna og Bo" for Bo alone
    const cap = crowd > 0 ? Math.max(crowd, named.length) : Infinity;
    for (const p of before || []) if (out.length < cap && p && p.name && !p.maybe && !named.includes(p.name)) out.push(p);
    const unnamed = faces.filter((f) => !f.name).length;
    const sureOthers = out.length - named.length;
    for (let i = 0; i < Math.min(Math.max(0, unnamed - sureOthers), cap - out.length); i++) out.push({ name: null });
    return out;
  }

  /** Eufy's own name on a person event (only when faces are on for that camera). `at`: when (a visit split later). */
  eufy(visit, sn, name, at = null) {
    if (!visit || !this.allowed(sn) || name === undefined) return null;
    const v = this._v(visit);
    v.eufy.push(name);
    v.eufyAt = [...(v.eufyAt || []), at];
    return this.people(visit);
  }

  /**
   * A visit split in two (visits.split): the faces found on the moved clips (their crops and spots are named after the
   * clip), with their matches, go to the new visit; Eufy's names from `at` on too. Each frame's vote goes with the clip it
   * was seen in (its crop) - one without a crop (before 0.25.5) with its face. One person seen on both parts (one face, its
   * frames on both): the part without the face gets a face of its own from those frames (_twin). -> whether there was
   * anything to move
   */
  split(from, to, clipIds, at) {
    const v = this.byVisit.get(from);
    if (!v) return false;
    const ids = [...(clipIds || [])];
    const mine = (f) => !!f && ids.some((id) => String(f).startsWith(`${id}-`));
    const n = this._v(to);
    const go = v.faces.filter((f) => mine(f.crop)), goIds = new Set(go.map((f) => f.id));
    v.faces = v.faces.filter((f) => !go.includes(f));
    n.faces.push(...go);
    const goes = (m) => (m.crop ? mine(m.crop) : m.fid != null && goIds.has(m.fid));
    n.matches.push(...v.matches.filter(goes));
    v.matches = v.matches.filter((m) => !goes(m));
    const crops = new Set(go.map((f) => f.crop));
    n.crops.push(...v.crops.filter((c) => crops.has(c) || mine(c)));
    v.crops = v.crops.filter((c) => !(crops.has(c) || mine(c)));
    this._twin(v, n, mine);
    this._twin(n, v, (c) => !mine(c));
    n.prints = n.faces.map((f) => f.print).filter(Boolean);
    v.prints = v.faces.map((f) => f.print).filter(Boolean);
    n.sent = go.length;
    v.sent = Math.max(0, v.sent - go.length);
    // (times line up with the names from the end: a name without one - from before 0.25.5 - stays)
    const pad = v.eufy.length - (v.eufyAt || []).length, when = v.eufy.map((_x, i) => (i >= pad ? v.eufyAt[i - pad] : null));
    const later = when.map((t) => t != null && t >= at);
    n.eufy.push(...v.eufy.filter((_x, i) => later[i]));
    n.eufyAt = [...(n.eufyAt || []), ...when.filter((_x, i) => later[i])];
    v.eufy = v.eufy.filter((_x, i) => !later[i]);
    v.eufyAt = when.filter((_x, i) => !later[i]);
    n.eufyPics = [...(v.eufyPics || [])];
    return true;
  }

  /**
   * After a split: a face on `home` whose frames' votes went to `other` (the same person seen on both parts) - `other` gets
   * a face of its own for them: the best of those frames (a crop still there first, then YuNet's score), the votes now
   * its own, and the face's spots on `other`'s clips with it. Its name comes from its votes (_voted), as on any visit.
   */
  _twin(home, other, onOther) {
    for (const f of home.faces) {
      const votes = (other.matches || []).filter((m) => m.fid === f.id && m.print);
      if (!votes.length) continue;
      const has = (m) => { const file = m.crop ? this.store && this.store.file(m.crop, "jpg") : null; return !!file && fs.existsSync(file); };
      const best = votes.slice().sort((a, b) => (has(b) - has(a)) || ((b.q || 0) - (a.q || 0)))[0];
      const spots = (f.spots || []).filter((x) => x && onOther(x.file));
      f.spots = (f.spots || []).filter((x) => !spots.includes(x));
      if (best.crop && other.faces.some((g) => g.crop === best.crop)) { const g = other.faces.find((x) => x.crop === best.crop); for (const m of votes) m.fid = g.id; continue; }
      const t = { id: ++this._fid, crop: best.crop || `${f.crop}-split`, print: best.print, size: best.size || 0, matched: null, score: best.q || 0,
                  norm: best.norm || 0, eufy: null, spots: spots.length ? spots : best.spot ? [best.spot] : [], sn: best.sn || f.sn || null };
      if (best.lm === true || best.lm === false) t.lm = best.lm;
      for (const m of votes) m.fid = t.id;
      other.faces.push(t);
      if (best.crop && !(other.crops || []).includes(best.crop)) other.crops.push(best.crop);
    }
  }

  /**
   * One look at a person in a frame: how clear is the face there? -> {score, norm, size, lm} | null (no face, too small).
   * Nothing is kept - the clearest frame of a person then goes through clip() (pipeline._bestFaces).
   */
  async look(frameFile, box) {
    if (!this.useBuiltin() || !frameFile || !fs.existsSync(frameFile)) return null;
    const out = `${frameFile.replace(/\.jpg$/, "")}-look.jpg`;
    try {
      if (!(await this.crop(frameFile, box, out))) return null;
      const fp = await this.printer(out);
      return fp && fp.size >= MIN_FACE ? { score: fp.score, norm: fp.norm, size: fp.size, lm: fp.lm } : null;
    } finally { try { fs.unlinkSync(out); } catch (_e) { /* never made */ } }
  }

  /** After a clip's detection: its person crop through the engines in use (built-in, CompreFace), within MAX_CROPS. */
  async clip(visit, sn, hits) {
    if (!visit || !this.allowed(sn) || !(this.useBuiltin() || this.useCf())) return null;
    const v = this._v(visit);
    const seenBoxes = new Set();
    // (a person's clear face on a later clip always gets its turn: the earlier clips' poor ones had used up the room)
    const clear = (hits || []).filter((h) => h && h.track && h.clear >= LEARN_NORM && v.sent < 2 * MAX_CROPS);
    for (const h of [...clear, ...pickCrops((hits || []).filter((x) => !clear.includes(x)), Math.max(0, MAX_CROPS - v.sent))]) {
      // (several people in one frame: a crop each - named by its box, so they don't overwrite each other)
      const key = `${h.file}|${(h.box || []).map((x) => Math.round(x * 50)).join(",")}`;
      if (seenBoxes.has(key)) continue;
      seenBoxes.add(key);
      const name = v.faces.some((f) => f.crop === `${h.file}-face`) || seenBoxes.size > 1 ? `${h.file}-face-${Math.round((h.box || [0, 0])[1] * 1000)}` : `${h.file}-face`;
      const out = this.store.file(name, "jpg");
      if (!out || !(await this.crop(this.store.file(h.file, "jpg"), h.box, out))) continue;
      v.sent += 1;
      const r = { crop: name };  // (which face it is: a visit split later moves the match with its face)
      let print = null, size = 0, score = 0, norm = 0, lm = null;
      if (this.useBuiltin()) {
        const fp = await this.printer(out);
        if (fp && fp.size >= MIN_FACE) {
          print = fp.print;  // (memory only - written to the bank only if someone names it: teach)
          size = fp.size;
          score = fp.score || 0;
          norm = fp.norm || 0;
          lm = fp.lm;
          r.builtin = this._match(fp.print, score, sn);
        }
      }
      const spot = h.box && h.frame != null ? { file: h.file, t: h.frame, box: [...h.box] } : null;
      // (its frame kept for the vote: the print, YuNet's score, the camera and where the person was - _voted)
      if (print) Object.assign(r, { print, q: score, sn: sn || null, spot, size, norm, ...(lm === true || lm === false ? { lm } : {}) });
      if (!this._push(v, name, print, false, size, this._sure(v, r.builtin), score, spot, norm, sn, lm, h.track || null) && print) {
        if (h.track) v.sent -= 1;  // (another look at a person already counted)
        // the same person as a face already on this visit: not counted twice - but this frame votes with that face
        if (this._last && this._last.id) v.matches.push({ ...r, fid: this._last.id });
        continue;
      }
      if (print && this._last) r.fid = this._last.id;
      if (this.useCf()) r.cf = await this.recognize(out);
      if (r.cf && r.cf.name && !r.cf.maybe) {
        const fc = v.faces.find((f) => f.crop === name);
        if (fc) fc.cf = r.cf.name;  // (CompreFace's sure name: only for tying the face to its track - spotsOf)
      }
      if (r.builtin !== undefined || r.cf !== undefined) v.matches.push(r);
    }
    return this.people(visit);
  }

  /**
   * A usable face for this visit: a crop with a print for the built-in engine (or just a crop for CompreFace alone). Only
   * then are "It's …" buttons offered - a tap on a visit without one could only fail.
   */
  teachable(visit) {
    const v = this.byVisit.get(visit);
    if (!this.useBuiltin() && !this.useCf()) return false;
    // (0.16.0: as long as any face is still without a name - the others can be named too)
    return this._usable(v).some((f) => !f.name && !f.matched && !f.eufy);
  }

  /**
   * The fallback: no usable face from the person crop (none found at night, or no face in it) - the clip's whole frames
   * searched for a face, the largest kept like a crop. -> whether the visit now has a usable face.
   */
  async fromClip(visit, sn, clipFile, clipId) {
    const why = (result, size) => { this.lastFrom = { result, size: size || null }; };
    if (!visit || !(this.useBuiltin() || this.useCf())) { why("skipped: faces are off"); return this.teachable(visit); }
    if (!this.clipFace) { why("skipped: detection is off"); return this.teachable(visit); }
    if (sn && !this.allowed(sn)) { why("skipped: face recognition is off for this camera"); return false; }
    if (this.teachable(visit)) { why("already has one"); return true; }
    if (!clipFile || !fs.existsSync(clipFile)) { why("skipped: no picture"); return false; }
    const name = `${clipId || visit}-face`;
    const out = this.store.file(name, "jpg");
    const fp = await this.clipFace(clipFile, out);
    if (!fp) { why("none (skipped: detection off)"); return false; }
    if (fp.size < MIN_FACE) { why("too small", fp.size); return false; }
    if (!out || !fs.existsSync(out)) { why("found, but its picture couldn't be kept", fp.size); return false; }
    const v = this._v(visit);
    this._push(v, name, fp.print, true, fp.size, null, fp.score || 0, null, fp.norm || 0, sn, fp.lm);
    const fid = this._last ? this._last.id : null;
    if (this.useBuiltin()) v.matches.push({ builtin: this._match(fp.print, fp.score, sn), crop: name, ...(fp.print && fid ? { print: fp.print, q: fp.score || 0, sn: sn || null, fid } : {}) });
    why("found", fp.size);
    return true;
  }

  /**
   * Eufy's own face recognition taught the built-in engine: a face Eufy knows (not a stranger) on an event, under the name
   * Eufy gave - best effort, only with faces on, a clear face, never twice the same, at most `max` per person.
   */
  async learnFromEufy(name, imageFile, { max = 10 } = {}) {
    if (!name || !this.cfg.enabled || !this.useBuiltin() || !imageFile || !fs.existsSync(imageFile)) return false;
    const fp = await this.printer(imageFile);
    if (!fp || fp.size < MIN_FACE || !learnable(fp)) return false;  // (only a clear face: the quality gate)
    const mine = this.bank.people[name] || [];
    if (mine.length >= max) return false;
    if (mine.some((p) => cosine(p, fp.print) > 0.95)) return false;  // (the same picture again)
    if (!this._eufyMayTeach(name, fp)) return false;
    this.bank.add(name, fp.print, { source: "eufy", score: fp.score, norm: fp.norm, full: true });
    return true;
  }

  /**
   * Eufy's name may be learnt from this face: never when the face is already surely someone else (Eufy can be wrong too),
   * nor when it is one the owner said isn't them ("Ikke X?").
   */
  _eufyMayTeach(name, face) {
    const m = this._match(face.print, face.score, face.sn);
    if (m && !m.maybe && m.name !== name) return false;
    const own = this.bank.people[name] ? personScore(face.print, this.bank.people[name]).score : -1;
    return !negBlocked(face.print, this._neg()[name], own, this._thr(face.sn));
  }

  /** Forget a person in the built-in engine (their prints). */
  forget(name) { return this.bank ? this.bank.remove(name) : false; }

  people(visit) {
    const v = this.byVisit.get(visit);
    if (!v) return [];
    const out = combine(v.eufy, this._voted(visit, v));
    // the body said someone else (veto): the face's own name is only "maybe" on this visit
    for (const p of out) if (p.name && p.source === "builtin" && (v.veto || []).includes(p.name)) { p.maybe = true; p.vetoed = true; p.confidence = Math.min(p.confidence, 0.49); }
    // Eufy named someone, but not which of several faces: shown as "Eufy: Bo – hvilket ansigt?", the faces still open
    for (const p of out) if (p.name && (v.openEufy || []).includes(p.name)) p.open = true;
    if ((v.openEufy || []).length) {
      // one unknown for each open face beyond the names Eufy gave for them
      const free = this._usable(v).filter((f) => !f.name && !f.matched && !f.eufy).length;
      const kept = out.filter((p) => p.name);
      for (let i = 0; i < free - v.openEufy.length; i++) kept.push({ name: null, source: "eufy", confidence: 0, maybe: false });
      return kept;
    }
    return out;
  }

  /**
   * Eufy's own picture of the named person (the event picture that came with its name): its face print, memory only. Used
   * only when the picture holds exactly one face - with two people in it, it doesn't say which one Eufy meant.
   */
  eufyPicture(visit, name, faces) {
    const n = eufyName(name);
    const one = (faces || []).filter((f) => f && f.print && (f.size || 0) >= MIN_FACE);
    if (!visit || !n || one.length !== 1) return false;
    const v = this._v(visit);
    v.eufyPics = [...(v.eufyPics || []).filter((x) => x.name !== n), { name: n, print: one[0].print }];
    return true;
  }

  /**
   * Eufy's names put on the right face. For each name Eufy gave (that no face carries yet):
   *  1. picture: Eufy's own picture of them matches one of the faces (the best above the threshold)
   *  2. elimination: the other faces are known (the built-in engine, or a person named them) - exactly one is left
   *  3. single: only one person was on the visit's clips, with one face
   *  else open: "Eufy: Bo – hvilket ansigt?", nothing guessed.
   * -> {how: "picture"|"elimination"|"single"|"open"|"agrees"|"none", teach: [{name, face, why}]} - teach: the faces that
   * are safe to learn from (a single person, or a close picture match), within the caps (checked by the caller).
   */
  place(visit, { persons = null } = {}) {
    const v = this.byVisit.get(visit);
    if (!v) return { how: "none", teach: [] };
    const names = [...new Set((v.eufy || []).map(eufyName).filter(Boolean))];
    const faces = this._usable(v);
    const hows = [], teach = [];
    v.openEufy = [];
    this._saveSoon();
    for (const n of names) {
      if (faces.some((f) => f.name === n || f.matched === n || f.eufy === n)) { hows.push("agrees"); continue; }
      const free = faces.filter((f) => !f.name && !f.matched && !f.eufy);
      if (!free.length) { hows.push("none"); continue; }
      const pic = (v.eufyPics || []).find((x) => x.name === n);
      if (pic) {
        const scored = free.filter((f) => f.print).map((f) => ({ f, s: cosine(f.print, pic.print) })).sort((a, b) => b.s - a.s);
        if (scored.length && scored[0].s >= this.cfg.builtin_threshold && (!scored[1] || scored[0].s - scored[1].s > 0.05)) {
          scored[0].f.eufy = n;
          hows.push("picture");
          if (scored[0].s >= EUFY_PIC_SURE) teach.push({ name: n, face: scored[0].f, why: "picture" });
          continue;
        }
      }
      if (free.length === 1) {
        free[0].eufy = n;
        const single = faces.length === 1 && (persons === null || persons <= 1);
        hows.push(single ? "single" : "elimination");
        if (single) teach.push({ name: n, face: free[0], why: "single" });
        continue;
      }
      v.openEufy.push(n);
      hows.push("open");
    }
    const order = ["open", "picture", "elimination", "single", "agrees", "none"];
    return { how: order.find((h) => hows.includes(h)) || "none", teach };
  }

  /**
   * Learn from Eufy when it's safe (see place): the face taught to the built-in engine under Eufy's name, marked as Eufy's -
   * only a large, clear face (the quality gate), at most EUFY_PER_DAY a day per person and EUFY_GAP apart (0.26: once a day
   * learnt too slowly), never a face that is surely someone else. "Ikke X?" takes it back like any teach. -> taught names
   */
  autoTeach(visit, list, { now = Date.now() } = {}) {
    if (!this.bank || !this.useBuiltin()) return [];
    const day = new Date(now).toDateString();
    this._auto = this._auto || this._loadAuto();
    const out = [], refine = [];
    for (const { name, face } of list || []) {
      if (!face || !face.print || (face.size || 0) < MIN_FACE || !learnable(face)) continue;
      // (before 0.26 the day of the one teach was kept: taken as one an hour ago)
      const was = this._auto[name];
      const times = (Array.isArray(was) ? was : was === day ? [now - EUFY_GAP] : []).filter((t) => new Date(t).toDateString() === day);
      if (times.length >= EUFY_PER_DAY || times.some((t) => now - t < EUFY_GAP)) continue;
      if ((this.bank.meta[name] || []).some((m) => m.visit === visit)) continue;
      if (!this._eufyMayTeach(name, face)) continue;
      const id = this.bank.add(name, face.print, { visit, source: "eufy", score: face.score, norm: face.norm, full: false });
      // then made again from its full-resolution crop (in the background): that print replaces it - or, when the full
      // picture shows a poor face after all, it is taken out again
      refine.push(this._refine(name, id, this.store.file(face.crop, "jpg")));
      face.name = name;
      this._auto[name] = [...times, now];
      out.push(name);
    }
    if (out.length) { this._saveAuto(); this._saveSoon(); }
    this.refining = Promise.all(refine);  // (tests wait for it)
    return out;
  }

  /**
   * The print a face is learnt from: made again from its full-resolution crop (`file`) by the learn printer - a face
   * found there that isn't clear enough is not learnt; none found there (or no learn printer): the face's own print, when
   * the face itself was clear. -> {ok, print, score, norm, box, full} | {ok: false, why}
   */
  async _learnPrint(seen, file, { second = false } = {}) {
    // second (0.27): a face named by hand that misses the gate - its best print kept as `second` when it passes the
    // secondary gate (faceprint.secondLearnable): learnt apart, never sure alone
    const mild = second && !!seen && !!seen.print && secondLearnable(seen);
    if (!seen || !seen.print || (!learnable(seen) && !mild)) return { ok: false, why: poorWhy(seen) };
    let lp = null;
    if (this.learnPrinter && file && fs.existsSync(file)) { try { lp = await this.learnPrinter(file); } catch (_e) { lp = null; } }
    const full = lp && Array.isArray(lp.print) && lp.print.length === 128;
    const cand = full ? { print: lp.print, score: lp.score, norm: lp.norm, box: lp.box || null, full: true }
      : { print: seen.print, score: seen.score, norm: seen.norm, box: null, full: false };
    if (learnable(seen) && learnable(cand)) return { ok: true, ...cand };
    const why = learnable(seen) ? poorWhy(cand) : poorWhy(seen);
    const out = { ok: false, why, ...(full ? { full: true } : {}) };
    if (second) {
      // (the full-resolution print when there is one - else the face's own; the better of the two by the mild gate)
      const pick = secondLearnable(cand) ? cand : !full ? null : secondLearnable(seen) ? { print: seen.print, score: seen.score, norm: seen.norm, box: null, full: false } : null;
      if (pick) out.second = pick;
    }
    return out;
  }

  /** An auto-learnt print made again from its full-resolution crop (see _learnPrint), and its learnt picture made. */
  async _refine(name, id, file) {
    try {
      const lp = this.learnPrinter && file && fs.existsSync(file) ? await Promise.resolve(this.learnPrinter(file)).catch(() => null) : null;
      if (lp && Array.isArray(lp.print) && lp.print.length === 128) {
        if (!learnable(lp)) { this.bank.removeId(name, id); console.log(`a face auto-learnt from Eufy's name for ${name[0]}. taken out again: its full picture isn't clear (${poorWhy(lp)})`); return false; }
        this.bank.update(name, id, lp.print, { score: lp.score, norm: lp.norm, full: true });
      }
      await this._thumb(file, this.bank.thumb(id), lp && lp.box);
      return true;
    } catch (_e) { return false; }
  }

  _loadAuto() {
    if (!this.dataDir) return {};
    try { return JSON.parse(fs.readFileSync(path.join(this.dataDir, "eufy_teach.json"), "utf8")); } catch (_e) { return {}; }
  }

  _saveAuto() {
    if (!this.dataDir) return;
    try { fs.writeFileSync(path.join(this.dataDir, "eufy_teach.json"), JSON.stringify(this._auto)); } catch (_e) { /* memory */ }
  }

  /** The upper part of the person's box (where the face is), a little wider: CompreFace finds the face in it. */
  crop(frame, box, out) {
    if (this._crop) return this._crop(frame, box, out);
    if (!frame || !fs.existsSync(frame)) return Promise.resolve(false);
    const [y0, x0, y1, x1] = box;
    const w = Math.min(1, (x1 - x0) * 1.2), h = Math.min(1, (y1 - y0) * 0.55);
    const x = Math.max(0, Math.min(1 - w, x0 - (x1 - x0) * 0.1)), y = Math.max(0, y0 - (y1 - y0) * 0.05);
    const f = (n) => n.toFixed(4);
    return new Promise((ok) => {
      const p = spawn(this.ffmpeg, ["-v", "error", "-y", "-i", frame, "-vf", `crop=iw*${f(w)}:ih*${f(h)}:iw*${f(x)}:ih*${f(y)}`, "-q:v", "3", out], { stdio: "ignore" });
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
      p.on("exit", (code) => ok(code === 0));
      p.on("error", () => ok(false));
    });
  }

  async _post(path, form, extra = {}) {
    const r = await this.fetch(`${this.cfg.url}${path}`, { method: "POST", headers: { "x-api-key": this.cfg.key, ...extra }, body: form,
                                                         signal: AbortSignal.timeout(15e3) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }

  /** CompreFace's recognize: the best subject of the face it finds in the crop -> a match by the threshold, or null. */
  async recognize(file) {
    try {
      const form = new FormData();
      form.append("file", new Blob([fs.readFileSync(file)], { type: "image/jpeg" }), "face.jpg");
      const r = await this._post("/api/v1/recognition/recognize?limit=1&prediction_count=1&det_prob_threshold=0.8", form);
      const face = ((r.body && r.body.result) || [])[0];
      return face ? cfMatch(face.subjects, this.cfg.threshold) : null;
    } catch (_e) {
      return null;
    }
  }

  /**
   * The face a name given on the visit goes to: the one tapped (`faceIndex` in facesOf), else the first without a name,
   * else the first. null: no usable face.
   */
  faceFor(visit, faceIndex = null) {
    const usable = this._usable(this.byVisit.get(visit));
    if (!usable.length) return null;
    return (faceIndex !== null && faceIndex !== undefined && usable[Number(faceIndex)]) || usable.find((f) => !f.name) || usable[0];
  }

  /**
   * What the face a name goes to was called before (for the corrections log): {name, src} - src "manual" (named by hand
   * before), "builtin" (our own sure match), "eufy" (Eufy's name placed on it), "compreface"; name null: it had none.
   */
  faceGuess(visit, faceIndex = null) {
    const f = this.faceFor(visit, faceIndex);
    if (!f) return null;
    if (f.name) return { name: f.name, src: "manual" };
    if (f.matched) return { name: f.matched, src: "builtin" };
    if (f.eufy) return { name: f.eufy, src: "eufy" };
    if (f.cf) return { name: f.cf, src: "compreface" };
    return { name: null, src: null };
  }

  /**
   * teach_face: one of the visit's faces (the one tapped - `faceIndex` in facesOf, else the best) taught to the built-in
   * engine (its print, remembering this visit, with a small picture for the person's gallery) and to CompreFace when set.
   */
  async teach(visit, name, bestHits, clipFiles = [], faceIndex = null, { mild = true, crowd = 0 } = {}) {
    const builtin = !!(this.printer && this.bank), cf = !!(this.cfg.url && this.cfg.key);
    if (!builtin && !cf) throw new Error("no face engine is set up");
    const v = this._v(visit);
    if (!this._usable(v).length) {
      const h = pickCrops(bestHits, 1)[0];
      const crop = h ? `${h.file}-face` : null;
      const file = crop ? this.store.file(crop, "jpg") : null;
      if (h && file && (fs.existsSync(file) || await this.crop(this.store.file(h.file, "jpg"), h.box, file))) {
        const fp = builtin ? await this.printer(file) : null;
        this._push(v, crop, fp && fp.size >= MIN_FACE ? fp.print : null, true);
      }
    }
    // no face from the person crop (dark: no person found, or no face in it): the clip's whole frames
    if (!this._usable(v).length && clipFiles.length) {
      for (const c of clipFiles) if (await this.fromClip(visit, null, c.file, c.id)) break;
    }
    const usable = this._usable(v);
    if (!usable.length) throw Object.assign(new Error("no face found in the clip"), { code: "no_face" });
    const tapped = faceIndex !== null && faceIndex !== undefined && !!usable[Number(faceIndex)];
    const face = this.faceFor(visit, faceIndex);
    const subject = String(name).trim().slice(0, 60);
    // its camera just missed them (0.26): a little milder there - looked at before the face itself is learnt
    if (mild && subject && (!face.matched || face.matched === subject) && this._nearMiss(face, subject)) this._camStep(face.sn, -CAM_DOWN);
    face.name = subject || null;  // (each face teaches only its own name)
    const file = this.store.file(face.crop, "jpg");
    if (!subject) throw new Error("no name");
    // they said "Ikke <name>?" about this visit's face before, and now it is them after all: that negative goes
    if (this.bank && this.bank.removeNegativesFrom) this.bank.removeNegativesFrom(visit, subject);
    const taught = { subject, builtin: false, compreface: false };
    if (builtin && face.print) {
      // the quality gate: a poor face (turned, blurred - or no face at all) names the visit but is never learnt
      // (secondary prints, 0.27: only where the name surely belongs to this face - the face tapped, or the visit's one
      // face of one person)
      const clear = tapped || (usable.filter((f) => f.print).length === 1 && !(crowd > 1));
      const lp = await this._learnPrint(face, file, { second: clear && !!this.bank.addSecond });
      if (lp.ok) {
        const id = this.bank.add(subject, lp.print, { visit, score: lp.score, norm: lp.norm, full: lp.full });
        taught.builtin = true;
        taught.id = id;
        await this._thumb(file, this.bank.thumb(id), lp.box);
      } else {
        taught.poor = lp.why;
        taught.named = true;  // ("Set to <name> - the face couldn't be learnt from this visit")
        if (lp.second) {
          const id = this.bank.addSecond(subject, lp.second.print, { visit, score: lp.second.score, norm: lp.second.norm, full: lp.second.full });
          if (id) { taught.second = true; taught.id = id; await this._thumb(file, this.bank.thumb(id), lp.second.box); }
        }
      }
    }
    if (!cf) {
      if (!taught.builtin && !taught.poor) throw new Error("no clear face in this visit");
      return taught;
    }
    await this._post("/api/v1/recognition/subjects", JSON.stringify({ subject }), { "content-type": "application/json" });  // (exists: fine)
    const form = new FormData();
    form.append("file", new Blob([fs.readFileSync(file)], { type: "image/jpeg" }), "face.jpg");
    const r = await this._post(`/api/v1/recognition/faces?subject=${encodeURIComponent(subject)}`, form);
    if (r.status >= 300 && !taught.builtin) throw new Error(`CompreFace: ${r.status}`);
    taught.compreface = r.status < 300;
    return taught;
  }

  /**
   * "Not <name>?": what this visit taught `from` is taken back out of the built-in engine, and - if the right one is given -
   * that face is taught to them instead. -> {removed, taught}
   */
  async correct(visit, from, to, { bestHits = [], clipFiles = [], faceIndex = null } = {}) {
    const removed = this.bank ? this.bank.removeFrom(visit, from || null) : 0;
    const v = this.byVisit.get(visit);
    if (v) { v.matches = []; this._saveSoon(); }  // (the old answer isn't trusted any more)
    // the face that had the wrong name (the one asked about, else the one named `from`) loses it
    const usable = this._usable(v);
    const face = (faceIndex !== null && faceIndex !== undefined && usable[Number(faceIndex)]) || usable.find((f) => f.name === from);
    if (face) face.name = null;
    if (face && faceIndex === null) faceIndex = usable.indexOf(face);
    // remembered (0.26): this face is not `from` - a face like it never becomes them again; and when our own engine had
    // put them on it (at least "maybe", at its camera's threshold), that camera gets a little stricter. No face: nothing
    const nf = face || usable.find((f) => f.matched === from || f.eufy === from);
    let negative = null;
    if (from && nf && nf.print && this.bank && this.bank.addNegative) {
      const own = this.bank.people[from] ? personScore(nf.print, this.bank.people[from]).score : -1;
      if (nf.sn && own >= this._thr(nf.sn) - NEAR) this._camStep(nf.sn, CAM_UP);
      negative = this.bank.addNegative(from, nf.print, { visit, sn: nf.sn });
      await this._thumb(this.store.file(nf.crop, "jpg"), this.bank.thumb(negative));
      if (nf.matched === from) nf.matched = null;
    }
    let taught = null;
    // (the right name taught to a face that wrongly had another: that's no near miss - no milder camera)
    if (to) taught = await this.teach(visit, to, bestHits, clipFiles, faceIndex, { mild: false });
    return { removed, taught, ...(negative ? { negative } : {}) };
  }

  /**
   * A face from an uploaded photo (People → Add picture), taught like one from a visit: its print to the built-in engine,
   * a 96 px picture for the gallery, and to CompreFace when it's set up. The photo itself is never kept (the caller deletes it).
   */
  async teachPhoto(name, face) {
    const subject = String(name || "").trim().slice(0, 60);
    if (!subject || !face || !face.print || (face.size || 0) < MIN_FACE) throw Object.assign(new Error("no clear face in the picture"), { code: "no_face" });
    const taught = { subject, builtin: false, compreface: false };
    if (this.bank) {
      const lp = await this._learnPrint(face, face.crop);  // (its crop: from the photo at full resolution)
      if (!lp.ok) throw Object.assign(new Error("the face in the picture isn't clear enough"), { code: "poor_face", why: lp.why });
      taught.id = this.bank.add(subject, lp.print, { photo: true, score: lp.score, norm: lp.norm, full: lp.full });
      taught.builtin = true;
      await this._thumb(face.crop, this.bank.thumb(taught.id), lp.box);
    }
    if (this.cfg.url && this.cfg.key && this.cfg.engines !== "builtin" && face.crop && fs.existsSync(face.crop)) {
      try {
        await this._post("/api/v1/recognition/subjects", JSON.stringify({ subject }), { "content-type": "application/json" });
        const form = new FormData();
        form.append("file", new Blob([fs.readFileSync(face.crop)], { type: "image/jpeg" }), "face.jpg");
        taught.compreface = (await this._post(`/api/v1/recognition/faces?subject=${encodeURIComponent(subject)}`, form)).status < 300;
      } catch (_e) { /* the built-in one has it */ }
    }
    return taught;
  }

  /**
   * A learnt face's picture (THUMB px square) for the person's gallery and for making its print again later - best effort.
   * box: where the face is in the 640 picture `src` was fitted into (the learn printer's): the face and a margin cut from
   * `src` at its full resolution; without it the whole of `src`.
   */
  _thumb(src, dst, box = null) {
    if (this._mkThumb) return this._mkThumb(src, dst, box);
    if (!src || !dst || !fs.existsSync(src)) return Promise.resolve(false);
    try { fs.mkdirSync(path.dirname(dst), { recursive: true }); } catch (_e) { /* exists */ }
    const vf = `${Array.isArray(box) && box.length === 4 ? `${fullCrop(box, 0.35)},` : ""}scale=${THUMB}:${THUMB}:force_original_aspect_ratio=increase,crop=${THUMB}:${THUMB}`;
    return new Promise((ok) => {
      const p = spawn(this.ffmpeg, ["-v", "error", "-y", "-i", src, "-vf", vf, "-q:v", "3", dst], { stdio: "ignore" });
      p.on("exit", (code) => ok(code === 0));
      p.on("error", () => ok(false));
    });
  }
}

module.exports = { Faces, builtinThreshold, combine, cropResult, cfMatch, eufyName, pickCrops, trackKey, EUFY_CONFIDENCE, MAX_CROPS, MAX_FACES, MIN_FACE, THUMB,
                   EUFY_PER_DAY, EUFY_GAP, CAM_UP, CAM_DOWN, CAM_MAX_UP, CAM_MAX_DOWN, CAM_HALF };
