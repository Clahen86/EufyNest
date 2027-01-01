"use strict";
/**
 * "Natpatrulje" (night patrol), off by default - for cameras that turn (pan-tilt, e.g. the T8173 front-door camera).
 * Within the chosen night window (23:00-06:00 by default), every `every` minutes (30 by default, 15 at the least), the
 * camera's stream is opened once, the camera looks at its home position, turns through the chosen positions (Eufy's own
 * presets 2-4, or steps left/right from home) and EufyNest takes a look at each: a picture from the stream, the normal
 * detection on it (the masks respected). Then it turns back home - ALWAYS, also when something failed on the way - and
 * looks once more.
 *
 * Only what is unusual is told (the notification comes from Home Assistant, event "patrol_alert", with "Forkert"):
 *  - a person who isn't one of the household (no sure face of someone who lives here or visits often)
 *  - a car missing from one of its home spots (spots.js: seen parked there on 3+ days) in both home looks - a spot the
 *    car was seen driving off before the night began doesn't count (it left in the evening, as cars do)
 * The same finding is told once a night. "Forkert" on a person quiets that place of that position (30 days); on a car,
 * that spot (14 days).
 *
 * Never run: outside the window, while the camera is streaming or recording (an event running, a clip being fetched), while
 * a visit is open, with the camera's battery under 30 %, or ("kun når alle er hjemme") while not everyone is known home.
 * A skipped round counts as the round: the next try is one interval later.
 *
 * Kept in DATA_DIR/patrol.json: {v: 1, on, start, end, every, all_home, cams: {sn: {on, mode, positions}}, rounds: {sn: ms},
 * last: {...}, log: [...], told: {key: until}, quiet: [{sn, kind, pos, box, space, until}], found: [{id, sn, findings}]}.
 */
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { iou } = require("./tracks");
const { samePlace, HOME_DAYS } = require("./spots");

const MIN_EVERY = 15, MAX_EVERY = 240;
const LOW_BATTERY = 30;
const SETTLE_MS = 7000;          // after a turn: the camera stands still, the picture is sharp again
const FIRST_MS = 4000;           // after the stream began: its first clear picture
const PERSON_QUIET_DAYS = 30, CAR_QUIET_DAYS = 14;
const DAY = 24 * 3600e3;
const MAX_LOG = 20, MAX_FOUND = 20;
// positions: Eufy's presets (p1-p3 are the Eufy app's 2-4; p0 is the home position) or steps from home (l1-l3, r1-r3)
const PRESETS = ["p1", "p2", "p3"];
const STEPS = ["l3", "l2", "l1", "r1", "r2", "r3"];
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

const DEFAULTS = { on: false, start: "23:00", end: "06:00", every: 30, all_home: false, cams: {} };

const fail = (msg, code) => Object.assign(new Error(msg), { code });
const mins = (hhmm) => { const m = TIME.exec(hhmm); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

/** The minute of the day (0-1439) of a moment in the home's zone. */
function minuteOf(ms, zone = null) {
  try {
    const p = new Intl.DateTimeFormat("en-GB", { timeZone: zone || undefined, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
    const h = Number(p.find((x) => x.type === "hour").value) % 24, m = Number(p.find((x) => x.type === "minute").value);
    return h * 60 + m;
  } catch (_e) { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); }
}

/** Is the minute of the day in the window start-end (across midnight when start > end; the same = the whole day). */
function inWindow(minute, start, end) {
  const a = mins(start), b = mins(end);
  if (a === null || b === null) return false;
  if (a === b) return true;
  return a < b ? minute >= a && minute < b : minute >= a || minute < b;
}

/** When the window the moment is in began (ms) - null outside it. */
function windowStart(ms, start, end, zone = null) {
  const m = minuteOf(ms, zone);
  if (!inWindow(m, start, end)) return null;
  const a = mins(start);
  const back = (m - a + 1440) % 1440;  // minutes since the window opened
  return ms - back * 60e3 - (ms % 60e3);
}

/**
 * Is a round due for this camera now: inside the window, and the last round (or skip) at least `every` minutes ago - or
 * before this night's window began (the first round comes at its start).
 */
function due(now, last, { start, end, every }, zone = null) {
  const ws = windowStart(now, start, end, zone);
  if (ws === null) return false;
  if (!last || last < ws) return true;
  return now - last >= Math.max(MIN_EVERY, every) * 60e3 - 20e3;  // (the minute's tick: a little early is on time)
}

/** The settings as given, checked - {on, start, end, every, all_home, cams}. Throws "invalid" with the bad keys. */
function clean(incoming, was = DEFAULTS) {
  const out = { ...DEFAULTS, ...was, cams: { ...(was.cams || {}) } }, bad = [];
  const x = incoming || {};
  if (x.on !== undefined) { if (typeof x.on === "boolean") out.on = x.on; else bad.push("on"); }
  if (x.all_home !== undefined) { if (typeof x.all_home === "boolean") out.all_home = x.all_home; else bad.push("all_home"); }
  for (const k of ["start", "end"]) if (x[k] !== undefined) { if (typeof x[k] === "string" && TIME.test(x[k])) out[k] = x[k]; else bad.push(k); }
  if (x.every !== undefined) {
    const n = Number(x.every);
    if (Number.isInteger(n) && n >= MIN_EVERY && n <= MAX_EVERY) out.every = n; else bad.push("every");
  }
  if (x.cams !== undefined) {
    if (!x.cams || typeof x.cams !== "object" || Array.isArray(x.cams)) bad.push("cams");
    else for (const [sn, c] of Object.entries(x.cams)) {
      if (!/^[A-Za-z0-9]{6,32}$/.test(sn) || !c || typeof c !== "object") { bad.push("cams"); continue; }
      const had = out.cams[sn] || { on: true, mode: "presets", positions: [] };
      const mode = c.mode === undefined ? had.mode : c.mode;
      if (!["presets", "steps"].includes(mode)) { bad.push("cams"); continue; }
      const allowed = mode === "presets" ? PRESETS : STEPS;
      let positions = c.positions === undefined ? (mode === had.mode ? had.positions : []) : c.positions;
      if (!Array.isArray(positions) || positions.length > 3 || !positions.every((p) => allowed.includes(p))) { bad.push("cams"); continue; }
      positions = [...new Set(positions)];
      if (mode === "steps") positions.sort((a, b) => stepOf(a) - stepOf(b));  // (left to right: the fewest turns)
      else positions.sort();
      out.cams[sn] = { on: c.on === undefined ? had.on !== false : !!c.on, mode, positions };
    }
  }
  if (bad.length) throw Object.assign(fail(`invalid: ${[...new Set(bad)].join(", ")}`, "invalid"), { keys: [...new Set(bad)] });
  return out;
}

/** A step position as a signed number of steps from home (left negative): "l2" -> -2, "r1" -> 1. */
function stepOf(p) { return p[0] === "l" ? -Number(p.slice(1)) : Number(p.slice(1)); }

/** The spaces a car's box compares with on the home position's picture (as pipeline._spacesOf for a still picture). */
function spacesOf(space) { return space === "line" || space === "raw0" ? ["line", "raw0"] : [space, "line"]; }

/**
 * The home spots missing their car: every spot seen parked on HOME_DAYS+ days (not quieted; one the car drove off before
 * `since` doesn't count) that no car of either home look stands on. Both looks must have been read. -> [spot]
 */
function missingCars(spots, looks, { since = 0, quiet = [] } = {}) {
  if (!looks.length || looks.some((l) => !l || !l.ok)) return [];
  const home = (spots || []).filter((s) => Array.isArray(s.box) && (s.days || []).length >= HOME_DAYS && !(s.gone && s.gone < since));
  const out = [];
  for (const s of home) {
    if (quiet.some((q) => q.kind === "car" && q.space === s.space && samePlace(q.box, s.box, !!s.cut))) continue;
    const standing = (look) => (look.cars || []).some((c) => {
      const box = c.place || c.box, space = c.space || "raw0";
      return spacesOf(space).includes(s.space) && samePlace(s.box, box, !!(c.cut || s.cut));
    });
    if (!looks.some(standing)) out.push(s);
  }
  return out;
}

/** The persons of a look who aren't the household's: no sure name, or a name that isn't one of theirs. */
function strangers(look, household = [], quiet = []) {
  if (!look || !look.ok) return [];
  const known = new Set(household);
  return (look.persons || []).filter((p) => !(p.name && !p.maybe && known.has(p.name)))
    .filter((p) => !quiet.some((q) => q.kind === "person" && q.pos === look.pos && iou(q.box, p.box) > 0.4));
}

class Patrol extends EventEmitter {
  /**
   * @param {object} o
   *   file        patrol.json (null: memory only)
   *   cams()      [{sn, name, ptz: {pan, presets}, battery, power}] - the cameras that turn
   *   busy(sn)    why the camera can't now ("live" | "recording" | "visit") or null
   *   home()      true / false / null (not known): everyone who lives here is home
   *   household() the names of the household (residents and guests)
   *   move        {preset(sn, n), pan(sn, dir)} - the bridge's turns
   *   eyes        {open(sn) -> {snap() -> file, close()}} - pictures from the camera's stream
   *   look(sn, file, {pos, id, i}) -> {ok, persons: [{box, name, maybe}], cars: [{box, place, space, cut}]}
   *   spots(sn)   the camera's parking spots (spots.js list)
   *   keep(file, id) the look's picture kept for the notification -> its id, or null
   */
  constructor({ file = null, now = Date.now, zone = () => null, sleep = null, log = console.log, cams = () => [], busy = () => null,
                home = () => null, household = () => [], move, eyes, look, spots = () => [], keep = () => null,
                setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    super();
    Object.assign(this, { file, now, zone, log, cams, busy, home, household, move, eyes, look, spots, keep, setTimer, clearTimer });
    this.sleep = sleep || ((ms) => new Promise((ok) => { const t = setTimeout(ok, ms); if (t.unref) t.unref(); }));
    this.running = null;
    this._t = null;
    this.d = { v: 1, ...DEFAULTS, rounds: {}, last: null, log: [], told: {}, quiet: [], found: [] };
    if (file) {
      try {
        const raw = JSON.parse(fs.readFileSync(file, "utf8"));
        if (raw && raw.v === 1) this.d = { ...this.d, ...raw, ...clean(raw, DEFAULTS) };
      } catch (_e) { /* none yet */ }
    }
  }

  /** The settings the page shows. */
  settings() { const { on, start, end, every, all_home, cams } = this.d; return { on, start, end, every, all_home, cams: structuredClone(cams) }; }

  /** Changed from the page: checked and kept. -> the settings */
  set(changes) {
    const next = clean(changes, this.settings());
    Object.assign(this.d, next);
    this._save();
    return this.settings();
  }

  /** The page's section: the settings, each turning camera, the last round and the last few. */
  summary() {
    return { ...this.settings(), min_every: MIN_EVERY, low_battery: LOW_BATTERY, running: this.running,
             cameras: this.cams().map((c) => ({ sn: c.sn, name: c.name, pan: !!(c.ptz && c.ptz.pan), presets: !!(c.ptz && c.ptz.presets),
                                                battery: c.battery ?? null, power: c.power || null })),
             last: this.d.last, log: this.d.log.slice(-5).reverse() };
  }

  /** The cameras a round is for: on, turning, at least one position. */
  _targets() {
    const S = this.d;
    return this.cams().filter((c) => c.ptz && (c.ptz.pan || c.ptz.presets)).filter((c) => {
      const cc = S.cams[c.sn];
      return cc && cc.on !== false && (cc.positions || []).length && (cc.mode !== "presets" || c.ptz.presets) && (cc.mode !== "steps" || c.ptz.pan);
    });
  }

  /** Why a round can't run now (battery, busy, not everyone home) - null: it can. */
  skipWhy(c) {
    if (c.power !== "mains" && Number.isFinite(c.battery) && c.battery < LOW_BATTERY) return { why: "battery", battery: c.battery };
    const busy = this.busy(c.sn);
    if (busy) return { why: busy };
    if (this.d.all_home) {
      const h = this.home();
      if (h !== true) return { why: h === false ? "not_home" : "home_unknown" };
    }
    return null;
  }

  start(everyMs = 60e3) {
    if (this._t) return;
    const tick = () => { this.tick().catch((e) => this.log(`night patrol: ${e.message}`)); };
    this._t = setInterval(tick, everyMs);
    if (this._t.unref) this._t.unref();
  }

  stop() { if (this._t) { clearInterval(this._t); this._t = null; } }

  /** Each minute: the cameras whose round is due, one after the other. -> the rounds run (or skipped) */
  async tick() {
    if (!this.d.on || this.running) return [];
    const out = [];
    for (const c of this._targets()) {
      if (!due(this.now(), this.d.rounds[c.sn] || 0, this.d, this.zone())) continue;
      out.push(await this.round(c.sn));
    }
    return out;
  }

  /**
   * One round on one camera (`force`: "Prøv nu" on the page - outside the window too, still never when it shouldn't).
   * -> {id, sn, at, result: "ok"|"alert"|"skipped"|"error", why?, looks, findings}
   */
  async round(sn, { force = false } = {}) {
    const c = this._targets().find((x) => x.sn === sn);
    if (!c) throw fail("this camera has no patrol positions", "no_positions");
    if (this.running) throw fail("a round is running", "running");
    const at = this.now(), id = `patrol-${at.toString(36)}`, cfg = this.d.cams[sn];
    this.d.rounds[sn] = at;
    const skip = this.skipWhy(c);
    if (skip) return this._done({ id, sn, name: c.name, at, result: "skipped", ...skip, looks: 0, findings: [], force });
    this.running = sn;
    const looks = [];
    let sess = null, offset = 0, away = false, error = null, homeErr = null, stopped = null;
    const toHome = async () => {
      if (cfg.mode === "presets") await this.move.preset(sn, 0);
      else for (let n = Math.abs(offset); n > 0; n--) { await this.move.pan(sn, offset > 0 ? "left" : "right"); offset += offset > 0 ? -1 : 1; }
      away = false;
    };
    const lookAt = async (pos, i) => {
      const file = await sess.snap();
      const r = (await this.look(sn, file, { pos, id, i })) || {};
      looks.push({ pos, file, ok: !!r.ok && !r.skipped, persons: r.persons || [], cars: r.cars || [] });
    };
    try {
      sess = await this.eyes.open(sn);
      await this.sleep(FIRST_MS);
      await lookAt("home", 0);
      for (const pos of cfg.positions) {
        const b = this.busy(sn, { patrol: true });
        if (b) { stopped = b; break; }  // (a visit began: no more turning - home at once)
        away = true;
        if (cfg.mode === "presets") await this.move.preset(sn, Number(pos.slice(1)));
        else {
          const want = stepOf(pos);
          while (offset !== want) { await this.move.pan(sn, want > offset ? "right" : "left"); offset += want > offset ? 1 : -1; }
        }
        await this.sleep(SETTLE_MS);
        await lookAt(pos, looks.length);
      }
      if (away) {
        await toHome();
        await this.sleep(SETTLE_MS);
        await lookAt("home", looks.length);
      }
    } catch (e) {
      error = e;
    } finally {
      // home again - whatever happened on the way (tried twice; a camera left turned away is told in the log)
      for (let tries = 0; away && tries < 2; tries++) {
        try { await toHome(); homeErr = null; } catch (e) { homeErr = e; }
      }
      try { if (sess) sess.close(); } catch (_e) { /* gone */ }
      this.running = null;
    }
    const findings = error ? [] : this._findings(c, id, at, looks);
    const result = error ? "error" : findings.length ? "alert" : "ok";
    const r = this._done({ id, sn, name: c.name, at, result, looks: looks.length, findings, force,
                           ...(error ? { why: "error", error: String(error.message || error).slice(0, 120) } : {}),
                           ...(stopped ? { stopped } : {}), ...(homeErr ? { home_failed: true } : {}) });
    // (the looks' pictures go: a finding's was copied for its notification by keep())
    for (const l of looks) if (l.file) { try { fs.unlinkSync(l.file); } catch (_e) { /* not a file */ } }
    return r;
  }

  /** What to tell from a round's looks: strangers at each position, cars missing from home spots - each once a night. */
  _findings(c, id, at, looks) {
    const now = this.now(), night = windowStart(at, this.d.start, this.d.end, this.zone()) || (at - 12 * 3600e3);
    this.d.quiet = this.d.quiet.filter((q) => q.until > now);
    for (const [k, until] of Object.entries(this.d.told)) if (until <= now) delete this.d.told[k];
    const quiet = this.d.quiet.filter((q) => q.sn === c.sn), out = [];
    const tell = (key) => { if (this.d.told[key]) return false; this.d.told[key] = now + 18 * 3600e3; return true; };
    const hh = this.household();
    for (const l of looks) {
      for (const p of strangers(l, hh, quiet)) {
        // (the same place at the same position told once a night - a person standing still, or a coat on a hook)
        const key = `${c.sn}|person|${l.pos}|${p.box.map((n) => Math.round(n * 5)).join(",")}|${night}`;
        if (!tell(key)) continue;
        out.push({ kind: "person", pos: l.pos, box: p.box, file: l.file });
      }
    }
    const homeLooks = looks.filter((l) => l.pos === "home");
    if (homeLooks.length >= 2) {
      for (const s of missingCars(this.spots(c.sn), homeLooks, { since: night, quiet })) {
        if (!tell(`${c.sn}|car|${s.space}|${s.box.join(",")}|${night}`)) continue;
        out.push({ kind: "car", pos: "home", box: s.box, space: s.space, cut: !!s.cut, file: homeLooks[homeLooks.length - 1].file });
      }
    }
    return out.map((f, i) => ({ ...f, i, picture: f.file ? this.keep(f.file, `${id}-${i}`) : null }));
  }

  _done(r) {
    const line = r.result === "skipped" ? `skipped (${r.why}${r.battery != null ? ` ${r.battery} %` : ""})`
      : r.result === "error" ? `failed (${r.error})` : r.findings.length ? `${r.findings.length} unusual: ${r.findings.map((f) => f.kind).join(", ")}` : "all as usual";
    this.log(`night patrol on a camera ending ${String(r.sn).slice(-4)}: ${line}, ${r.looks} look${r.looks === 1 ? "" : "s"}${r.home_failed ? " - it couldn't be turned home, see the Eufy app" : ""}`);
    const brief = { id: r.id, sn: r.sn, name: r.name || null, at: r.at, result: r.result, looks: r.looks, ...(r.why ? { why: r.why } : {}),
                    ...(r.battery != null ? { battery: r.battery } : {}), ...(r.stopped ? { stopped: r.stopped } : {}),
                    ...(r.home_failed ? { home_failed: true } : {}), findings: r.findings.map((f) => ({ kind: f.kind, pos: f.pos })) };
    this.d.last = brief;
    this.d.log = [...this.d.log, brief].slice(-MAX_LOG);
    if (r.findings.length) {
      this.d.found = [...this.d.found, { id: r.id, sn: r.sn, at: r.at, findings: r.findings.map(({ file: _f, ...f }) => f) }].slice(-MAX_FOUND);
      this.emit("alert", { id: r.id, sn: r.sn, name: r.name || null, at: r.at,
                           findings: r.findings.map((f) => ({ i: f.i, kind: f.kind, pos: f.pos, picture: f.picture || null })) });
    }
    this._save();
    return { ...brief, findings: r.findings.map(({ file: _f, ...f }) => f) };
  }

  /**
   * "Forkert" on a patrol notification: that person's place at that position (30 days) or that car spot (14 days) isn't
   * told again. -> {quiet: "person"|"car"}
   */
  wrong(id, i = 0) {
    const round = this.d.found.find((x) => x.id === id);
    const f = round && round.findings.find((x) => x.i === Number(i));
    if (!f) throw fail("no such patrol finding", "no_visit");
    if (f.wrong) return { quiet: f.kind };
    const days = f.kind === "car" ? CAR_QUIET_DAYS : PERSON_QUIET_DAYS;
    this.d.quiet = [...this.d.quiet, { sn: round.sn, kind: f.kind, pos: f.pos, box: f.box, ...(f.space ? { space: f.space } : {}),
                                       at: this.now(), until: this.now() + days * DAY }].slice(-100);
    f.wrong = this.now();
    this.log(`night patrol: "Forkert" on a ${f.kind === "car" ? "missing car" : "person"} - that place is quiet for ${days} days`);
    this._save();
    return { quiet: f.kind };
  }

  _save() {
    if (!this.file) return;
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.d), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (e) { this.log(`night patrol: couldn't keep its settings (${e.message})`); }
  }
}

/**
 * Pictures from a camera's stream for a round: the stream opened once (Live, as the card's "Live" - it stops after the
 * add-on's limit whatever happens), ffmpeg writes its newest picture once a second; snap() waits for one newer than the ask.
 */
class StreamEyes {
  constructor({ live, dir, spawnFn = require("node:child_process").spawn, ffmpeg = "ffmpeg", waitMs = 10e3, now = Date.now } = {}) {
    Object.assign(this, { live, dir, spawn: spawnFn, ffmpeg, waitMs, now });
  }

  async open(sn) {
    const out = path.join(this.dir, `patrol-${sn}.jpg`);
    try { fs.unlinkSync(out); } catch (_e) { /* none */ }
    const proc = this.spawn(this.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "mpegts", "-i", "pipe:0", "-vf", "fps=1",
      "-q:v", "3", "-update", "1", "-y", out], { stdio: ["pipe", "ignore", "ignore"] });
    proc.on("error", () => {});
    if (proc.stdin) proc.stdin.on("error", () => {});
    const closers = [];
    const sink = { write: (b) => { try { proc.stdin.write(b); } catch (_e) { /* ended */ } }, end: () => { try { proc.stdin.end(); } catch (_e) { /* ended */ } },
                   on: (ev, fn) => { if (ev === "close") closers.push(fn); } };
    const stop = () => { try { proc.kill("SIGTERM"); } catch (_e) { /* gone */ } };
    if (this.live.allow) this.live.allow(sn);  // (asked for on purpose: the pause after an earlier stop doesn't hold it)
    try { await this.live.open(sn, sink); } catch (e) { stop(); throw e; }
    let n = 0;
    return {
      snap: async () => {
        const asked = this.now();
        for (let waited = 0; waited < this.waitMs; waited += 250) {
          let st = null;
          try { st = fs.statSync(out); } catch (_e) { st = null; }
          if (st && st.mtimeMs >= asked - 200 && st.size > 0) {
            const copy = path.join(this.dir, `patrol-${sn}-${n++}.jpg`);
            fs.copyFileSync(out, copy);
            return copy;
          }
          await new Promise((ok) => setTimeout(ok, 250));
        }
        throw fail("no picture from the camera's stream", "no_picture");
      },
      close: () => {
        for (const fn of closers) { try { fn(); } catch (_e) { /* gone */ } }  // (the stream stops once nobody reads)
        sink.end();
        stop();
        try { fs.unlinkSync(out); } catch (_e) { /* gone */ }
      },
    };
  }
}

module.exports = { Patrol, StreamEyes, clean, due, inWindow, windowStart, minuteOf, missingCars, strangers, stepOf,
                   MIN_EVERY, MAX_EVERY, LOW_BATTERY, PRESETS, STEPS, DEFAULTS };
