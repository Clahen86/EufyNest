"use strict";
const { debug } = require("./log");
/**
 * From events to visits and clips: each camera's event starts or extends a visit; once the event has ended its clip is
 * queued (only with clips turned on); the visit keeps a copy of its best picture, so a notification shows the picture of
 * the visit, not whatever the camera saw later.
 */
const fs = require("node:fs");
const { aggregate, snapToSaved } = require("./plates");

const MAX_EVENT_MS = 60e3;
const FRESH_SLACK_MS = 2e3;  // a snapshot this much before the visit's start still counts as its own (clocks, Eufy's timing)  // an event whose end Eufy never tells is taken as ended after this

class Pipeline {
  constructor({ bridge, visits, queue = null, store = null, detector = null, faces = null, setTimer = setTimeout, clearTimer = clearTimeout,
                now = Date.now }) {
    this.bridge = bridge;
    this.visits = visits;
    this.queue = queue;  // null: clips off (basic mode)
    this.store = store;
    this.detector = detector;  // null: no detection (off by default)
    this.faces = faces;        // null or off: no faces (off by default)
    this.plates = false;       // number plates: on only from Home Assistant (set_plates)
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.now = now;
    this.active = new Map();  // sn -> {start, visit, timer}
    bridge.on("event", (e) => this._event(e));
    bridge.on("person_name", (e) => this._personName(e));
    bridge.on("person_picture", (e) => { this._eufyPicture(e).catch(() => {}); });
    this._picFace = new Set();  // visits whose own picture was searched for a face
    this._picDetect = new Set();  // visits whose own picture went through the detection (cars, plates)
    this.hints = null;            // Hints: "Sandsynligvis <navn>" when the face can't be used (the runtime sets it)
    this._clue = new Map();       // visit -> {sn, box, hist}: the person's clues on this visit (memory only)
    this._persons = new Map();    // visit -> the most persons seen at once on any of its clips
    this._placed = new Map();     // visit -> how Eufy's name was placed (logged once per change)
    this._tracks = new Map();     // visit -> [{sn, at, print, box, hist, name}]: its persons' gait tracks (memory only)
    this.gaitOn = null;           // () -> gait and body on (recognition level, recognition.js)
    this.reidOn = null;           // () -> body and clothes (re-ID) on (recognition level)
    this.detectOn = () => !!this.detector;  // (the runtime says when detection is on)
    bridge.on("snapshot", (sn) => { this.visits.picture(sn); this._keepPicture(); });
    visits.on("visit", (v) => { if (v.open) this._keepPicture(v); });
    if (queue) queue.on("clip", (c) => { if (c.visit) visits.clip(c.visit, { id: c.id, sn: c.sn, seconds: c.seconds, bytes: c.bytes, start: c.start }); });
    if (queue && detector) queue.afterSave = (clip, file) => this._detect(clip, file);
  }

  /** The person's clues on this visit (height, clothes); a sure name teaches them, no usable face asks them. */
  async _clues(v, sn, person) {
    if (!this.hints) return;
    let hist = null;
    const file = person.file && this.store ? this.store.file(person.file, "jpg") : null;
    if (file && this.detector.personHist) hist = await this.detector.personHist(file, person.box).catch(() => null);
    const was = this._clue.get(v.id);
    let look = null;
    if (file && this.reidOn && this.reidOn() && this.detector.reidPrints && (!was || (person.area || 0) >= (was.area || 0))) {
      look = ((await this.detector.reidPrints(file, [person.box]).catch(() => null)) || [])[0] || null;
    }
    if (!was || (person.area || 0) >= (was.area || 0)) this._clue.set(v.id, { sn, box: person.box, hist: hist || (was && was.hist), look: look || (was && was.look), area: person.area || 0 });
    if (this._clue.size > 100) this._clue.delete(this._clue.keys().next().value);
    const sure = (v.people || []).filter((p) => p.name && !p.maybe && p.source !== "hints");
    if (sure.length === 1) { this.learnHints(v.id, sure[0].name); return; }
    if (sure.length || (this.faces && this.faces.teachable(v.id))) return;  // (the face decides)
    const ctx = this.context ? this.context() : {};
    const names = ctx.household || [];
    if (!names.length) return;
    const c = this._clue.get(v.id);
    const s = this.hints.suggest(names, { sn: c.sn, at: v.start, box: c.box, hist: c.hist, look: c.look, plates: this._plates(v, ctx), home: ctx.home || [] });
    debug(`clues on visit ${v.id}: ${s ? `${s.name} (${s.why.join(", ") || "habit"}, ${s.score})` : "not clear enough"}`);
    if (s) this.visits.people(v.id, [{ name: s.name, maybe: true, source: "hints", confidence: 0, why: s.why }]);
  }

  /**
   * Gait and body on one fetched clip: every person tracked, ~20 poses each, a gait print per track. Learnt under a sure
   * name only (one person and one sure name on the visit). Persons without a sure name: one assignment over all the clues
   * ("sandsynligvis", with why) - never a name twice, never a sure name. A person matching (clothes, gait) someone named on
   * another camera of the visit within 30 s is that person - no second guess. Busy or slow: skipped and said in the log.
   */
  async _gait(v, clip, file, res) {
    const g = require("./gait");
    const t0 = Date.now();
    if (this.queue && this.queue.jobs && this.queue.jobs.length > 2) { console.log(`gait skipped on clip of visit ${v.id}: queue busy`); return; }
    const tracks = g.trackPersons(res.personFrames).sort((a, b) => b.boxes.length - a.boxes.length).slice(0, 4);
    const r = await this.detector.poses(file, tracks);
    if (r.skipped) {
      console.log(`gait skipped on clip of visit ${v.id}: ${r.skipped}${r.perFrame ? ` (${r.perFrame} ms a frame)` : ""}`);
      if (!r.tracks || !r.tracks.length || r.skipped !== "slow") return;
    }
    const clue = this._clue.get(v.id) || {};
    const found = (r.tracks || []).map((x, k) => {
      const big = tracks[k].boxes.reduce((a, b) => ((b.box[2] - b.box[0]) * (b.box[3] - b.box[1]) > (a.box[2] - a.box[0]) * (a.box[3] - a.box[1]) ? b : a));
      // the best person's clothes belong to the track it is in
      const hist = clue.box && tracks[k].boxes.some((b) => g.iou(b.box, clue.box) > 0.5) ? clue.hist : null;
      return { sn: clip.sn, at: (clip.start || v.start) + tracks[k].boxes[0].frame * 1000, print: g.gaitPrint(x.poses), box: big.box, hist, name: null };
    });
    const ms = Date.now() - t0;
    const poses = (r.tracks || []).reduce((a, x) => a + x.poses.length, 0);
    console.log(`gait on clip of visit ${v.id}: ${found.length} track${found.length === 1 ? "" : "s"}, ${poses} poses, +${ms} ms`);
    this.gaitStats = { last_ms: ms, avg_ms: Math.round(this.gaitStats && this.gaitStats.avg_ms ? this.gaitStats.avg_ms * 0.8 + ms * 0.2 : ms), clips: ((this.gaitStats || {}).clips || 0) + 1 };
    const seen = (this._tracks.get(v.id) || []);
    const sure = [...new Set((v.people || []).filter((p) => p.name && !p.maybe && p.source !== "hints").map((p) => p.name))];
    if (found.length === 1 && sure.length === 1 && found[0].print) {
      found[0].name = sure[0];
      this.hints.learn(sure[0], { gait: found[0].print, visit: v.id });
    }
    // the same person on another camera within 30 s (clothes or gait alike): that person - no second guess
    const { overlap } = require("./hints");
    for (const f of found) {
      if (f.name) continue;
      const same = seen.find((o) => o.name && o.sn !== f.sn && Math.abs(o.at - f.at) < 30e3
        && ((o.hist && f.hist && overlap(o.hist, f.hist) > 0.7) || ((g.similarity(o.print, f.print) || 0) > 0.75)));
      if (same) f.name = same.name;
    }
    this._tracks.set(v.id, [...seen, ...found].slice(-12));
    if (this._tracks.size > 50) this._tracks.delete(this._tracks.keys().next().value);
    // the persons nobody has named: one vote over all clues, one assignment over all of them
    const named = new Set([...sure, ...found.filter((f) => f.name).map((f) => f.name)]);
    const open = found.filter((f) => !f.name);
    const unnamedCount = Math.max(0, found.length - sure.length);
    if (!open.length || !unnamedCount) return;
    const ctx = this.context ? this.context() : {};
    const names = (ctx.household || []).filter((n) => !named.has(n));
    if (!names.length) return;
    const scores = open.slice(0, unnamedCount).map((f) => this.hints.scores(names, { sn: f.sn, at: f.at, box: f.box, hist: f.hist, plates: this._plates(v, ctx), gait: f.print, home: ctx.home || [] }));
    const picks = g.assign(scores);
    const guesses = picks.filter(Boolean).map((p) => ({ name: p.name, maybe: true, source: "hints", confidence: 0, why: p.why }));
    if (!guesses.length) return;
    // an unknown person (a face nobody knows, or no face) becomes the guess for them; the rest are added
    const left = [...guesses];
    const out = (v.people || []).filter((p) => !(p.source === "hints" && p.maybe)).map((p) => (!p.name && left.length ? left.shift() : p));
    this.visits.people(v.id, [...out, ...left]);
  }

  /**
   * Who drove the car: a saved car that leaves during the clip (seen, then gone - or shrinking away) gets the person seen
   * in the same visit (a sure name; else the "sandsynligvis" one), or on the same camera just before (10 minutes).
   * -> the visit's `drove` {plate, names, maybe, at} ("Bo kørte Familiebilen 08.12").
   */
  _drove(v, clip, res) {
    const { carMotion } = require("./gait");
    if (carMotion(res.carFrames) !== "left") return;
    const ctx = this.context ? this.context() : {};
    const plate = (v.cars || []).map((c) => c.plate).find((p) => p && (ctx.saved || []).includes(p));
    if (!plate) return;
    const at = (clip.start || v.start) + Math.max(0, res.carFrames.findIndex((b, i) => b && !res.carFrames.slice(i + 1).some(Boolean))) * 1000;
    const pick = (people) => {
      const sure = [...new Set((people || []).filter((p) => p.name && !p.maybe).map((p) => p.name))];
      if (sure.length) return { names: sure, maybe: false };
      const guess = [...new Set((people || []).filter((p) => p.name && p.maybe).map((p) => p.name))];
      return guess.length ? { names: guess, maybe: true } : null;
    };
    let who = pick(v.people);
    if (!who && this.visits.recent) {
      const before = this.visits.recent.find((x) => x.id !== v.id && (x.cameras || []).includes(clip.sn) && v.start - (x.end || x.start || 0) < 600e3 && v.start >= (x.start || 0));
      who = before ? pick(before.people) : null;
    }
    if (!who) return;
    if (this.visits.drove) this.visits.drove(v.id, { plate, names: who.names, maybe: who.maybe, at });
    console.log(`clip of visit ${v.id}: a saved car left (${who.maybe ? "probably " : ""}${who.names.length} driver${who.names.length === 1 ? "" : "s"})`);
  }

  /** "Ikke Bo?": every clue (height, clothes, habit, car, gait) that visit taught Bo is taken back. */
  unlearnHints(visitId, name) {
    if (this.hints && name) this.hints.unlearn(visitId, name);
    for (const f of this._tracks.get(visitId) || []) if (f.name === name) f.name = null;
  }

  _plates(v, ctx) { return (v.cars || []).map((c) => c.plate).filter((p) => p && (ctx.saved || []).includes(p)); }

  /**
   * Several persons in one frame: a copy with a coloured frame round each, and each one's clothes - so the owner can say
   * who is who ("Hvem er i den røde ramme?") and each name learns its own person's height and clothes.
   */
  async _group(v, sn, crowdFile, crowd) {
    if (!this.detector.markFrame || !this.visits.group) return;
    const raw = this.visits.raw ? this.visits.raw(v.id) : null;
    if (raw && raw.group && raw.group.boxes.length >= crowd.length) return;
    const src = this.store.file(crowdFile, "jpg");
    const marked = `${crowdFile}-marked`;
    const out = this.store.file(marked, "jpg");
    const boxes = crowd.slice(0, 4).map((p) => p.box);
    if (!out || !await this.detector.markFrame(src, boxes, out)) return;
    const hists = [];
    for (const b of boxes) hists.push(this.detector.personHist ? await this.detector.personHist(src, b).catch(() => null) : null);
    const looks = this.reidOn && this.reidOn() && this.detector.reidPrints ? await this.detector.reidPrints(src, boxes).catch(() => null) : null;
    this.visits.group(v.id, { file: crowdFile, marked, sn, boxes, hists, looks });
  }

  /** A sure name for a visit (a face, a person's answer): its clues learnt under that name. */
  learnHints(visitId, name) {
    if (!this.hints || !name) return;
    const v = this.visits.raw ? this.visits.raw(visitId) : null;
    if (!v) return;
    const c = this._clue.get(visitId) || {};
    const ctx = this.context ? this.context() : {};
    const tr = (this._tracks.get(visitId) || []).filter((f) => f.print);
    // several persons and no telling which one is this name: only when and where (the biggest one's height and clothes
    // could be another's - Silas named on a visit with his two sisters). Said per person: learnPerson.
    const many = (v.crowd || 0) > 1;
    this.hints.learn(name, { sn: c.sn || (v.cameras || [])[0], at: v.start, box: many ? null : c.box || null, hist: many ? null : c.hist || null,
                             look: many ? null : c.look || null,
                             plates: this._plates(v, ctx), gait: !many && tr.length === 1 ? tr[0].print : null, visit: visitId });
  }

  /** One person of a group named (the red one …): what that visit taught the name is taken back, then its own person's. */
  learnPerson(visitId, index, name) {
    if (!this.hints || !name) return;
    const v = this.visits.raw ? this.visits.raw(visitId) : null;
    const g = v && v.group;
    if (!g || !g.boxes[index]) return;
    const ctx = this.context ? this.context() : {};
    this.hints.unlearn(visitId, name);
    this.hints.learn(name, { sn: g.sn, at: v.start, box: g.boxes[index], hist: g.hists[index] || null, look: (g.looks || [])[index] || null,
                             plates: this._plates(v, ctx), visit: visitId });
  }

  /**
   * A car's plate: read on several frames at full size, voted letter by letter, fitted to the country's format and snapped
   * to a saved plate one character away. Unreadable: "a car, plate unknown" with its colour (so a saved car of that colour
   * can be suggested). The plate's text stays in memory.
   */
  async _plate(v, sn, file, car, still) {
    const ctx = this.context ? this.context() : {};
    let read = aggregate(await this.detector.readPlates(file, still ? 0 : car.frame, car.box), 4, 10, ctx.country);
    if (read) read = { ...read, plate: snapToSaved(read.plate, ctx.saved || [], ctx.aliases || {}) };
    const colour = this.detector.colourOf ? await this.detector.colourOf(file, still ? 0 : car.frame, car.box).catch(() => null) : null;
    debug(`${still ? "picture" : "clip"} of visit ${v.id}: plate ${read ? `read (${read.count}/${read.of} frames agree)` : "not readable"}${colour ? `, colour ${colour}` : ""}`);
    this.visits.plate(v.id, sn, read ? { ...read, colour } : { plate: null, conf: 0, colour });
  }

  /**
   * Eufy's name came after the person event (HomeBase 3 often sends it a moment later): the camera's latest visit (if it
   * is recent) learns it too - the faces combine it with the built-in engine's answer.
   */
  _personName(e) {
    if (!e || !e.sn || !this.faces || !this.visits.recent) return;
    const v = this.visits.recent.find((x) => (x.cameras || []).includes(e.sn) && (e.at || this.now()) - (x.end || x.start || 0) < 180e3);
    if (!v) return;
    const people = this.faces.eufy(v.id, e.sn, e.person);
    if (people) { this.visits.people(v.id, people); this._place(v.id); }
  }

  /**
   * Eufy's own picture of the person it named: its faces printed (YuNet + SFace) from a temporary file that is deleted at
   * once - Eufy's picture is never kept. One face in it: that print says which of the visit's faces Eufy meant.
   */
  async _eufyPicture(e) {
    if (!e || !e.sn || !e.data || !this.faces || !this.faces.eufyPicture || !this.detector || !this.detector.facesInImage || !this.detectOn()) return;
    const v = (this.visits.recent || []).find((x) => (x.cameras || []).includes(e.sn) && (e.at || this.now()) - (x.end || x.start || 0) < 180e3);
    if (!v) return;
    const os = require("node:os"), path = require("node:path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-eufypic-"));
    let faces = null;
    try {
      const pic = path.join(dir, "p.jpg");
      fs.writeFileSync(pic, e.data);
      faces = await this.detector.facesInImage(pic, (i) => path.join(dir, `f${i}.jpg`));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });  // (Eufy's picture and its face crops: gone - memory only)
    }
    if (this.faces.eufyPicture(v.id, e.person, (faces || []).map((f) => ({ print: f.print, size: f.size })))) this._place(v.id);
  }

  /**
   * Eufy's names onto the right faces (faces.place): a picture match, elimination, a single person - or left open. Safe ones
   * teach the built-in engine and the clues (capped). One log line per visit each time the outcome changes, no names.
   */
  _place(visitId) {
    if (!this.faces || !this.faces.place) return null;
    const r = this.faces.place(visitId, { persons: this._persons.has(visitId) ? this._persons.get(visitId) : null });
    if (r.how === "none") return r;
    // ("agrees": the faces already carry Eufy's names - placed before, or the built-in engine knew them: nothing to say)
    const taught = this.faces.autoTeach ? this.faces.autoTeach(visitId, r.teach) : [];
    for (const n of taught) { this.learnHints(visitId, n); if (this.onAutoTeach) this.onAutoTeach(n); }
    const people = this.faces.people(visitId);
    if (people && people.length) this.visits.people(visitId, people);
    if (this.visits.teachable && this.faces.teachable) this.visits.teachable(visitId, this.faces.teachable(visitId));
    const line = `${r.how}${taught.length ? `, ${taught.length} learnt` : ""}`;
    if (!(r.how === "agrees" && this._placed.has(visitId)) && this._placed.get(visitId) !== line) {
      this._placed.set(visitId, line);
      if (this._placed.size > 100) this._placed.delete(this._placed.keys().next().value);
      const words = { picture: "picture match", elimination: "elimination", single: "single person", open: "left open", agrees: "the faces agree" };
      console.log(`eufy's name on visit ${visitId}: ${words[r.how] || r.how}${taught.length ? ` (${taught.length} face${taught.length === 1 ? "" : "s"} learnt from it)` : ""}`);
    }
    return r;
  }

  _event(e) {
    if (!e || !e.sn) return;
    if (e.state) {
      const v = this.visits.event(e);
      // Eufy's own face recognition: a name on the person event (only with faces on for this camera)
      if (v && this.faces && e.kind === "person" && e.person !== undefined) { this.visits.people(v.id, this.faces.eufy(v.id, e.sn, e.person)); this._place(v.id); }
      const was = this.active.get(e.sn);
      if (was) { this.clearTimer(was.timer); }
      const run = { start: was ? was.start : (e.at || this.now()), visit: v ? v.id : (was && was.visit), timer: null };
      run.timer = this.setTimer(() => this._ended(e.sn), MAX_EVENT_MS);
      this.active.set(e.sn, run);
    } else if (this.active.has(e.sn)) {
      this._ended(e.sn);
    }
  }

  _ended(sn) {
    const run = this.active.get(sn);
    if (!run) return;
    this.clearTimer(run.timer);
    this.active.delete(sn);
    if (this.queue) this.queue.add({ sn, start: run.start, end: this.now(), visit: run.visit });
  }

  /** After a clip is kept: what is on it. The best frame per label is kept as a picture (and goes with the clips). */
  async _detect(clip, file) {
    const raw = clip.visit && this.visits.raw ? this.visits.raw(clip.visit) : null;
    const res = await this.detector.detect(file, { pet: !!(raw && (raw.kinds || []).includes("pet")) });
    for (const [label, hit] of Object.entries(res.labels || {})) {
      const out = this.store && this.store.file(`${clip.id}-${label}`, "jpg");
      if (out && await this.detector.saveFrame(file, hit.frame, out)) hit.file = `${clip.id}-${label}`;
    }
    const v = clip.visit ? this.visits.detected(clip.visit, clip.sn, res) : null;
    if (v && this.plates && res.labels && res.labels.car) await this._plate(v, clip.sn, file, res.labels.car, false);
    if (v && this.animals && res.labels && res.labels.animal && res.labels.animal.file) {
      // the household's animals: "Felix" instead of "Dyr" (unknown: the page asks "Hvilket dyr?")
      const list = await this.animals.clip(v.id, clip.id, this.store.file(res.labels.animal.file, "jpg"), res.labels.animal);
      if (list) {
        console.log(`clip of visit ${v.id}: ${list.length} animal${list.length === 1 ? "" : "s"} (${list.filter((a) => a.name && !a.maybe).length} known)`);
        this.visits.touch(v.id);
      }
    }
    if (v && this.faces && res.labels && res.labels.person) {
      // every person in the frame where most people are (not only the largest box), and that frame's own faces too:
      // several people at the door each get a face - the same person only once (faces.js)
      const hits = res.labels.person.file ? [res.labels.person] : [];
      const crowd = res.persons || [];
      let crowdFile = null;
      if (crowd.length && this.store) {
        crowdFile = `${clip.id}-persons`;
        const out = this.store.file(crowdFile, "jpg");
        if (out && await this.detector.saveFrame(file, crowd[0].frame, out)) hits.push(...crowd.map((h) => ({ ...h, file: crowdFile })));
        else crowdFile = null;
        if (crowdFile && crowd.length >= 2) await this._group(v, clip.sn, crowdFile, crowd);
      }
      if (hits.length) {
        const people = await this.faces.clip(v.id, clip.sn, hits);
        if (people) this.visits.people(v.id, people);
      }
      if (crowdFile && this.faces.wholeFrame) {
        await this.faces.wholeFrame(v.id, clip.sn, this.store.file(crowdFile, "jpg"));
        const people = this.faces.people(v.id);
        if (people && people.length) this.visits.people(v.id, people);
      }
      // (no names in the log)
      const fs_ = this.faces.facesOf ? this.faces.facesOf(v.id) : [];
      console.log(`clip of visit ${v.id}: ${Math.max(crowd.length, hits.length ? 1 : 0)} persons, ${fs_.length} faces (${fs_.filter((f) => f.name).length} known)`);
      this._persons.set(v.id, Math.max(this._persons.get(v.id) || 0, crowd.length, hits.length ? 1 : 0));
      if (this._persons.size > 100) this._persons.delete(this._persons.keys().next().value);
      this._place(v.id);
    }
    // no usable face yet, but someone was there (our detection or Eufy's own flag - at night ours often sees nobody):
    // the clip's whole frames searched for a face. Teach buttons only once there is one.
    const someone = v && ((res.labels && res.labels.person) || (v.kinds || []).includes("person") || v.rang);
    if (v && this.faces && someone && this.faces.fromClip) {
      if (!this.faces.teachable(v.id)) {
        await this.faces.fromClip(v.id, clip.sn, file, clip.id);
        const people = this.faces.people(v.id);
        if (people && people.length) this.visits.people(v.id, people);
      }
      this.visits.teachable(v.id, this.faces.teachable(v.id));
    }
    if (v && res.labels && res.labels.person) await this._clues(v, clip.sn, res.labels.person);
    if (v && this.gaitOn && this.gaitOn() && this.hints && this.detector.poses && (res.personFrames || []).some((f) => f.length)) await this._gait(v, clip, file, res);
    if (v && (res.carFrames || []).some(Boolean)) this._drove(v, clip, res);
    if (v && v.picture_frame) this._copy(this.store.file(v.picture_frame, "jpg"), this.store.file(v.id, "jpg"));
    this.bridge.emit("detected", { sn: clip.sn, visit: clip.visit, labels: Object.keys(res.labels || {}), ms: res.ms, skipped: res.skipped || null,
                                   at: this.now() });
    return res;
  }

  _copy(src, dst) {
    if (!src || !dst) return;
    try { fs.copyFileSync(src, `${dst}.tmp`); fs.renameSync(`${dst}.tmp`, dst); } catch (_e) { /* the next one */ }
  }

  /** The visit's best picture, copied next to its clips (and gone with them). */
  _keepPicture(view) {
    const v = view || (this.visits.open ? this.visits.view(this.visits.open) : null);
    if (!v || !v.picture || !this.store) return;
    const raw = this.visits.recent.find((x) => x.id === v.id);
    if (raw && raw.picture_frame) { v.picture_ready = true; return; }  // a detected frame is the visit's picture
    // Only this visit's own picture: the camera's snapshot is the PREVIOUS event's until Eufy fetches the new one (a
    // son's visit showed his father's picture from four minutes before). Older than the visit's start: not used.
    const d = this.bridge.device ? this.bridge.device(v.picture) : null;
    const at = (d && d.snapshot_at) || 0;
    if (at < (v.start || 0) - FRESH_SLACK_MS) return;
    const src = this.bridge.snapshotFile(v.picture);
    const dst = this.store.file(v.id, "jpg");
    if (!src || !dst) return;
    try {
      fs.copyFileSync(src, `${dst}.tmp`);
      fs.renameSync(`${dst}.tmp`, dst);
      if (raw) raw.picture_ready = true;
      v.picture_ready = true;  // (the same view the API sends on)
    } catch (_e) { return; /* the next picture */ }
    this._faceFromPicture(raw || v, v.picture, dst);
    this._detectPicture(raw || v, v.picture, dst);
  }

  /**
   * The detection on the visit's own picture too - a car and its plate in Eufy's event picture are found when the HomeBase
   * has no clip. Once per visit; nothing found changes nothing (it never makes a visit a false alarm).
   */
  async _detectPicture(v, sn, file) {
    if (!v || !this.detector || !this.detectOn() || this._picDetect.has(v.id)) return;
    this._picDetect.add(v.id);
    if (this._picDetect.size > 100) this._picDetect.delete(this._picDetect.values().next().value);
    let res;
    try { res = await this.detector.detect(file); } catch (_e) { return; }
    const labels = Object.keys((res && res.labels) || {});
    debug(`picture of visit ${v.id}: ${labels.length ? labels.join(", ") : "nothing found"}${res && res.skipped ? ` (skipped: ${res.skipped})` : ""}`);
    if (!labels.length) return;
    this.visits.detected(v.id, sn, { ...res, track: null });
    if (this.plates && res.labels.car) await this._plate(v, sn, file, res.labels.car, true);
  }

  /**
   * A face from the visit's own picture: Eufy's event picture is sharp, the clip often isn't there at all ("no clip on
   * the HomeBase") - a visit with a clear face had no "Who is it?". Only for someone unknown, and only once per visit.
   */
  async _faceFromPicture(v, sn, file) {
    if (!v || !this.faces || !this.faces.fromClip || this._picFace.has(v.id)) return;
    const someone = (v.kinds || []).includes("person") || v.rang || (v.labels || []).includes("person");
    if (!someone) return;
    if (this.faces.teachable(v.id)) { debug(`face from picture of visit ${v.id}: skipped - it already has one`); return; }
    this._picFace.add(v.id);
    if (this._picFace.size > 100) this._picFace.delete(this._picFace.values().next().value);
    try {
      await this.faces.fromClip(v.id, sn, file, `${v.id}-pic`);
      const why = this.faces.lastFrom || {};
      debug(`face from picture of visit ${v.id}: ${why.result || "none"}${why.size ? ` (size ${why.size} px)` : ""}`);
      const people = this.faces.people(v.id);
      if (people && people.length) this.visits.people(v.id, people);
      this.visits.teachable(v.id, this.faces.teachable(v.id));
    } catch (e) { debug(`face from picture of visit ${v.id}: failed (${(e && e.message) || e})`); }
  }

  stop() { for (const r of this.active.values()) this.clearTimer(r.timer); }
}

module.exports = { Pipeline, MAX_EVENT_MS };
