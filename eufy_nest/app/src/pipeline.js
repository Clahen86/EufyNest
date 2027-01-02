"use strict";
const { debug } = require("./log");
/**
 * From events to visits and clips: each camera's event starts or extends a visit; once the event has ended its clip is
 * queued (only with clips turned on); the visit keeps a copy of its best picture, so a notification shows the picture of
 * the visit, not whatever the camera saw later.
 */
const fs = require("node:fs");
const { aggregate, snapToSaved } = require("./plates");
const { REID_MODEL } = require("./hints");
const { countAcross, clipPeople, ONE_CLIP, ONE_CLIP_STRONG } = require("./across");
const { crowdOf, trackNames, FACE_SOURCES } = require("./visits");
const { Spots } = require("./spots");
const { clarity, trackOf, facePlan, frameQuality, CLEAR, BETTER } = require("./bestface");

const MAX_EVENT_MS = 60e3;
const PLATE_CARS = 3;    // the cars of one clip whose plates are tried, largest first
const SURE_PLATE = 0.6;
const BIG_PARKED = 0.15;  // a car this share of the picture, not cut off by its edge: close to the camera (_parkedCars)  // a read this sure (2+ frames agreeing) ends the search - no further car is tried
const FRESH_SLACK_MS = 2e3;  // a snapshot this much before the visit's start still counts as its own (clocks, Eufy's timing)  // an event whose end Eufy never tells is taken as ended after this

// the car lookups' colour words (MotorAPI, RDW, Vegvesen, DVLA) -> the add-on's own (as the integration's plates.COLOURS)
const COLOUR_WORDS = {
  white: ["white", "hvid", "wit", "hvit"], black: ["black", "sort", "zwart", "svart"],
  grey: ["grey", "gray", "grå", "grijs", "silver", "sølv", "zilver", "sølvgrå"], red: ["red", "rød", "rood"],
  blue: ["blue", "blå", "blauw"], green: ["green", "grøn", "groen", "grønn"], yellow: ["yellow", "gul", "geel"],
  brown: ["brown", "brun", "bruin", "beige"], orange: ["orange", "oranje"],
};
/** A lookup's colour ("Hvid", "SØLV", "Grå metal") -> the add-on's colour word, or null. */
function colourWord(text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return null;
  for (const [w, list] of Object.entries(COLOUR_WORDS)) if (list.includes(t)) return w;
  const first = t.split(/[\s/,-]+/)[0];
  for (const [w, list] of Object.entries(COLOUR_WORDS)) if (list.includes(first)) return w;
  return null;
}

/** A JPEG file's size {w, h} from its header, or null. */
function jpegSize(file) {
  let b;
  try { b = fs.readFileSync(file); } catch (_e) { return null; }
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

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
    this._seen = new Map();       // visit -> [{sn, n, looks}]: the persons of each clip's fullest frame (across.js)
    this._placed = new Map();     // visit -> how Eufy's name was placed (logged once per change)
    this.spots = new Spots({ now: () => this.now() });  // where cars stand parked, per camera (spots.js - the runtime gives one kept in /data)
    this.reidOn = null;           // () -> body and clothes (re-ID) on (recognition level)
    this.strongOn = null;         // () -> the stronger body print (SigLIP2) on (recognition Normal/Høj, never Let)
    this.highOn = null;           // () -> Høj: SigLIP2 also for the people of one clip (clipPeople) and the walk back (trackVerdict)
    this.detectOn = () => !!this.detector;  // (the runtime says when detection is on)
    bridge.on("snapshot", (sn) => { this.visits.picture(sn); this._keepPicture(); });
    // (a closed visit: split once everyone has heard this change - never told out of order)
    visits.on("visit", (v) => {
      if (v.open) { this._keepPicture(v); return; }
      if (this.roles) queueMicrotask(() => this._split(v.id));
      if (this.voices) queueMicrotask(() => this._voiceClosed(v.id));
    });
    this.voices = null;           // Voices ("Stemme", voice.js - the runtime sets it; off by default)
    this.isBell = () => false;    // sn -> a doorbell (the only cameras whose sound carries speech)
    this._voiced = new Set();     // visits whose close was heard by the voices
    this.roles = null;            // () -> sn -> door | outside_in | outside_out | none (the runtime sets it): where a visit splits
    this._analysing = new Set();  // visits with a clip in the detection right now (never split then)
    if (queue) queue.on("clip", (c) => { if (c.visit) visits.clip(c.visit, { id: c.id, sn: c.sn, seconds: c.seconds, bytes: c.bytes, start: c.start, rec_start: c.rec_start }); });
    if (queue && detector) queue.afterSave = (clip, file) => this._detect(clip, file);
  }

  /** The person's clues on this visit (height, clothes); a sure name teaches them, no usable face asks them. */
  async _clues(v, sn, person, { clip = null, body = null } = {}) {
    if (!this.hints) return;
    let hist = null;
    const file = person.file && this.store ? this.store.file(person.file, "jpg") : null;
    if (file && this.detector.personHist) hist = await this.detector.personHist(file, person.box).catch(() => null);
    const was = this._clue.get(v.id);
    let look = null;
    if (file && this.reidOn && this.reidOn() && this.detector.reidPrints && (!was || (person.area || 0) >= (was.area || 0))) {
      look = ((await this.detector.reidPrints(file, [person.box]).catch(() => null)) || [])[0] || null;
    }
    if (!was || (person.area || 0) >= (was.area || 0)) this._clue.set(v.id, { sn, box: person.box, hist: hist || (was && was.hist), look: look || (was && was.look), area: person.area || 0,
                                                                     body: was && was.body, strong: was && was.strong, strongP: was && was.strongP });
    if (this._clue.size > 100) this._clue.delete(this._clue.keys().next().value);
    // the person's best crop of the visit's clips, for the stronger body print (read only when needed: _strong)
    const cl = this._clue.get(v.id);
    if (cl && clip && body && (!cl.body || (body.area || 0) > (cl.body.area || 0))) { cl.body = { clip, at: body.at, box: body.box, area: body.area || 0 }; cl.strong = null; cl.strongP = null; }
    const sure = (v.people || []).filter((p) => p.name && !p.maybe && p.source !== "hints");
    // the built-in face's sure name, but the body's sure print says someone else: the name is only "maybe" (nothing learnt)
    if (sure.length === 1 && sure[0].source === "builtin" && await this._bodyVeto(v, sure[0].name)) return;
    if (sure.length === 1) { this.learnHints(v.id, sure[0].name); return; }
    if (sure.length || (this.faces && this.faces.teachable(v.id))) return;  // (the face decides)
    const ctx = this.context ? this.context() : {};
    const names = ctx.household || [];
    if (!names.length) return;
    const c = this._clue.get(v.id);
    const strong = crowdOf(v) <= 1 && this.strongOn && this.strongOn() ? await this._strong(v.id) : null;  // (no face: the stronger print)
    const s = this.hints.suggest(names, { sn: c.sn, at: v.start, box: c.box, hist: c.hist, look: c.look, strong, plates: this._plates(v, ctx), home: ctx.home || [] });
    if (strong || c.look) {
      // the body's own say, in the log (one line): which model, who it points at and how alike - or that it found no one
      const b = this.hints.body(names, { look: c.look, strong });
      const nm = (n) => `${n[0]}.`;  // (an initial only: the log can be shared in an issue)
      console.log(`body on visit ${v.id}: ${strong ? "SigLIP2" : "OSNet"} - ${b ? `${b.sure ? "sure" : "probably"} ${nm(b.name)} (${b.sim.toFixed(2)})` : "no one clear"}`);
    }
    debug(`clues on visit ${v.id}: ${s ? `${s.name} (${s.why.join(", ") || "habit"}, ${s.score}${s.sure ? ", sure by body" : ""})` : "not clear enough"}`);
    // (a sure name from the body print is never learnt from: source "hints" - only faces and people's answers teach)
    if (s) this.visits.people(v.id, [{ name: s.name, maybe: !s.sure, source: "hints", confidence: 0, why: s.why, ...(Number.isFinite(s.score) ? { score: s.score } : {}) }]);
  }

  /**
   * Body veto (face test 2, 2026-12-29: removed the one sure-wrong face and lost no right one): one person on the visit, the
   * built-in face is sure of `name`, and the body's SURE decision (hints.body: SigLIP2 through the household layer, WCCN and
   * nuis agreeing, enough sure visits) names another household person - the face's name becomes "maybe". -> vetoed
   */
  async _bodyVeto(v, name) {
    if (!this.hints || !this.faces || !this.faces.veto || !this.strongOn || !this.strongOn()) return false;
    if (crowdOf(v) > 1 || (this._persons.get(v.id) || 0) > 1) return false;  // (one person: the body print is the face's)
    const names = (this.context ? this.context() : {}).household || [];
    if (!names.length) return false;
    const strong = await this._strong(v.id);
    if (!strong) return false;
    const c = this._clue.get(v.id) || {};
    const b = this.hints.body(names, { look: c.look, strong });
    if (!b || !b.sure || b.name === name) return false;
    if (!this.faces.veto(v.id, name)) return false;
    const people = this.faces.people(v.id);
    if (people && people.length) this.visits.people(v.id, people);
    if (this.visits.teachable && this.faces.teachable) this.visits.teachable(v.id, this.faces.teachable(v.id));
    console.log(`body on visit ${v.id}: face sure ${name[0]}. but body sure ${b.name[0]}.: maybe`);  // (initials only)
    return true;
  }

  /**
   * Høj: SigLIP2's print of each person track of a clip (its largest box), one after another. -> [print] | null (not Høj,
   * no model, or any print missing - then OSNet's are used, never a mix)
   */
  async _strongTracks(file, tracks) {
    if (!this.highOn || !this.highOn() || !this.detector.strongPrint || !tracks.length) return null;
    const out = [];
    for (const t of tracks.slice(0, 6)) {
      const p = await this.detector.strongPrint(file, { at: t.at, box: t.box }).catch(() => null);
      if (!Array.isArray(p) || !p.length) return null;
      out.push(p);
    }
    return out;
  }

  /** The visit's stronger body print (SigLIP2), read once from its best crop while the clip is still kept. -> print | null */
  async _strong(visitId) {
    const c = this._clue.get(visitId);
    if (!c || !c.body || !this.detector.strongPrint) return c ? c.strong || null : null;
    if (c.strong) return c.strong;
    if (!fs.existsSync(c.body.clip)) return null;
    if (!c.strongP) c.strongP = this.detector.strongPrint(c.body.clip, c.body).catch(() => null);  // (asked once, also when learning at the same time)
    const t0 = Date.now();
    const p = await c.strongP;
    if (c.strongP && !c.strong && p) console.log(`body print (SigLIP2) of visit ${visitId}: ${Date.now() - t0} ms`);
    if (c.strongP) c.strong = p;
    return p;
  }

  /**
   * A car that only stands parked: it stood still the whole clip, or it stands where a car stood parked before on this
   * camera (a picture, or a clip too short to tell). Not the visit's car, and its plate isn't read again - someone walking
   * past the drive gave "Bo / Familiebilen" every time. A car that drives in or out still counts (and frees its spot).
   * (Only results without detect's `cars` come here - every detection has them now.)
   */
  _parkedCar(sn, res, still) {
    const car = res && res.labels && res.labels.car;
    if (!car || !car.box) return false;
    if (Array.isArray(res.cars) && res.cars.length) return this._parkedCars(sn, res, still);
    const { carMotion } = require("./tracks");
    const here = this.spots.find(sn, car.box, "raw0");
    const motion = still ? null : carMotion(res.carFrames);
    if (motion === "left" || motion === "arrived") {
      this.spots.moved(sn, here);
      return false;
    }
    const parked = motion === "parked" || (!motion && !!here);
    if (parked) this.spots.seen(sn, car.box, "raw0", { sure: motion === "parked" });
    return parked;
  }

  /** The spaces a car's box `space` compares with on this camera (spots.js): a fixed camera's line is drawn on its first view. */
  _spacesOf(space, ptz, still) {
    if (!ptz && (space === "line" || space === "raw0")) return ["line", "raw0"];
    if (ptz && still) return [space, "line"];  // (a still picture: the camera at rest, at its home position)
    return [space];
  }

  /** The cars of a clip crossing one of the camera's car lines (Grænser) - a car that crossed one surely moved. -> Set */
  _lineCrossers(sn, cars) {
    const out = new Set();
    const lines = this.boundaries && this.boundaries.linesOf ? this.boundaries.linesOf(sn, new Set(["car"])) : [];
    if (!lines.length) return out;
    const { carCrossings } = require("./lines");
    const ptz = this.boundaries.ptzOf(sn);
    for (const c of cars) {
      if (ptz && !Array.isArray(c.offs)) continue;
      if (lines.some((l) => carCrossings(c, l, 0).length)) out.add(c);
    }
    return out;
  }

  /**
   * The same for every car of a clip (detect's `cars`), each judged within its own view of the camera - the camera
   * switching from close to wide made a parked car's box shrink, read as "left" (a false "drove"). A turning camera's
   * cars are placed on its line's picture (tracks.js: place, space), so a parked car the camera slid across its picture
   * stays on its spot. The spots are kept in /data (spots.js): a car on a home spot (seen parked on 3+ days) stands
   * parked even cut off, seen once or twice, or in a still picture. Only a confirmed move counts as driving (its box moved
   * where the camera's turn can't fake it, a car line crossed, the camera's switch of view while it shrank): that one
   * frees its spot. The parked cars leave `res.cars`; when the largest car was one of them, the largest car still there
   * (a whole one first - its colour) becomes the visit's car. `res.carVerdict` tells the visit what was kept and why.
   * -> true when every car only stood parked.
   */
  _parkedCars(sn, res, still) {
    const { cutSides, iou } = require("./tracks");
    const ptz = !!(this.boundaries && this.boundaries.ptzOf && this.boundaries.ptzOf(sn));
    const crossers = still ? new Set() : this._lineCrossers(sn, res.cars);
    const keep = [], parked = [], verdict = { kept: [], parked: [] };
    // (a car stood parked on this camera lately - on any of its views)
    const had = this.spots.list(sn).some((x) => x.hides);
    for (const c of res.cars) {
      const space = c.space || `raw${c.view || 0}`, box = c.place || c.box;
      const cut = cutSides(c.box).some(Boolean), spaces = this._spacesOf(space, ptz, still);
      const spot = this.spots.find(sn, box, space, { cut, spaces });
      const motion = still ? null : c.motion;
      // moved where a turn can't fake it: on the line's picture, or on a camera that doesn't turn
      const placedOk = space === "line" || !ptz;
      const moved = !still && (motion === "left" || motion === "arrived") && ((c.steady === false && placedOk) || !!c.across);
      const one = { place: box.map((n) => Math.round(n * 1e4) / 1e4), space, cut };
      if (moved || crossers.has(c)) {
        // the spot it drove off frees (its first box there); one it drove onto stays
        const from = this.spots.find(sn, c.placeFirst || box, space, { cut, spaces });
        const to = this.spots.find(sn, c.placeLast || box, space, { cut, spaces });
        if (from && (from !== to || motion === "left")) this.spots.moved(sn, from);
        c.confirmed = true;
        keep.push(c); verdict.kept.push({ ...one, why: "moved" });
        continue;
      }
      // a camera that turns (PTZ) shows the parked car at another spot each time, and too briefly to tell its motion: a
      // large whole car (BIG_PARKED) that neither came nor went, on a camera where a car stood parked lately, stands parked
      const turned = !still && !motion && !c.cut && c.area >= BIG_PARKED && had;
      // (came or went, not confirmed: parked only on a home spot - a fresh one isn't sure enough to hide it)
      const unsure = (motion === "left" || motion === "arrived") && spot && this.spots.isHome(spot);
      if (motion === "parked" || (!motion && spot) || unsure || turned) {
        this.spots.seen(sn, box, space, { cut, sure: motion === "parked" });
        parked.push(c); verdict.parked.push(one);
      } else { keep.push(c); verdict.kept.push({ ...one, why: motion ? "came" : "unknown" }); }
    }
    res.cars = keep;
    res.carVerdict = verdict;
    if (!keep.length) return true;
    const car = res.labels.car;
    if (parked.some((c) => c.box === car.box || iou(c.box, car.box) > 0.9)) {
      const c = keep.find((x) => !x.cut) || keep[0];
      res.labels.car = { label: "car", score: c.score, area: c.area, box: c.box, frame: c.frame };
    }
    return false;
  }

  /**
   * Who drove the car: a saved car that leaves during the clip (seen, then gone - or shrinking away) gets the person seen
   * in the same visit (a sure name; else the "sandsynligvis" one), or on the same camera just before (10 minutes).
   * -> the visit's `drove` {plate, names, maybe, at} ("Bo kørte Familiebilen 08.12").
   */
  _drove(v, clip, res, crossed = null) {
    const { carMotion } = require("./tracks");
    // (detect's cars: each judged within its own view - the camera's switch to wide is no car leaving)
    // (a car line crossed outwards says so too - its moment is when it crossed)
    // (a turning camera: only a confirmed move - a car sliding out of its picture as it turns is no car leaving)
    const ptz = !!(this.boundaries && this.boundaries.ptzOf && this.boundaries.ptzOf(clip.sn));
    const gone = crossed ? null : Array.isArray(res.cars) ? res.cars.find((c) => c.motion === "left" && (c.confirmed || !ptz)) : null;
    if (!crossed && (Array.isArray(res.cars) ? !gone : carMotion(res.carFrames) !== "left")) return;
    const ctx = this.context ? this.context() : {};
    const plate = (v.cars || []).map((c) => c.plate).find((p) => p && (ctx.saved || []).includes(p));
    if (!plate) return;
    const at = crossed ? crossed.at : (clip.start || v.start) + (gone ? Math.round(gone.gone * 1000)
      : Math.max(0, res.carFrames.findIndex((b, i) => b && !res.carFrames.slice(i + 1).some(Boolean))) * 1000);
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

  /**
   * The camera's car lines (Grænser): each moving car of the clip crossing one - out "kørte", in "kom hjem" - kept on the
   * visit (visits.carMove), with the visit's saved car when there is one. -> the moves [{line, dir, at}]
   */
  _carLines(v, clip, res) {
    const lines = this.boundaries && this.boundaries.linesOf ? this.boundaries.linesOf(clip.sn, new Set(["car"])) : [];
    if (!lines.length || !Array.isArray(res.cars) || !res.cars.length) return [];
    const { carCrossings } = require("./lines");
    const ptz = this.boundaries.ptzOf(clip.sn);
    const ctx = this.context ? this.context() : {};
    const plate = (v.cars || []).map((c) => c.plate).find((p) => p && (ctx.saved || []).includes(p)) || null;
    const out = [];
    for (const l of lines) {
      const cr = [];
      for (const c of res.cars) {
        if (ptz && !Array.isArray(c.offs)) continue;  // (a turning camera: only frames placed on the line's picture)
        cr.push(...carCrossings(c, l, clip.rec_start || clip.start || v.start));
      }
      if (!cr.length) continue;
      const last = cr.sort((a, b) => a.at - b.at)[cr.length - 1];
      out.push({ line: l.id, dir: last.dir, at: last.at });
      if (this.visits.carMove) this.visits.carMove(v.id, { line: l.id, name: l.name, dir: last.dir, at: last.at, clip: clip.id, plate });
    }
    if (out.length) console.log(`clip of visit ${v.id}: a car crossed ${out.length} car line${out.length === 1 ? "" : "s"} (${out.map((m) => m.dir).join(", ")})`);
    return out;
  }

  /** "Ikke Bo?": every clue (height, clothes, habit, car, body) that visit taught Bo is taken back. */
  unlearnHints(visitId, name) {
    if (this.hints && name) this.hints.unlearn(visitId, name);
    if (this.voices && name && this.voices.unlearn(visitId, name)) console.log(`visit ${visitId}: the voice it taught taken back`);
  }

  _plates(v, ctx) { return (v.cars || []).map((c) => c.plate).filter((p) => p && (ctx.saved || []).includes(p)); }

  /**
   * Several persons in one frame (or a person and an animal): a copy with a coloured frame round each, and each person's
   * clothes and each animal's picture print - so the owner can say who is who ("Hvem er i den røde ramme?"), each name
   * learns its own person's height and clothes, and the dog taken for a person can be named as the dog. At most 4 boxes,
   * the persons first.
   */
  async _group(v, sn, crowdFile, crowd, given, pets = [], q = null) {
    if (!this.detector.markFrame || !this.visits.group) return;
    const people = crowd.slice(0, 4), animals = (pets || []).slice(0, 4 - people.length);
    if (!people.length || people.length + animals.length < 2) return;
    const raw = this.visits.raw ? this.visits.raw(v.id) : null;
    if (raw && raw.group) {
      const g = raw.group, was = g.boxes.filter((_b, i) => ((g.kinds || [])[i] || "person") === "person").length;
      const better = was === people.length && g.boxes.length === people.length + animals.length && !(g.names || []).some(Boolean) && q != null && g.q != null && q > BETTER * g.q;
      if (!better && (was > people.length || (was === people.length && g.boxes.length >= people.length + animals.length))) return;
    }
    const src = this.store.file(crowdFile, "jpg");
    const marked = `${crowdFile}-marked`;
    const out = this.store.file(marked, "jpg");
    const boxes = [...people, ...animals].map((p) => p.box);
    const kinds = [...people.map(() => "person"), ...animals.map(() => "animal")];
    if (!out || !await this.detector.markFrame(src, boxes, out)) return;
    const hists = [], aprints = [], crops = [];
    for (const [i, b] of boxes.entries()) {
      if (kinds[i] === "person") {
        hists.push(this.detector.personHist ? await this.detector.personHist(src, b).catch(() => null) : null);
        aprints.push(null); crops.push(null);
      } else {
        // an animal: its crop and DINOv2 print, for naming it here as the household's animal (animals.js)
        const r = await this._animalShot(src, crowdFile, i, b);
        hists.push(null); aprints.push(r.print); crops.push(r.crop);
      }
    }
    let looks = given !== undefined ? given : this.reidOn && this.reidOn() && this.detector.reidPrints ? await this.detector.reidPrints(src, boxes.slice(0, people.length)).catch(() => null) : null;
    if (Array.isArray(looks)) looks = boxes.map((_b, i) => (kinds[i] === "person" ? looks[i] || null : null));
    const species = [...people.map(() => null), ...animals.map((a) => a.species || null)];
    this.visits.group(v.id, { file: crowdFile, marked, sn, ...(q != null ? { q } : {}), boxes, kinds, hists, looks, looksModel: looks ? REID_MODEL : null, aprints, crops, species });
  }

  /** A group box's animal crop (kept beside the clip) and its picture print -> {crop, print} (null each: not readable now). */
  async _animalShot(src, crowdFile, i, box) {
    const crop = `${crowdFile}-a${i}`;
    const file = this.store && this.store.file(crop, "jpg");
    if (!file || !src || !this.detector.animalPrint) return { crop: null, print: null };
    const r = await this.detector.animalPrint(src, box, file).catch(() => null);
    return r && r.print ? { crop, print: r.print } : { crop: null, print: null };
  }

  /**
   * The owner's pick for one box of the group: a person of the household (kind "person") or one of its animals ("animal"),
   * or nothing (name "": the pick taken back). A person teaches its height and clothes (learnPerson); an animal leaves the
   * visit's persons and is named and taught from that box's crop (animals.nameBox) - the dog in the red frame. The pick it
   * replaces is taken back first. -> the next person without a name (its number), or null.
   */
  async pickInGroup(visitId, index, name, kind = "person") {
    const v = this.visits.raw ? this.visits.raw(visitId) : null;
    const g = v && v.group;
    if (!g || !(index >= 0 && index < g.boxes.length)) return null;
    kind = kind === "animal" ? "animal" : "person";
    name = String(name || "").trim();
    const wasName = g.names[index], wasAnimal = !!wasName && (g.as || [])[index] === "animal";
    // what the box taught before (the other kind, or another name): taken back
    if (wasName && (wasAnimal ? kind !== "animal" || wasName !== name : kind !== "person" || wasName !== name)) {
      if (wasAnimal) { if (this.animals && this.animals.unpickBox) this.animals.unpickBox(visitId, index); } else this.unlearnHints(visitId, wasName);
    }
    // the same name on another box moves here: that box's animal pick goes too
    if (name && kind === "animal") {
      g.names.forEach((n, i) => { if (i !== index && n === name && (g.as || [])[i] === "animal" && this.animals && this.animals.unpickBox) this.animals.unpickBox(visitId, i); });
    }
    const next = this.visits.nameInGroup(visitId, index, name, { kind });
    if (name && kind === "person") this.learnPerson(visitId, index, name);
    if (name && kind === "animal" && this.animals && this.animals.nameBox) {
      let shot = { crop: (g.crops || [])[index] || null, print: (g.aprints || [])[index] || null, species: (g.species || [])[index] || null };
      if (!shot.print && this.store && this.detector) {
        // a box the detection took for a person: its animal print made now, from the same frame (while the clip is kept)
        const src = this.store.file(g.file, "jpg");
        if (src && fs.existsSync(src)) {
          const r = await this._animalShot(src, g.file, index, g.boxes[index]);
          if (r.print) {
            shot = { ...shot, ...r };
            if (!g.aprints) g.aprints = g.boxes.map(() => null);
            if (!g.crops) g.crops = g.boxes.map(() => null);
            g.aprints[index] = r.print; g.crops[index] = r.crop;
          }
        }
      }
      this.animals.nameBox(visitId, index, shot, name);
    }
    if (this.visits.touch) this.visits.touch(visitId);
    return next;
  }

  /**
   * Coloured frames for a visit that saw several people at once but has none (it came before them, or its frame went):
   * its kept clips looked at once more for the frame with the most persons - nothing else about the visit changes.
   * Once per visit (v.groupTried). -> true when it got its frames.
   */
  async groupLater(v) {
    if (!v || v.group || v.groupTried || (v.crowd || 0) < 2 || !this.store || !this.detector || !this.detectOn()) return false;
    v.groupTried = true;
    for (const c of v.clips || []) {
      const file = this.store.file(c.id);
      if (!file || !fs.existsSync(file)) continue;
      let res;
      try { res = await this.detector.detect(file); } catch (_e) { continue; }
      if (res && res.skipped === "busy") { v.groupTried = false; return false; }  // (asked again at the next start)
      const crowd = (res && res.persons) || [], pets = (res && res.crowdAnimals) || [];
      if (!crowd.length || crowd.length + pets.length < 2) continue;
      const crowdFile = `${c.id}-persons`;
      const out = this.store.file(crowdFile, "jpg");
      if (!out || !await this.detector.saveFrame(file, crowd[0].frame, out)) continue;
      await this._group(v, c.sn, crowdFile, crowd, undefined, pets);
      if (v.group) return true;
    }
    return false;
  }

  /**
   * The visit's people across its cameras (across.js): the same person on two cameras once, two different ones twice.
   * The persons' prints stay in memory only.
   */
  _across(v, sn, n, looks, clip = null) {
    if (!n) return;
    const seen = this._seen.get(v.id) || [];
    seen.push({ sn, n, looks: Array.isArray(looks) && looks.length ? looks : null, clip });
    this._seen.set(v.id, seen);
    if (this._seen.size > 100) this._seen.delete(this._seen.keys().next().value);
    if (this.visits.crowdAcross) this.visits.crowdAcross(v.id, countAcross(seen));
  }

  /** A sure name for a visit (a face, a person's answer): its clues learnt under that name. */
  learnHints(visitId, name) {
    // ("Stemme" (b): the visit named - one person and one clear voice: theirs. voice.js)
    if (this.voices && name) { const r = this.visits.raw ? this.visits.raw(visitId) : null; if (r) this.voices.learnNamed(visitId, name, crowdOf(r) || 1); }
    if (!this.hints || !name) return;
    const v = this.visits.raw ? this.visits.raw(visitId) : null;
    if (!v) return;
    const c = this._clue.get(visitId) || {};
    const ctx = this.context ? this.context() : {};
    // several persons and no telling which one is this name: only when and where (the biggest one's height and clothes
    // could be another's - a boy named on a visit with his two sisters). Said per person: learnPerson.
    const many = crowdOf(v) > 1;  // (the dog named in the group is no person)
    this.hints.learn(name, { sn: c.sn || (v.cameras || [])[0], at: v.start, box: many ? null : c.box || null, hist: many ? null : c.hist || null,
                             look: many ? null : c.look || null,
                             plates: this._plates(v, ctx), visit: visitId });
    // the stronger body print learnt too - at most 2 sure visits a person a day (SigLIP2 takes ~1 s a crop)
    if (!many && this.strongOn && this.strongOn() && this.hints.wantsStrong(name, v.start)) {
      this._strong(visitId).then((p) => {
        if (p && this.hints.learnStrong(visitId, name, p, v.start)) console.log(`body learnt (SigLIP2) on visit ${visitId}: ${name[0]}.`);
      }).catch(() => {});
    }
  }

  /** One person of a group named (the red one …): what that visit taught the name is taken back, then its own person's. */
  learnPerson(visitId, index, name) {
    if (!this.hints || !name) return;
    const v = this.visits.raw ? this.visits.raw(visitId) : null;
    const g = v && v.group;
    if (!g || !g.boxes[index]) return;
    const ctx = this.context ? this.context() : {};
    this.hints.unlearn(visitId, name);
    this.hints.learn(name, { sn: g.sn, at: v.start, box: g.boxes[index], hist: g.hists[index] || null, look: g.looksModel === REID_MODEL ? (g.looks || [])[index] || null : null,
                             plates: this._plates(v, ctx), visit: visitId });
  }

  /**
   * A car's plate: read on several frames at full size, voted letter by letter, fitted to the country's format and snapped
   * to a saved plate one character away. Unreadable: "a car, plate unknown" with its colour (so a saved car of that colour
   * can be suggested). The plate's text stays in memory.
   */
  async _plate(v, sn, file, car, still, clip = null, cars = null) {
    const ctx = this.context ? this.context() : {};
    // every car of the clip, largest first (detect's cars - the largest alone was a parked car beside the camera, seen
    // from the side, while another car's plate was readable in the same frames); a car only seen cut off by the picture's
    // edge is skipped while there is a whole one. At most PLATE_CARS, until one read is sure.
    let list = cars && cars.length ? cars : [car];
    const whole = list.filter((c) => !c.cut);
    list = (whole.length ? whole : list.slice(0, 1)).slice(0, PLATE_CARS);
    let read = null, used = list[0];
    for (const c of list) {
      const view = still || c.from == null ? {} : { from: c.from, to: c.to };  // (its own view's frames only)
      const r = aggregate(await this.detector.readPlates(file, still ? 0 : c.frame, c.box, view), 4, 10, ctx.country);
      if (!r) continue;  // (no plate found on this car in any frame: the next one)
      if (!read || r.count > read.count || (r.count === read.count && r.conf > read.conf)) { read = r; used = c; }
      if (r.count >= 2 && r.conf >= SURE_PLATE) break;
    }
    car = used;
    if (read) read = { ...read, plate: snapToSaved(read.plate, ctx.saved || [], ctx.aliases || {}) };
    // the colour: a saved car's from its lookup (MotorAPI …) - the picture's colour is light and shadow; a car only seen in
    // the night picture (IR, grey) has none to tell
    const known = read && read.plate ? colourWord((ctx.colours || {})[read.plate]) : null;
    const colour = known || (car.ir ? null
      : this.detector.colourOf ? await this.detector.colourOf(file, still ? 0 : car.frame, car.box).catch(() => null) : null);
    debug(`${still ? "picture" : "clip"} of visit ${v.id}: plate ${read ? `read (${read.count}/${read.of} frames agree)` : "not readable"}${colour ? `, colour ${colour}` : ""}`);
    this.visits.plate(v.id, sn, read ? { ...read, colour } : { plate: null, conf: 0, colour }, clip);
  }

  /**
   * Eufy's name came after the person event (HomeBase 3 often sends it a moment later): the camera's latest visit (if it
   * is recent) learns it too - the faces combine it with the built-in engine's answer.
   */
  _personName(e) {
    if (!e || !e.sn || !this.faces || !this.visits.recent) return;
    const v = this.visits.recent.find((x) => (x.cameras || []).includes(e.sn) && (e.at || this.now()) - (x.end || x.start || 0) < 180e3);
    if (!v) return;
    const people = this.faces.eufy(v.id, e.sn, e.person, e.at || this.now());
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
      if (v && this.faces && e.kind === "person" && e.person !== undefined) { this.visits.people(v.id, this.faces.eufy(v.id, e.sn, e.person, e.at || this.now())); this._place(v.id); }
      const was = this.active.get(e.sn);
      if (was) { this.clearTimer(was.timer); }
      const run = { start: was ? was.start : (e.at || this.now()), visit: v ? v.id : (was && was.visit), timer: null };
      run.timer = this.setTimer(() => this._ended(e.sn), MAX_EVENT_MS);
      this.active.set(e.sn, run);
    } else if (this.active.has(e.sn)) {
      this._ended(e.sn);
    }
  }

  /**
   * After a detection: what the camera's masks took away is told to the visit (Eufy's own flag for it no longer makes the
   * visit - masks.js), and the small far-off detections left are kept for a mask suggestion (checked now and then).
   */
  _masked(visitId, sn, res, at = this.now(), clip = true) {
    if (!res) return;
    const found = !!(res.masked && res.masked.n);
    // (a clip, or a picture with something on it, settles where Eufy's flags until `at` were; an empty picture doesn't)
    if (visitId && this.visits.looked && !res.skipped && (clip || found || Object.keys(res.labels || {}).length)) this.visits.looked(visitId, sn, at);
    if (found) {
      if (visitId && this.visits.masked) this.visits.masked(visitId, res.masked.labels, sn, at);
      debug(`clip on camera …${String(sn).slice(-4)}: ${res.masked.n} detection${res.masked.n === 1 ? "" : "s"} in an ignored area`);
    }
    if (!this.masks) return;
    try {
      if (Array.isArray(res.small) && res.small.length) this.masks.record(sn, visitId || null, res.small);
      this.masks.check({ visits: this.visits.recent || [] });
    } catch (_e) { /* only a suggestion */ }
  }

  /** A doorbell clip's speech: its voices kept with the visit (prints only - the sound is never kept), the time logged. */
  async _voice(v, clip, file) {
    let r = null;
    try { r = await this.detector.voicePrints(file); } catch (_e) { r = null; }
    if (!r) return;
    this.voices.add(v.id, clip.sn, r);
    const clear = r.voices.filter((x) => !x.amb).length;
    console.log(`clip of visit ${v.id}: ${r.speech_s} s speech, ${r.voices.length} voice${r.voices.length === 1 ? "" : "s"}${r.voices.length - clear ? ` (${r.voices.length - clear} unclear)` : ""} - ${r.ms} ms (speech ${r.vad_ms} ms, prints ${r.spk_ms} ms)`);
  }

  /** The voice's help: a "måske"/"sandsynligvis" person whose voice matched becomes sure (🎤) - never alone, never against a face. */
  _voiceLift(visitId) {
    const raw = this.visits.raw ? this.visits.raw(visitId) : null;
    if (!raw || !raw.people || !this.voices.on()) return;
    const list = this.voices.lift(visitId, raw.people, crowdOf(raw));
    if (!list) return;
    console.log(`visit ${visitId}: the voice agreed - a "maybe" made sure (🎤)`);
    this.visits.people(visitId, list);
  }

  /** The visit closed: what its voices may learn (one person, one voice - and the voices seen with the same person). */
  _voiceClosed(visitId) {
    if (!this.voices || this._voiced.has(visitId) || !this.voices.on()) return;
    const raw = this.visits.raw ? this.visits.raw(visitId) : null;
    if (!raw || raw.open) return;
    this._voiced.add(visitId);
    if (this._voiced.size > 200) this._voiced.delete(this._voiced.values().next().value);
    // (sure: a face's name or the owner's - never a guess, never one the voice itself made sure)
    const sure = (raw.people || []).filter((p) => p && p.name && !p.maybe && !p.voice && (FACE_SOURCES.has(p.source) || p.source === "manual")).map((p) => p.name);
    const r = this.voices.closed(visitId, sure, crowdOf(raw));
    if (r.assigned.length) console.log(`visit ${visitId}: a voice heard often with the same person is now theirs`);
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
    if (clip.visit) this._analysing.add(clip.visit);
    try {
      return await this._detectOne(clip, file);
    } finally {
      this._analysing.delete(clip.visit);
      if (clip.visit) this._split(clip.visit);  // (its last clip analysed, the visit closed: two visits in one?)
    }
  }

  /**
   * One came home through the door; well after that (a car with two others) - all within the visit's gap, so one visit.
   * Once the visit is closed and every clip of it is analysed, it is split where the door camera saw someone go in and
   * nothing followed for SPLIT_GAP_S (visits.splitAt): the later clips become a visit of their own, with their faces,
   * names and animals, each counted again. The later part is told first, then the first part (fewer clips now): Home
   * Assistant updates the first one's notification and sends one for the new visit, as for any new visit.
   * -> the new visit's id | null
   */
  _split(visitId) {
    if (!visitId || this._splitting || !this.roles || !this.visits.splitAt) return null;
    const v = this.visits.raw(visitId);
    if (!v || v.open || this._analysing.has(visitId)) return null;
    if (this.queue && [...(this.queue.jobs || []), this.queue.current].some((j) => j && j.visit === visitId)) return null;  // (a clip still to come)
    if ([...this.active.values()].some((r) => r.visit === visitId)) return null;             // (an event still running)
    const cut = this.visits.splitAt(visitId, this.roles() || {});
    if (!cut) return null;
    this._splitting = true;
    let n = null;
    try {
      n = this.visits.split(visitId, cut.clips, cut.at);
      if (!n) return null;
      const before = v.people;
      const ids = cut.clips;
      if (this.faces && this.faces.split) this.faces.split(visitId, n.id, ids, cut.at);
      if (this.animals && this.animals.split) this.animals.split(visitId, n.id, ids, { group: !!n.group });
      // counted across cameras again, each part from its own clips
      const seen = this._seen.get(visitId) || [];
      const later = seen.filter((x) => ids.includes(x.clip));
      this._seen.set(visitId, seen.filter((x) => !later.includes(x)));
      this._seen.set(n.id, later);
      for (const x of [v, n]) {
        const s = this._seen.get(x.id) || [];
        if (s.length) x.crowd = Math.max(x.crowd || 0, countAcross(s));
        this._persons.set(x.id, x.crowd || 0);
      }
      // Eufy's names put on each part's own faces again (nothing taught from it, nothing told yet: _place would tell the
      // first part before the new one - Home Assistant would take back the home of those who moved)
      if (this.faces && this.faces.place) for (const x of [v, n]) this.faces.place(x.id, { persons: x.crowd || 0 });
      // the faces' names on each part's own tracks (the spots moved with the faces)
      if (this.visits.faceSpots) { this.visits.view(v); this.visits.view(n); }
      if (before) {
        // a name given by hand stays on the part whose tracks (or group) carry it, else on the first; the faces' own
        // names come from each part's faces; the clues' "sandsynligvis" stays with the first (its clues were the first's)
        const onNew = new Set([...trackNames(n).values()].flatMap((x) => [...x]));
        const onOld = new Set([...trackNames(v).values()].flatMap((x) => [...x]));
        for (const nm of (n.group && n.group.names) || []) if (nm) onNew.add(nm);
        const manual = before.filter((p) => p && p.name && p.source === "manual");
        const goes = (p) => onNew.has(p.name) && !onOld.has(p.name);
        const faced = (id) => (this.faces ? this.faces.people(id) || [] : []);
        const rest = before.filter((p) => p && p.name && p.source !== "manual" && !FACE_SOURCES.has(p.source) && !String(p.source || "").startsWith("eufy"));
        const oldList = [...manual.filter((p) => !goes(p)), ...faced(visitId), ...rest];
        const newList = [...manual.filter(goes), ...faced(n.id)];
        this.visits.people(visitId, oldList.length ? oldList : before.filter((p) => p && !p.name), { quiet: true });
        if (newList.length || n.crowd) this.visits.people(n.id, newList.length ? newList : [{ name: null, source: "eufy", confidence: 0, maybe: false }], { quiet: true });
      }
      if (this.faces && this.faces.teachable) { v.teachable = !!this.faces.teachable(visitId); n.teachable = !!this.faces.teachable(n.id); }
      // each part's own picture; the whole visit's joined clip is made again from the clips it has now
      if (this.store) {
        if (n.picture_frame) { this._copy(this.store.file(n.picture_frame, "jpg"), this.store.file(n.id, "jpg")); n.picture_ready = true; }
        if (v.picture_frame) this._copy(this.store.file(v.picture_frame, "jpg"), this.store.file(v.id, "jpg"));
        const all = this.store.file(`${visitId}-all`);
        if (all) { try { fs.unlinkSync(all); } catch (_e) { /* never made */ } }
      }
      console.log(`visit ${visitId}: split - ${n.clips.length} later clip${n.clips.length === 1 ? "" : "s"} became visit ${n.id} (${cut.why === "quiet" ? "nothing seen for over a minute before" : "someone went in at the door before"})`);
      this.visits.touch(n.id);
      this.visits.touch(visitId);
    } finally {
      this._splitting = false;
    }
    if (n) this._split(n.id);  // (a third visit later still)
    return n ? n.id : null;
  }

  /**
   * Each followed person's clearest face in the clip: a few of their frames tried (bestface.facePlan), the clearest kept.
   * People coming one after another each get their own. -> {hits: one per person with a face, seen: [{track, t, clear}]
   * (every look, for the group's frame)} | null (can't be tried here: the faces as before)
   */
  async _bestFaces(clip, file, res) {
    const tracks = (res.people || []).filter((t) => t.path && t.path.length);
    if (!tracks.length || !this.store || !this.faces.look || !this.faces.useBuiltin() || !this.detector.frameShots || !this.faces.allowed(clip.sn)) return null;
    const also = (res.crowdFrames || []).slice(0, 3).map((f) => f.frame);
    const plans = tracks.map((t) => facePlan(t, this.detector.faceTries || 5, also));
    const name = (t) => `${clip.id}-t${Math.round(t * 100)}`;
    const fileOf = (t) => this.store.file(name(t), "jpg");
    const made = new Set(await this.detector.frameShots(file, [...new Set(plans.flat().map((p) => p.t))], fileOf));
    const hits = [], seen = [], keep = new Set();
    for (const [i, plan] of plans.entries()) {
      let best = null;
      for (const p of plan) {
        if (!made.has(p.t)) continue;
        const f = await this.faces.look(fileOf(p.t), p.box).catch(() => null);
        const clear = clarity(f) || 0;
        seen.push({ track: i, t: p.t, clear });
        if (f && (!best || clear > best.clear)) best = { p, clear };
        if (clear >= CLEAR) break;
      }
      if (!best) continue;
      keep.add(best.p.t);
      const [y0, x0, y1, x1] = best.p.box;
      hits.push({ label: "person", file: name(best.p.t), frame: best.p.t, box: [...best.p.box], area: (y1 - y0) * (x1 - x0), track: `${clip.id}#${res.people.indexOf(tracks[i])}`, clear: best.clear });
    }
    for (const t of made) if (!keep.has(t)) { try { fs.unlinkSync(fileOf(t)); } catch (_e) { /* gone */ } }
    return { hits: hits.sort((a, b) => b.clear - a.clear), seen, tracks };
  }

  async _detectOne(clip, file) {
    const raw = clip.visit && this.visits.raw ? this.visits.raw(clip.visit) : null;
    // (a camera with a boundary line: each frame placed on the line's picture - boundary.js)
    const align = this.boundaries ? this.boundaries.aligner(clip.sn) : null;
    // (the camera's "Ignorer områder": what falls in one is no detection - masks.js)
    const mask = this.masks ? this.masks.tester(clip.sn) : null;
    const res = await this.detector.detect(file, { pet: !!(raw && (raw.kinds || []).includes("pet")), ...(align ? { align } : {}), ...(mask ? { mask } : {}) });
    this._masked(clip.visit, clip.sn, res, Math.max(clip.end || 0, (clip.rec_start || clip.start || 0) + (clip.seconds || 0) * 1000) || this.now());
    if (this._parkedCar(clip.sn, res, false)) {
      delete res.labels.car;  // (only parked: not on the visit, no plate read)
      if (clip.visit && this.visits.parked) this.visits.parked(clip.visit);
    }
    for (const [label, hit] of Object.entries(res.labels || {})) {
      const out = this.store && this.store.file(`${clip.id}-${label}`, "jpg");
      if (out && await this.detector.saveFrame(file, hit.frame, out)) hit.file = `${clip.id}-${label}`;
    }
    // the persons' feet kept for the page's boundary line (where people really walk, 7 days)
    // (and the moving cars', for a car line; a count line counts the persons' crossings here)
    if (this.boundaries && ((Array.isArray(res.people) && res.people.length) || (Array.isArray(res.cars) && res.cars.length))) {
      try { this.boundaries.record(clip.sn, clip.id, clip.rec_start || clip.start, res.people || [], clip.visit || null, res.cars || []); } catch (_e) { /* only for the page */ }
      try { this.boundaries.check({ visits: this.visits.recent || [] }); } catch (_e) { /* next clip */ }
    }
    const v = clip.visit ? this.visits.detected(clip.visit, clip.sn, res, { id: clip.id, start: clip.rec_start || clip.start }) : null;
    // the clip's best person frame read for a face FIRST, and told at once: the name reaches the phone's notification
    // (updated quietly by its tag) before the plate, the animals, the group frame and the body prints are read - those
    // took seconds more. The crowd frame's faces follow below (the same face again is not counted twice: faces.js).
    const early = !!(v && this.faces && res.labels && res.labels.person && res.labels.person.file);
    if (early) {
      const on = trackOf(res.people, res.labels.person.frame, res.labels.person.box);
      const people = await this.faces.clip(v.id, clip.sn, [{ ...res.labels.person, ...(on >= 0 ? { track: `${clip.id}#${on}` } : {}) }]);
      if (people) this.visits.people(v.id, people);
    }
    if (v && this.plates && res.labels && res.labels.car) await this._plate(v, clip.sn, file, res.labels.car, false, clip.id, res.cars);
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
      const hits = [];  // (the largest frame was read above: early)
      // each person's clearest face first (not the largest picture of them): also those who came one after another
      const clearest = await this._bestFaces(clip, file, res).catch(() => null);
      if (clearest) hits.push(...clearest.hits);
      // the frame for "who is who": of those with everybody in, the one that shows them - and their faces - best
      let crowd = res.persons || [], pets = res.crowdAnimals || [], quality = null;
      if (crowd.length + pets.length >= 2 && crowd.every((p) => p.box)) {
        const faceAt = (p, t) => { const i = clearest ? trackOf(clearest.tracks, t, p.box) : -1; const s = i >= 0 && clearest.seen.find((x) => x.track === i && x.t === t); return s ? s.clear : null; };
        const rate = (f) => frameQuality(f.persons.map((p) => p.box), f.persons.map((p) => faceAt(p, f.frame)));
        quality = rate({ persons: crowd, frame: crowd.length ? crowd[0].frame : 0 });
        for (const f of res.crowdFrames || []) { const q = rate(f); if (q > quality) { quality = q; crowd = f.persons; pets = f.animals; } }
      }
      let crowdFile = null, clipN = crowd.length;
      if (crowd.length && this.store) {
        crowdFile = `${clip.id}-persons`;
        const out = this.store.file(crowdFile, "jpg");
        if (out && await this.detector.saveFrame(file, crowd[0].frame, out)) hits.push(...crowd.filter((h) => !clearest || trackOf(clearest.tracks, h.frame, h.box) < 0).map((h) => ({ ...h, file: crowdFile })));
        else crowdFile = null;
        // body and clothes of everyone in that frame, once: for the coloured frames and for counting across cameras
        const looks = crowdFile && this.reidOn && this.reidOn() && this.detector.reidPrints
          ? await this.detector.reidPrints(this.store.file(crowdFile, "jpg"), crowd.slice(0, 4).map((p) => p.box)).catch(() => null) : null;
        if (crowdFile && crowd.length + pets.length >= 2) await this._group(v, clip.sn, crowdFile, crowd, looks, pets, quality);
        // people coming out one after another (never in one frame together): each followed person's own print, only
        // when the clip has more than one - else the fullest frame says it all
        let n = crowd.length, seenLooks = looks;
        const tracks = res.people || [];
        // (also one track alone: its print tells whether an unnamed walk back later is the named person - visits.trackLooks)
        if (tracks.length && this.reidOn && this.reidOn() && this.detector.reidAt) {
          const prints = await this.detector.reidAt(file, tracks).catch(() => null);
          // Høj: SigLIP2's print of every track (it tells people apart better than OSNet); any of them missing (busy):
          // OSNet's, as on Normal. Across cameras (countAcross) the OSNet prints stay - their thresholds are OSNet's.
          const strong = await this._strongTracks(file, tracks);
          if (this.visits.trackLooks && (strong || prints)) this.visits.trackLooks(v.id, clip.id, clip.sn, tracks, strong || prints, strong ? "strong" : null);
          const p = tracks.length > 1 && (strong || prints) ? clipPeople(tracks, strong || prints, strong ? ONE_CLIP_STRONG : ONE_CLIP) : null;
          if (p && p.n > n) { n = p.n; seenLooks = strong ? (prints ? p.idx.map((i) => prints[i]) : looks) : p.looks; }
        }
        clipN = n;
        this._across(v, clip.sn, n, seenLooks, clip.id);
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
      console.log(`clip of visit ${v.id}: ${Math.max(clipN, hits.length || early ? 1 : 0)} persons, ${fs_.length} faces (${fs_.filter((f) => f.name).length} known)`);
      this._persons.set(v.id, Math.max(this._persons.get(v.id) || 0, clipN, hits.length || early ? 1 : 0, v.crowd || 0));
      if (this._persons.size > 100) this._persons.delete(this._persons.keys().next().value);
      this._place(v.id);
    }
    // no usable face yet, but someone was there (our detection or Eufy's own flag - at night ours often sees nobody):
    // the clip's whole frames searched for a face. Teach buttons only once there is one.
    const someone = v && ((res.labels && res.labels.person) || this._flags(v).includes("person") || v.rang);
    if (v && this.faces && someone && this.faces.fromClip) {
      if (!this.faces.teachable(v.id)) {
        await this.faces.fromClip(v.id, clip.sn, file, clip.id);
        const people = this.faces.people(v.id);
        if (people && people.length) this.visits.people(v.id, people);
      }
      this.visits.teachable(v.id, this.faces.teachable(v.id));
    }
    if (v && res.labels && res.labels.person) await this._clues(v, clip.sn, res.labels.person, { clip: file, body: res.body });
    // "Stemme": a doorbell clip's speech - a weak extra clue (voice.js); its 🎤 lift applied again after every clip
    if (v && this.voices && this.voices.on() && this.isBell(clip.sn) && this.detector.voicePrints) await this._voice(v, clip, file);
    if (v && this.voices) this._voiceLift(v.id);
    const moves = v ? this._carLines(v, clip, res) : [];
    if (v && (res.carFrames || []).some(Boolean)) this._drove(v, clip, res, moves.find((m) => m.dir === "out") || null);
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
    if (this.masks && this.masks.enabledOf(v.picture).length) {
      // ("Ignorer områder": where the person is first - the neighbour's face in his own garden isn't read)
      const key = `${v.id}@${at}`;
      if (this._looking === key) return;  // (the same picture told twice: its look is under way, or done)
      this._looking = key;
      this._detectPicture(raw || v, v.picture, dst, at).then(() => this._faceFromPicture(raw || v, v.picture, dst)).catch(() => {});
      return;
    }
    this._faceFromPicture(raw || v, v.picture, dst);
    this._detectPicture(raw || v, v.picture, dst);
  }

  /** Eufy's own flags that count on the visit (not those only about an ignored area). */
  _flags(v) { return (v && this.visits.kindsOf ? this.visits.kindsOf(v.id) : v && v.kinds) || []; }

  /** The picture shows the same view as the one the areas are drawn on (its shape) - a cut-out says nothing of where. */
  _sameView(sn, file) {
    const ref = this.boundaries && this.boundaries.refFile ? jpegSize(this.boundaries.refFile(sn, "day")) : null, pic = jpegSize(file);
    return !ref || !pic || Math.abs(ref.w / ref.h / (pic.w / pic.h) - 1) < 0.04;
  }

  /**
   * The detection on the visit's own picture too - a car and its plate in Eufy's event picture are found when the HomeBase
   * has no clip. Once per visit; nothing found changes nothing (it never makes a visit a false alarm).
   */
  async _detectPicture(v, sn, file, at = null, tries = 0) {
    // (a camera with ignored areas: every new picture of the visit, so someone who comes after the neighbour is seen)
    const key = v && at ? `${v.id}@${at}` : v && v.id;
    if (!v || !this.detector || !this.detectOn() || this._picDetect.has(key)) return;
    this._picDetect.add(key);
    if (this._picDetect.size > 100) this._picDetect.delete(this._picDetect.values().next().value);
    if (at && !this._sameView(sn, file)) return;
    let res;
    // (Eufy said "pet": the animals looked for harder here too)
    const align = this.boundaries ? this.boundaries.aligner(sn) : null;
    const mask = this.masks ? this.masks.tester(sn) : null;
    try { res = await this.detector.detect(file, { pet: (v.kinds || []).includes("pet"), ...(align ? { align } : {}), ...(mask ? { mask } : {}) }); } catch (_e) { return; }
    if (at && res && res.skipped === "busy" && tries < 8) {
      await new Promise((done) => this.setTimer(done, 500));  // (the notification waits for this look: again in a moment)
      this._picDetect.delete(key);
      return this._detectPicture(v, sn, file, at, tries + 1);
    }
    this._masked(v.id, sn, res, at || this.now(), false);
    if (this._parkedCar(sn, res, true)) {
      delete res.labels.car;
      if (this.visits.parked) this.visits.parked(v.id);
    }
    const labels = Object.keys((res && res.labels) || {});
    debug(`picture of visit ${v.id}: ${labels.length ? labels.join(", ") : "nothing found"}${res && res.skipped ? ` (skipped: ${res.skipped})` : ""}`);
    if (!labels.length) return;
    this.visits.detected(v.id, sn, { ...res, track: null });
    if (this.plates && res.labels.car) await this._plate(v, sn, file, res.labels.car, true, null, res.cars);
  }

  /**
   * A face from the visit's own picture: Eufy's event picture is sharp, the clip often isn't there at all ("no clip on
   * the HomeBase") - a visit with a clear face had no "Who is it?". Only for someone unknown, and only once per visit.
   */
  async _faceFromPicture(v, sn, file) {
    if (!v || !this.faces || !this.faces.fromClip || this._picFace.has(v.id)) return;
    const someone = this._flags(v).includes("person") || v.rang || (v.labels || []).includes("person");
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

  stop() { for (const r of this.active.values()) this.clearTimer(r.timer); if (this.spots && this.spots.stop) this.spots.stop(); }
}

module.exports = { colourWord, Pipeline, MAX_EVENT_MS };
