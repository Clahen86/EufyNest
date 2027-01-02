"use strict";
const fs = require("node:fs");
/**
 * Visits: what all cameras saw close together is one visit. Someone walking round the house - garden, front door, ring - is
 * one visit with the cameras in the order they saw it, not three messages.
 *
 * A visit stays open while events keep coming within `gapMs` (default 90 s) of each other; then it is closed. Each change
 * is told ("visit", open or closed), so Home Assistant can update one notification instead of sending new ones.
 */
const { EventEmitter } = require("node:events");
const { labelsOf, ORDER } = require("./labels");
const { wentIn } = require("./tracks");
const { samePlace } = require("./spots");
const { trackVerdict } = require("./across");
const { BETTER } = require("./bestface");
const geo = require("../ui/boundary-geo");
const { PERSON_KINDS } = require("./lines");

// a person track -> its body print {p, area, sn} (OSNet-AIN, pipeline trackLooks): in memory only, never in visits.json
// (a split moves the track objects, the prints go with them; after a restart: none - an unnamed track is then "unsure")
const LOOKS = new WeakMap();

const BIG_ENOUGH = 0.02;  // a detected thing's box this share of the frame: its frame is a better picture than Eufy's (a person 20 m away on a real clip: 4 %)
// one came home through the door, and well after that a car came with two others - within gapMs of each other, so one
// visit. This long after the door clip where someone went in, with nothing seen in between: a visit of its own (splitAt)
const SPLIT_GAP_S = 25;
// and this long with nothing at all - no clip, no camera event - between one clip's end and the next one's start: two visits
// even without anyone seen going in (a real case: one went to the mailbox and back, 80 s later another left - one visit)
const QUIET_GAP_S = 60;

const makeId = (at, n) => `${new Date(at).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${n}`;
const clipStart = (c) => c.rec_start || c.start || 0;
const clipEnd = (c) => clipStart(c) + (c.seconds || 0) * 1000;

/** The best hit per label over a visit's clips (detected's per-clip record), and the frame that is its picture. */
function bestOf(perClip) {
  const best = {};
  for (const c of perClip) for (const [l, hit] of Object.entries(c.labels || {})) if (!best[l] || hit.area > best[l].area) best[l] = hit;
  return best;
}
const topFrame = (best) => { const l = ORDER.find((x) => best[x] && best[x].area >= BIG_ENOUGH && best[x].file); return l ? best[l].file : null; };

/**
 * Each name once on a visit (it came as "Erik, manual" and "Erik, builtin"): the person's own answer wins, then a sure
 * one over a "maybe", then the more confident. Unknown faces stay, one each.
 */
function dedupePeople(people) {
  const out = [], at = new Map();
  const rank = (p) => (p.source === "manual" ? 3 : p.maybe ? 1 : 2) * 10 + (p.confidence || 0);
  for (const p of people || []) {
    if (!p || !p.name) { out.push(p); continue; }
    if (!at.has(p.name)) { at.set(p.name, out.length); out.push(p); continue; }
    const i = at.get(p.name);
    if (rank(p) > rank(out[i])) out[i] = p;
  }
  return out;
}

/**
 * "Ukendt person" beside names: Eufy's own unknown and the names given since are mostly the same person. Once anybody on
 * the visit has a name, unknowns stay only for the people seen beyond the named ones (the most in one frame, any camera).
 */
/** Eufy's own flags for the visit - without "vehicle" when we saw that the car only stood parked. */
function kindsSeen(v) {
  let k = v.kinds || [];
  const best = bestSeen(v);
  if ((v.parked || v.carFixed) && !best.car) k = k.filter((x) => x !== "vehicle");
  if (v.notAnimal) k = k.filter((x) => x !== "pet");  // ("Ikke et dyr")
  // (what was only in an ignored area - masks.js - and never seen elsewhere: Eufy's own flag for it doesn't count either)
  const gone = maskedKinds(v, best);
  return gone.length ? k.filter((x) => !gone.includes(x)) : k;
}
/**
 * Eufy's flags that were only about an ignored area: looked at and found there, seen nowhere else, and every flag of that
 * kind is from a camera and a time that was looked at - a flag since then, or on another camera, may be someone at the door.
 */
function maskedKinds(v, best = bestSeen(v)) {
  if (!v.masked) return [];
  return (v.kinds || []).filter((x) => {
    const l = MASK_KIND[x];
    if (!l || !v.masked.includes(l) || best[l]) return false;
    const at = (v.maskAt || {})[l];
    if (!at) return true;  // (kept before the looks had a time)
    return (v.events || []).filter((e) => e.kind === x).every((e) => e.at <= Math.max(at[e.sn] || -Infinity, at["*"] || -Infinity) + LOOK_SLACK_MS);
  });
}
const LOOK_SLACK_MS = 2000;
const MASK_KIND = { person: "person", vehicle: "car", pet: "animal" };

/**
 * The visit's clips (and its picture: "pic") whose car is no car of the visit, decided over the whole visit: a clip where
 * every car stood parked, or one that only kept a car standing where another of the visit's clips saw a car parked (on
 * the same camera, the same place) - it was never seen moving. A car that surely moved (its box moved, a car line crossed)
 * always stays, and nothing is hidden on a visit with a car over a car line, a car that drove or Eufy's own "vehicle".
 * -> Set of clip ids ("pic": the picture)
 */
function carsHidden(v) {
  const out = new Set();
  // ("Bilen holdt stille": the owner said every car of it stood parked)
  if (v.carFixed) return new Set([...(v.perClip || []).filter((c) => c.labels && c.labels.car).map((c) => c.clip), ...(v.picCar ? ["pic"] : [])]);
  if ((v.car_moves || []).length || v.drove || (v.kinds || []).includes("vehicle")) return out;
  const recs = [...(v.perClip || []).filter((c) => c.carVerdict).map((c) => ({ id: c.clip, sn: c.sn, cv: c.carVerdict })),
                ...(v.picCar && v.picCar.carVerdict ? [{ id: "pic", sn: v.picCar.sn, cv: v.picCar.carVerdict }] : [])];
  const near = (a, b) => a.space === b.space || (["line", "raw0"].includes(a.space) && ["line", "raw0"].includes(b.space));
  for (const r of recs) {
    const kept = r.cv.kept || [];
    const stays = kept.some((k) => k.why === "moved" || !recs.some((o) => o !== r && o.sn === r.sn &&
      (o.cv.parked || []).some((p) => near(p, k) && samePlace(p.place, k.place, !!(p.cut || k.cut)))));
    if (!stays) out.add(r.id);
  }
  return out;
}

/** The visit's cars (plates read), without those of the clips whose car counts for nothing (carsHidden). */
function carsOf(v) {
  if (!(v.cars || []).length) return [];
  const hidden = carsHidden(v);
  return hidden.size ? v.cars.filter((c) => !hidden.has(c.clip || "pic")) : v.cars;
}

/** The visit's best hits with its car only from clips whose car counts (carsHidden). */
function bestSeen(v) {
  let best = v.best || {};
  if (v.notAnimal && best.animal) { best = { ...best }; delete best.animal; }  // ("Ikke et dyr")
  if (!best.car) return best;
  const hidden = carsHidden(v);
  if (!hidden.size) return best;
  let car = null;
  for (const c of v.perClip || []) if (!hidden.has(c.clip) && c.labels && c.labels.car && (!car || c.labels.car.area > car.area)) car = c.labels.car;
  if (v.picCar && v.picCar.car && !hidden.has("pic") && (!car || v.picCar.car.area > car.area)) car = v.picCar.car;
  const out = { ...best };
  if (car) out.car = car; else delete out.car;
  return out;
}

/**
 * The visit's labels, with the owner's picks in its group: an animal named there makes it an animal visit; when the only
 * "person" was the dog (no person left, nobody named), it is no person visit either.
 */
function labelsSaid(v) {
  const l = labelsOf(bestSeen(v), kindsSeen(v));
  const g = v.group;
  if (!g || !g.as) return l;
  const out = new Set(l);
  if (g.boxes.some((_b, i) => kindAt(g, i) === "animal" && g.names[i])) out.add("animal");
  if (g.boxes.some((_b, i) => kindAt(g, i) === "person" && g.names[i])) out.add("person");
  else if (groupDelta(v) < 0 && crowdOf(v) === 0 && !(v.people || []).some((p) => p && p.name)) out.delete("person");
  return ORDER.filter((x) => out.has(x));
}

const r4 = (x) => Math.round(x * 1e4) / 1e4;
const EDGE = 0.02;  // a box this close to the picture's border is cut off there (the person walks in or out of the picture)
const atEdge = (b) => b[0] < EDGE || b[1] < EDGE || b[2] > 1 - EDGE || b[3] > 1 - EDGE;
function boxIou(a, b) {
  const iy = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])), ix = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - iy * ix;
  return u > 0 ? (iy * ix) / u : 0;
}

/**
 * The visit's person tracks as told to Home Assistant: per clip and track, the size and centre (and feet: the box's bottom)
 * per frame, whether the box touches the picture's border per frame, the clock times it was first and last seen, and the
 * name of the face found on it (the face's person box is one of the track's boxes: same clip, same second, overlapping).
 * A name once tied stays on the track (the faces are in memory only - after a restart the visit keeps it).
 */
function personTracksView(v, spots, bounds = null) {
  const out = [];
  for (const c of v.ptracks || []) {
    const line = bounds && bounds.get ? bounds.get(c.sn) : null;
    // (Grænser 2.0: the camera's other person lines - alert, kids, count - each crossing told per track)
    const others = bounds && bounds.linesOf ? bounds.linesOf(c.sn, PERSON_KINDS) : [];
    const ptz = !!(others.length && bounds.ptzOf && bounds.ptzOf(c.sn));
    for (const t of c.tracks) {
      const hit = (spots || []).find((s) => s.file && s.file.startsWith(`${c.clip}-`) &&
        t.path.some((p) => Math.abs(p.t - s.t) < 0.13 && boxIou(p.box, s.box) > 0.5));
      if (hit) t.name = hit.name;
      const p = t.path, at = (x) => Math.round(c.start + x * 1000);
      out.push({ sn: c.sn, clip: c.clip, name: t.name || null, first: at(p[0].t), last: at(p[p.length - 1].t),
                 t: p.map((x) => x.t), areas: p.map((x) => r4((x.box[2] - x.box[0]) * (x.box[3] - x.box[1]))),
                 centers: p.map((x) => [r4((x.box[1] + x.box[3]) / 2), r4((x.box[0] + x.box[2]) / 2)]),
                 bottoms: p.map((x) => r4(x.box[2])), edges: p.map((x) => atEdge(x.box)),
                 edge_start: atEdge(p[0].box), edge_end: atEdge(p[p.length - 1].box), ...boundaryOf(line, p, at),
                 ...linesOf(others, ptz, p, at, v.lineFixes), _src: t });
    }
  }
  // an unnamed track against each named person's own tracks (body and clothes, across.js trackVerdict): "same" for one
  // name only -> like: that name (the name itself stays unset - it was no face); presence.py reads reid per name
  const byName = new Map();
  for (const x of out) if (x.name && LOOKS.has(x._src)) byName.set(x.name, [...(byName.get(x.name) || []), LOOKS.get(x._src)]);
  for (const x of out) {
    const src = x._src;
    delete x._src;
    if (x.name || !byName.size) continue;
    const look = LOOKS.get(src) || null;
    x.reid = [...byName].map(([name, named]) => ({ name, ...trackVerdict(look, named) }));
    const same = x.reid.filter((r) => r.verdict === "same");
    if (same.length === 1) x.like = same[0].name;
  }
  return out.sort((a, b) => a.first - b.first);
}

/**
 * A track against its camera's boundary line (boundary.js): bounded - the line could be used on at least two of its frames
 * (a camera that turns: only frames matched surely, never a track from before the line could be placed); crossed - the
 * last time its feet crossed the line ({dir: "out"|"in", at}), with every crossing and the feet (the visit's small drawing).
 */
function boundaryOf(line, p, at) {
  if (!line) return {};
  if (line.ptz && !p.some((x) => x.off !== undefined)) return { bounded: false };
  const feet = geo.feetOf(p, line);
  if (feet.filter(Boolean).length < 2) return { bounded: false };
  const cr = geo.crossings(feet, line).map((c) => ({ dir: c.dir, at: at(p[c.i].t) }));
  if (!cr.length) return { bounded: true };
  return { bounded: true, crossed: cr[cr.length - 1], crossings: cr, feet: feet.map((f) => (f ? [Math.round(f[0] * 1e3) / 1e3, Math.round(f[1] * 1e3) / 1e3] : null)) };
}

/**
 * A track against the camera's other person lines (alert, kids, count): lines - every crossing [{id, kind, dir, at}] in
 * time order (none: left out). Home Assistant notifies from these (lines.py); presence never reads them.
 */
function linesOf(others, ptz, p, at, fixes = null) {
  if (!others.length || (ptz && !p.some((x) => x.off !== undefined))) return {};
  const out = [];
  // (a crossing the owner said was wrong - "Forkert" on its notification: none)
  const wrong = (id, t) => (fixes || []).some((f) => f.line === id && Math.abs(f.at - t) < 1500);
  for (const l of others) {
    const feet = geo.feetOf(p, l);
    if (feet.filter(Boolean).length < 2) continue;
    for (const c of geo.crossings(feet, l)) { const t = at(p[c.i].t); if (!wrong(l.id, t)) out.push({ id: l.id, kind: l.kind, dir: c.dir, at: t }); }
  }
  return out.length ? { lines: out.sort((a, b) => a.at - b.at) } : {};
}

/**
 * A group's box: a person or an animal - what the owner picked for it ("Rex" for the red one: an animal), else what the
 * detection saw. Groups saved before 0.26 have no kinds: all persons.
 */
function kindAt(g, i) {
  return (g && g.as && g.as[i]) || (g && g.kinds && g.kinds[i]) || "person";
}

/** How the owner's picks change the count of persons: a "person" that was the dog -1, an "animal" that was a child +1. */
function groupDelta(v) {
  const g = v && v.group;
  if (!g || !g.as) return 0;
  let d = 0;
  g.boxes.forEach((_b, i) => {
    const seen = (g.kinds && g.kinds[i]) || "person", said = g.as[i];
    if (said && said !== seen) d += said === "person" ? 1 : -1;
  });
  return d;
}

/** The persons of a visit: the most seen at once, with the owner's picks in its group (the dog taken out). */
function crowdOf(v) {
  return Math.max(0, ((v && v.crowd) || 0) + groupDelta(v));
}

const FACE_SOURCES = new Set(["builtin", "compreface", "builtin+compreface"]);

/** The names a visit's person tracks carry (from their faces) - per clip: {clip -> Set(name)}. */
function trackNames(v) {
  const out = new Map();
  for (const c of (v && v.ptracks) || []) for (const t of c.tracks || []) if (t.name) out.set(c.clip, (out.get(c.clip) || new Set()).add(t.name));
  return out;
}

/**
 * How many persons the visit's names may cover: the most seen at once, or more when people came one after another - each
 * sure face on a track of its own (Anna alone in the first clip, two others in a later one: 3, not 2). Names the owner
 * gave count too. Eufy's names and guesses don't (Eufy's "Bo" beside a face matched "Anna" is one person).
 */
function roomFor(v, people, crowd) {
  const onTracks = new Set([...trackNames(v).values()].flatMap((x) => [...x]));
  const sure = new Set((people || []).filter((p) => p && p.name && !p.maybe &&
    (p.source === "manual" || (FACE_SOURCES.has(p.source) && onTracks.has(p.name)))).map((p) => p.name));
  return Math.max(crowd, sure.size);
}

function trimUnknown(people, crowd) {
  if (!Array.isArray(people)) return people;
  const named = people.filter((p) => p && p.name).length;
  if (!named) return people;
  let room = Math.max(0, (crowd || 0) - named);
  return people.filter((p) => (p && p.name) || room-- > 0);
}

class Visits extends EventEmitter {
  constructor({ gapMs = 90e3, keep = 30, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, info = () => ({}), file = null } = {}) {
    super();
    this.gapMs = gapMs;
    this.keep = keep;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.info = info;  // sn -> {name, doorbell, snapshot_at}: for the order of names and the best picture
    this.open = null;
    this.recent = [];  // the last `keep` visits, newest first
    this.timer = null;
    this.n = 0;
    // the last visits kept in /data: after a restart (an update) the timeline is still there, and a visit without a clip
    // can be checked again
    this.file = file;
    if (file) {
      try {
        const saved = JSON.parse(fs.readFileSync(file, "utf8"));
        if (Array.isArray(saved)) this.recent = saved.filter((v) => v && v.id).slice(0, keep).map((v) => ({ ...v, open: false }));
        this.n = this.recent.length;
      } catch (_e) { /* first start */ }
      this.on("visit", () => this._saveSoon());
    }
  }

  _saveSoon() {
    if (this._saveT) return;
    this._saveT = setTimeout(() => {
      this._saveT = null;
      // (an unknown plate's text never goes to disk: only saved cars' plates are kept in the file)
      const keep = this.keepPlate || (() => false);
      const out = this.recent.map((v) => ({ ...v, cars: (v.cars || []).map((c) => (c.plate && !keep(c.plate) ? { ...c, plate: null, read: true } : c)) }));
      try { fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(out)); fs.renameSync(`${this.file}.tmp`, this.file); } catch (_e) { /* next time */ }
    }, 1000);
    if (this._saveT.unref) this._saveT.unref();
  }

  /** An event from a camera: {sn, kind, state, at}. Only starts (state true) make or extend a visit. */
  event(e) {
    if (!e || !e.state) return null;
    const at = e.at || this.now();
    let v = this.open;
    if (!v || at - v.last > this.gapMs) {
      if (v) this._close();
      this.n += 1;
      v = { id: makeId(at, this.n), start: at, end: at, last: at,
            cameras: [], kinds: [], rang: false, picture: null, clips: [], open: true, best: {}, detected: 0, picture_frame: null,
            detect_ms: 0, people: null, personHits: [], tracks: [], cars: [], events: [], perClip: [] };
      this.open = v;
      this.recent.unshift(v);
      this.recent.length = Math.min(this.recent.length, this.keep);
    }
    v.last = at;
    v.end = Math.max(v.end, at);
    // (each start with its time: a visit split afterwards knows which camera, ring and kind came when - split)
    if (v.events) { v.events.push({ sn: e.sn, kind: e.kind, at }); if (v.events.length > 60) v.events.splice(0, v.events.length - 60); }
    if (!v.cameras.includes(e.sn)) v.cameras.push(e.sn);
    if (!v.kinds.includes(e.kind)) v.kinds.push(e.kind);
    if (e.kind === "ring") v.rang = true;
    v.picture = this._best(v);
    if (this.timer) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => this._close(), this.gapMs);
    this.emit("visit", this.view(v));
    return v;
  }

  /** The best picture of the visit: a doorbell's (closest to the face), else the camera with the newest picture. */
  _best(v) {
    const bell = v.cameras.find((sn) => (this.info(sn) || {}).doorbell);
    if (bell) return bell;
    return [...v.cameras].sort((a, b) => ((this.info(b) || {}).snapshot_at || 0) - ((this.info(a) || {}).snapshot_at || 0))[0];
  }

  /**
   * The body prints of one clip's person tracks (pipeline: OSNet-AIN, reidAt on detect's `people`): kept beside the visit's
   * tracks in memory, for telling whether an unnamed track is a named person (personTracksView). `people`/`prints`: the
   * detection's tracks and a print each (null: none).
   */
  trackLooks(visitId, clipId, sn, people, prints, model = null) {
    const v = this.recent.find((x) => x.id === visitId);
    const c = v && (v.ptracks || []).find((x) => x.clip === clipId);
    if (!c || !Array.isArray(prints)) return false;
    const kept = (people || []).map((t, i) => ({ t, p: prints[i] })).filter((x) => x.t && x.t.path && x.t.path.length > 1);
    // (model "strong": SigLIP2's prints, Høj - never held against OSNet's; ir: the track in a night picture)
    kept.forEach((x, k) => { if (c.tracks[k] && Array.isArray(x.p) && x.p.length) LOOKS.set(c.tracks[k], { p: x.p, area: x.t.area, sn, cut: !!(x.t.box && atEdge(x.t.box)),
                                                                                                    ...(model ? { model } : {}), ...(x.t.ir ? { ir: true } : {}) }); });
    return true;
  }

  /** A clip fetched for one of the visit's cameras. */
  clip(visitId, clip) {
    const v = this.recent.find((x) => x.id === visitId);
    if (!v) return;
    v.clips.push(clip);
    this.emit("visit", this.view(v));
  }

  /**
   * The detection on one of the visit's clips: its labels and best frame per label ({label: {score, area, frame, file}}).
   * The largest box per label wins over the visit's clips; a big enough one's frame becomes the visit's picture.
   */
  detected(visitId, sn, result, clip = null) {
    const v = this.recent.find((x) => x.id === visitId);
    if (!v) return null;
    v.detected += 1;
    // each person followed through the clip (tracks.personTracks): where and when, for home/away per person (presence.py).
    // `clip`: {id, start} - start is when the recording began, so the seconds become clock times across cameras
    if (clip && Array.isArray(result.people) && result.people.some((t) => t.path && t.path.length > 1)) {
      v.ptracks = (v.ptracks || []).filter((c) => c.clip !== clip.id);
      v.ptracks.push({ sn, clip: clip.id, start: clip.start || v.start,
                       // (off: the view's shift on that frame, a camera with a boundary line - boundary.js)
                       tracks: result.people.filter((t) => t.path && t.path.length > 1).map((t) => ({ path: t.path.map((p) => ({ t: p.t, box: p.box.map(r4),
                                                                                                                  ...(p.off !== undefined ? { off: p.off } : {}) })) })) });
      v.ptracks = v.ptracks.slice(-8);
    }
    v.detect_ms += result.ms || 0;
    // what each clip gave on its own (its best hit per label, its persons): a visit split afterwards counts each part again
    if (clip && v.perClip) {
      v.perClip = v.perClip.filter((c) => c.clip !== clip.id);
      v.perClip.push({ clip: clip.id, sn, ms: result.ms || 0, persons: Array.isArray(result.persons) ? result.persons.length : 0,
                       labels: Object.fromEntries(Object.entries(result.labels || {}).map(([l, h]) => [l, { ...h, sn }])),
                       // (what the clip's cars were taken for - kept or parked, where: the visit decides over all its clips)
                       ...(result.carVerdict ? { carVerdict: result.carVerdict } : {}) });
    }
    // (the visit's own picture: its car and verdict, the same way)
    if (!clip && result.carVerdict) v.picCar = { sn, carVerdict: result.carVerdict, car: result.labels && result.labels.car ? { ...result.labels.car, sn } : null };
    if (result.labels && result.labels.person && result.labels.person.file) v.personHits.push({ ...result.labels.person, sn });
    if (Array.isArray(result.track) && result.track.some((a) => a)) v.tracks.push({ sn, areas: result.track, clip: clip ? clip.id : null });
    // the most people in one frame, on any camera: two cameras seeing the same person are one person, not two (different
    // people on different cameras: crowdAcross, from their body and clothes)
    if (Array.isArray(result.persons)) v.crowd = Math.max(v.crowd || 0, result.persons.length);
    for (const [label, hit] of Object.entries(result.labels || {})) {
      const was = v.best[label];
      if (!was || hit.area > was.area) v.best[label] = { ...hit, sn };
    }
    const top = ORDER.find((l) => v.best[l] && v.best[l].area >= BIG_ENOUGH && v.best[l].file);
    v.picture_frame = top ? v.best[top].file : v.picture_frame;
    if (top) v.picture_at = this.now();
    this.emit("visit", this.view(v));
    return v;
  }

  /** The people of the visit counted across its cameras (pipeline._across): never fewer than seen at once on one. */
  crowdAcross(visitId, n) {
    const v = this.raw(visitId);
    if (!v || !(n > (v.crowd || 0))) return;
    v.crowd = n;
    this.emit("visit", this.view(v));
  }

  /** Who it was (faces on): [{name|null, source, confidence, maybe}]. */
  /** Its clips and picture were deleted (one visit, or all with no id): gone from the timeline's clips, said as such. */
  clipsDeleted(visitId = null) {
    for (const v of this.recent) {
      if (visitId && v.id !== visitId) continue;
      if (!v.clips.length && !v.picture_ready && !v.picture_frame) continue;
      v.clips = [];
      v.picture_ready = false;
      v.picture_frame = null;
      v.teachable = false;
      v.deleted = true;
      this.emit("visit", this.view(v));
    }
  }

  /** A visit deleted by the owner (its clip deleted): gone from the visits altogether - names, picture, the day. */
  remove(visitId) {
    const i = this.recent.findIndex((x) => x.id === visitId);
    if (i < 0) return false;
    this.recent.splice(i, 1);
    this.emit("gone", visitId);
    if (this.file) this._saveSoon();
    return true;
  }

  /** A visit's car corrected on the page (the plate read wrong): the right plate, and its saved name when it is one. */
  setCarPlate(visitId, index, plate, name = null) {
    const v = this.recent.find((x) => x.id === visitId);
    if (!v || !v.cars || !v.cars[index]) return false;
    v.cars[index] = { ...v.cars[index], plate, name: name || null, conf: 1, corrected: true };
    this.emit("visit", this.view(v));
    return true;
  }

  /**
   * A correction on this visit (corrections.js): what the automatic answer was before the owner's name - kept with the
   * visit (its last 10; in visits.json), {at, how, kind, was, src, score, maybe, to}.
   */
  noteFix(visitId, e) {
    const v = this.recent.find((x) => x.id === visitId);
    if (!v || !e) return false;
    const { visit: _v, ...fix } = e;
    v.fixes = [...(v.fixes || []), fix].slice(-10);
    if (this.file) this._saveSoon();
    return true;
  }

  /** Whether the visit has a usable face (a crop with a print): only then are "It's …" buttons offered. */
  teachable(visitId, yes) {
    const v = this.recent.find((x) => x.id === visitId);
    if (!v || v.teachable === !!yes) return;
    v.teachable = !!yes;
    this.emit("visit", this.view(v));
  }

  people(visitId, people, { added = false, quiet = false } = {}) {
    const v = this.recent.find((x) => x.id === visitId);
    if (!v || !people) return;
    const crowd = crowdOf(v);
    v.people = trimUnknown(dedupePeople(people), crowd);
    if (this.faceSpots) personTracksView(v, this.faceSpots(v.id));  // (ties the faces' names to their tracks first)
    const room = roomFor(v, v.people, crowd);
    // never more people than were seen at once (the most in one frame, any camera): Eufy's "Bo" beside a face
    // matched as "Anna" made one person two. The surest stay (a person's own answer, then sure, then a guess); a
    // name the owner adds by hand is always kept.
    if (!added && crowd === 0 && groupDelta(v) < 0) {
      v.people = v.people.filter((p) => p && p.name);  // (the only "person" was the dog: no unknown person left)
    } else if (!added && crowd > 0 && v.people.length > room) {
      const rank = (p) => (!p || !p.name ? 0 : (p.source === "manual" ? 3 : p.maybe ? 1 : 2) * 10 + (p.confidence || 0));
      const keep = new Set(v.people.map((p, i) => [rank(p), -i]).sort((a, b) => b[0] - a[0] || b[1] - a[1]).slice(0, room).map(([, i]) => -i));
      v.people = v.people.filter((_p, i) => keep.has(i));
    }
    // who drove follows the names: "Ikke Bo?" -> Anna gave "Bo kørte" before
    if (v.drove) {
      const sure = [...new Set(v.people.filter((p) => p && p.name && !p.maybe).map((p) => p.name))];
      const guess = [...new Set(v.people.filter((p) => p && p.name && p.maybe).map((p) => p.name))];
      if (sure.length) v.drove = { ...v.drove, names: sure.slice(0, 3), maybe: false };
      else if (guess.length) v.drove = { ...v.drove, names: guess.slice(0, 3), maybe: true };
    }
    if (!quiet) this.emit("visit", this.view(v));
  }

  /**
   * Several persons in one frame, each in its own coloured frame (detect.markFrame) - and the animals in that frame too:
   * {file, marked, sn, boxes, kinds ("person" | "animal" per box, persons first), hists, looks (persons), aprints, crops
   * (animals: their DINOv2 print and crop, animals.js)}. The frame with the most persons wins (then the most boxes); names
   * already given to it stay. -> true when it was kept.
   */
  group(visitId, g) {
    const v = this.raw(visitId);
    if (!v || !g || !Array.isArray(g.boxes) || g.boxes.length < 2) return false;
    const kinds = g.boxes.map((_b, i) => ((g.kinds || [])[i] === "animal" ? "animal" : "person"));
    if (!kinds.includes("person")) return false;
    if (v.group) {
      const persons = (x) => x.boxes.filter((_b, i) => ((x.kinds || [])[i] || "person") === "person").length;
      const was = persons(v.group), now = kinds.filter((k) => k === "person").length;
      // (as many: another camera's frame that shows them clearly better - bestface.js - unless one has been named already:
      // the names follow the boxes' order)
      const better = was === now && v.group.boxes.length === g.boxes.length && !(v.group.names || []).some(Boolean) && (g.q || 0) > BETTER * (v.group.q || 0) && v.group.q != null;
      if (!better && (was > now || (was === now && v.group.boxes.length >= g.boxes.length))) return false;
    }
    const names = (v.group && v.group.names) || [], as = (v.group && v.group.as) || [];
    const n = g.boxes.length, cut = (a) => (a || []).slice(0, n);
    v.group = { file: g.file, marked: g.marked, sn: g.sn, ...(g.q != null ? { q: g.q } : {}), boxes: g.boxes.map((b) => [...b]), kinds, hists: cut(g.hists),
                looks: cut(g.looks), looksModel: (g.looks || []).length ? g.looksModel || null : null,
                aprints: cut(g.aprints), crops: cut(g.crops), species: cut(g.species),
                names: g.boxes.map((_b, i) => names[i] || null), as: g.boxes.map((_b, i) => (names[i] && as[i]) || null) };
    if (this.file) this._saveSoon();
    this.emit("visit", this.view(v));
    return true;
  }

  /**
   * A name for one box of the group (the red one, the blue one …): a person of the household, or one of its animals
   * (kind "animal": that box is no person - out of the visit's people and its count of persons). The same name on another
   * box moves here; no name ("") takes the pick back. -> the next person without a name (its number), or null.
   */
  nameInGroup(visitId, index, name, { kind = "person" } = {}) {
    const v = this.raw(visitId);
    const g = v && v.group;
    name = String(name || "").trim().slice(0, 60);
    kind = kind === "animal" ? "animal" : "person";
    if (!g || !(index >= 0 && index < g.boxes.length)) return null;
    const was = g.names[index];
    if (!g.as) g.as = g.boxes.map(() => null);
    const moved = g.names.map((n, i) => i !== index && !!name && n === name);
    g.names = g.names.map((n, i) => (i === index ? name || null : moved[i] ? null : n));
    g.as = g.as.map((a, i) => (i === index ? (name ? kind : null) : moved[i] ? null : a));
    // the visit's names: the group's persons, then the rest as they were (a name taken back off this box goes; an animal's
    // name never is a person)
    const all = new Set(g.names.filter(Boolean));
    const mine = g.names.filter((n, i) => n && kindAt(g, i) === "person");
    // (an animal picked or a pick undone: the unknown persons stay too - as many as there are persons left, people() trims)
    const keepUnknown = !name || kind === "animal";
    // (a face's name on a track of the group's own clip was one of the boxes just named - the owner's pick replaces it)
    if (this.faceSpots) personTracksView(v, this.faceSpots(v.id));
    const inFrame = trackNames(v).get(String(g.file || "").replace(/-persons$/, "")) || new Set();
    const rest = (v.people || []).filter((p) => p && (p.name ? !all.has(p.name) && p.name !== was && !(p.maybe && p.source === "hints")
      && !(FACE_SOURCES.has(p.source) && inFrame.has(p.name)) : keepUnknown));
    this.people(visitId, [...mine.map((n) => ({ name: n, source: "manual", confidence: 1, maybe: false })), ...rest]);
    if (this.file) this._saveSoon();
    const next = g.names.findIndex((n, i) => !n && kindAt(g, i) === "person");
    return next >= 0 ? next : null;
  }

  /** A plate read on one of the visit's clips: {plate, conf}. The same plate again: the surer read stays. (Memory only.) */
  plate(visitId, sn, read, clip = null) {
    const v = this.recent.find((x) => x.id === visitId);
    if (!v || !read) return;
    if (!read.plate) {
      // a car whose plate couldn't be read: kept as "a car, plate unknown" with its colour - once, and not beside a read one
      if (v.cars.some((c) => c.plate) || v.cars.some((c) => !c.plate)) return;
      v.cars.push({ plate: null, conf: 0, sn, colour: read.colour || null, clip });
      this.emit("visit", this.view(v));
      return;
    }
    v.cars = v.cars.filter((c) => c.plate);  // (a read replaces the unknown one)
    const was = v.cars.find((c) => c.plate === read.plate);
    if (was) { was.conf = Math.max(was.conf, read.conf); if (read.colour) was.colour = read.colour; } else v.cars.push({ plate: read.plate, conf: read.conf, sn, colour: read.colour || null, clip });
    this.emit("visit", this.view(v));
  }

  raw(visitId) { return this.recent.find((x) => x.id === visitId) || null; }

  /**
   * Where a closed visit is two: the first clip that starts more than SPLIT_GAP_S after the end of a door camera's clip
   * where a person went in (their track came towards it and ended at the picture's border or its bottom - tracks.wentIn),
   * with no clip of the visit still running then - or, without anyone going in, the first clip after more than QUIET_GAP_S
   * with nothing at all (no clip running, no camera event). Only when every clip is analysed. `roles`: sn -> door | ...
   * -> {at, clips: [the ids from there on], why: "went_in" | "quiet"} | null
   */
  splitAt(visitId, roles = {}) {
    const v = this.raw(visitId);
    if (!v || v.open || !Array.isArray(v.events) || !Array.isArray(v.perClip) || (v.clips || []).length < 2) return null;
    if (!v.clips.every((c) => v.perClip.some((p) => p.clip === c.id))) return null;  // (a clip not analysed yet)
    const clips = [...v.clips].sort((a, b) => clipStart(a) - clipStart(b));
    let went = false, until = 0;
    for (const [i, c] of clips.entries()) {
      const cut = () => ({ at: Math.min(...clips.slice(i).map((x) => x.start || clipStart(x))), clips: clips.slice(i).map((x) => x.id) });
      if (went && clipStart(c) - until > SPLIT_GAP_S * 1000) return { ...cut(), why: "went_in" };
      // (an event of a camera in the gap without a clip of its own: something was seen there - no quiet gap)
      const seen = Math.max(until, ...v.events.map((e) => e.at).filter((at) => at < clipStart(c)));
      if (i > 0 && clipStart(c) - seen > QUIET_GAP_S * 1000) return { ...cut(), why: "quiet" };
      until = Math.max(until, clipEnd(c));
      const pt = (v.ptracks || []).find((p) => p.clip === c.id);
      if (roles[c.sn] === "door" && pt && pt.tracks.some((t) => wentIn(t.path))) went = true;
    }
    return null;
  }

  /**
   * The visit's clips from `ids` on become a visit of their own (splitAt): what was seen on those clips goes with them -
   * persons and labels, person tracks, cars, the group when its frame is one of theirs, who drove; Eufy's events from `at`
   * on. Both counted again from what they have. Told to no one yet (the pipeline moves the faces and names, then tells
   * both). -> the new visit (raw) | null
   */
  split(visitId, ids, at) {
    const v = this.raw(visitId);
    const move = new Set(ids || []);
    if (!v || v.open || !v.clips.some((c) => move.has(c.id)) || v.clips.every((c) => move.has(c.id))) return null;
    const mine = (f) => !!f && [...move].some((id) => String(f).startsWith(`${id}-`));  // a file made from a moved clip
    const part = (list, test) => [(list || []).filter((x) => !test(x)), (list || []).filter(test)];
    this.n += 1;
    const n = { id: makeId(at, this.n), start: at, end: at, last: at, cameras: [], kinds: [], rang: false, picture: null, clips: [],
                open: false, best: {}, detected: 0, picture_frame: null, detect_ms: 0, people: null, personHits: [], tracks: [], cars: [],
                events: [], perClip: [], parked: v.parked, ...(v.masked ? { masked: [...v.masked] } : {}),
                ...(v.maskAt ? { maskAt: JSON.parse(JSON.stringify(v.maskAt)) } : {}), ...(v.looked ? { looked: { ...v.looked } } : {}) };
    [v.clips, n.clips] = part(v.clips, (c) => move.has(c.id));
    [v.events, n.events] = part(v.events, (e) => e.at >= at);
    [v.perClip, n.perClip] = part(v.perClip, (c) => move.has(c.clip));
    [v.ptracks, n.ptracks] = part(v.ptracks, (c) => move.has(c.clip));
    [v.personHits, n.personHits] = part(v.personHits, (h) => mine(h.file));
    [v.tracks, n.tracks] = part(v.tracks, (t) => move.has(t.clip));
    [v.cars, n.cars] = part(v.cars, (c) => move.has(c.clip));
    if (v.group && mine(v.group.file)) { n.group = v.group; delete v.group; }
    if (v.drove && (v.drove.at || 0) >= at) { n.drove = v.drove; delete v.drove; }
    const moved = n.perClip.length;
    n.detected = moved;
    v.detected = Math.max(0, (v.detected || 0) - moved);
    n.detect_ms = n.perClip.reduce((s, c) => s + (c.ms || 0), 0);
    v.detect_ms = Math.max(0, (v.detect_ms || 0) - n.detect_ms);
    for (const x of [v, n]) {
      // cameras, kinds and the ring from each part's own events (and clips); the most persons at once on its own clips
      x.cameras = [...new Set([...x.events.map((e) => e.sn), ...x.clips.map((c) => c.sn)])];
      x.kinds = [...new Set(x.events.map((e) => e.kind))];
      x.rang = x.events.some((e) => e.kind === "ring");
      x.end = Math.max(x.start, ...x.events.map((e) => e.at));
      x.last = x.end;
      x.crowd = Math.max(0, ...x.perClip.map((c) => c.persons || 0));
      x.picture = this._best(x);
    }
    // the first part's best hits: those still on its own clips (or from its picture), else the best of its clips
    const left = bestOf(v.perClip);
    for (const [l, hit] of Object.entries(v.best || {})) if (!mine(hit.file) && !left[l]) left[l] = hit;
    for (const [l, hit] of Object.entries(v.best || {})) if (!mine(hit.file) && left[l] && hit.area >= left[l].area) left[l] = hit;
    v.best = left;
    n.best = bestOf(n.perClip);
    if (mine(v.picture_frame)) v.picture_frame = topFrame(v.best);
    n.picture_frame = topFrame(n.best);
    if (n.picture_frame) n.picture_at = this.now();
    const i = this.recent.indexOf(v);
    this.recent.splice(i, 0, n);  // (newest first: the later part just before)
    this.recent.length = Math.min(this.recent.length, this.keep);
    return n;
  }

  /** Eufy's own flags for the visit that count (not those only about an ignored area). */
  kindsOf(visitId) {
    const v = this.raw(visitId), gone = v ? maskedKinds(v) : [];
    return v ? v.kinds.filter((k) => !gone.includes(k)) : [];
  }

  /** A camera with ignored areas was looked at (a clip, or a picture where something was found), up to `at`. */
  looked(visitId, sn, at) {
    const v = this.raw(visitId);
    if (!v) return;
    v.looked = { ...(v.looked || {}), [sn]: Math.max((v.looked || {})[sn] || 0, at || this.now()) };
  }

  /**
   * Is it still unknown where the one Eufy flagged is - on a camera with ignored areas, and nothing seen by us yet?
   * false | "first" | "again" (after something in the area was already put aside on this visit)
   */
  _maskWait(v) {
    if (!this.hasMask || v.rang || Object.keys(bestSeen(v)).length) return false;
    const open = (v.events || []).some((e) => MASK_KIND[e.kind] && this.hasMask(e.sn) && e.at > ((v.looked || {})[e.sn] || -Infinity) + LOOK_SLACK_MS);
    return open ? (v.masked ? "again" : "first") : false;
  }

  /** Detections of these labels fell in an ignored area (masks.js): Eufy's own flag for them alone makes no visit.
   *  `sn`, `at`: the camera, and the time the look covers (its flags until then). */
  masked(visitId, labels, sn = "*", at = this.now()) {
    const v = this.raw(visitId);
    if (!v || !Array.isArray(labels) || !labels.length) return;
    v.masked = [...new Set([...(v.masked || []), ...labels])];
    v.maskAt = v.maskAt || {};
    for (const l of labels) v.maskAt[l] = { ...(v.maskAt[l] || {}), [sn]: Math.max((v.maskAt[l] || {})[sn] || 0, at) };
    this.emit("visit", this.view(v));
  }

  /** Only a parked car was seen (pipeline._parkedCar): Eufy's own "vehicle" flag doesn't make it a car visit either. */
  parked(visitId) {
    const v = this.raw(visitId);
    if (v) v.parked = true;
  }

  /**
   * A car crossed a car line (Grænser): {line, name, dir "out" (kørte) | "in" (kom hjem), at, clip, plate} - once per line
   * and clip (the last crossing of the clip wins).
   */
  carMove(visitId, m) {
    const v = this.raw(visitId);
    if (!v) return;
    v.car_moves = (v.car_moves || []).filter((x) => !(x.line === m.line && x.clip === m.clip));
    v.car_moves.push({ line: m.line, name: m.name || "", dir: m.dir === "out" ? "out" : "in", at: m.at || v.start, clip: m.clip || null, plate: m.plate || null });
    v.car_moves = v.car_moves.slice(-6);
    this.emit("visit", this.view(v));
  }

  /** A saved car left during the visit, and who drove it: {plate, names, maybe, at}. */
  drove(visitId, d) {
    const v = this.raw(visitId);
    if (!v || !d || !d.plate) return;
    v.drove = { plate: d.plate, names: [...(d.names || [])], maybe: !!d.maybe, at: d.at || v.start };
    this.emit("visit", this.view(v));
  }

  /** Something about the visit changed elsewhere (its animals named): told again. */
  touch(visitId) {
    const v = this.raw(visitId);
    if (v) this.emit("visit", this.view(v));
  }

  /** The picture changed (Eufy fetched the event's picture after the event): the best one may be another now. */
  picture(sn) {
    const v = this.open;
    if (v && v.cameras.includes(sn)) {
      v.picture = this._best(v);
      v.picture_at = this.now();
      this.emit("visit", this.view(v));
    }
  }

  _close() {
    if (this.timer) { this.clearTimer(this.timer); this.timer = null; }
    const v = this.open;
    if (!v) return;
    this.open = null;
    v.open = false;
    this.emit("visit", this.view(v));
  }

  /** The visit as told to Home Assistant: cameras with their names, in the order they saw it. */
  view(v) {
    const aside = maskedKinds(v);
    return { id: v.id, start: v.start, end: v.end, open: v.open, rang: v.rang, kinds: v.kinds.filter((k) => !aside.includes(k)), picture: v.picture,
             // (Ignorer områder: what Eufy flagged was only there; or nobody has looked yet where it is)
             masked: aside.length > 0, mask_wait: this._maskWait(v),
             picture_at: v.picture_at || null,
             picture_ready: !!v.picture_ready || !!v.picture_frame,  // the visit's own picture is kept (never an older event's)
             cameras: v.cameras.map((sn) => ({ sn, name: (this.info(sn) || {}).name || sn })),
             clips: v.clips.map((c) => ({ ...c })),
             // what was seen: our detection, plus Eufy's own person/pet/vehicle flags. "none" (ingen): the detection ran on
             // every clip so far and found nothing, and Eufy said no person and nobody rang - likely a false alarm
             labels: labelsSaid(v),
             detected: v.detected || 0,
             none: ((v.detected || 0) > 0 || aside.length > 0) && !labelsSaid(v).length && !v.rang,
             best: Object.fromEntries(Object.entries(bestSeen(v)).map(([l, h]) => [l, { sn: h.sn, score: Math.round(h.score * 100) / 100 }])),
             detect_ms: v.detect_ms || 0,
             people: v.people ? trimUnknown(v.people, crowdOf(v)).map((p) => ({ ...p })) : null,  // (older visits kept both)
             tracks: (v.tracks || []).map((t) => ({ sn: t.sn, areas: [...t.areas] })),
             // every person followed on every clip, with the name its face got (null: none tied to it) - home/away per person
             person_tracks: personTracksView(v, this.faceSpots ? this.faceSpots(v.id) : [], this.boundaries),
             // the cameras with a boundary line (Grænse): with one, away needs the feet crossing it outwards (presence.py)
             ...(this.boundaries ? { boundary: this.boundaries.active() } : {}),
             crowd: crowdOf(v),
             // several persons in one frame (and the animals beside them), a coloured frame round each (red, blue, yellow,
             // green): who is who. kinds: what each box is now (the owner's pick, else the detection's)
             group: v.group ? { n: v.group.boxes.length, names: [...v.group.names], sn: v.group.sn,
                                kinds: v.group.boxes.map((_b, i) => kindAt(v.group, i)) } : null,
             // (its clip: only for a split; a car from a clip whose car counts for nothing - carsHidden - left out)
             cars: carsOf(v).map(({ clip: _clip, ...c }) => c),
             teachable: !!v.teachable, deleted: !!v.deleted,
             // which face got which name (the faces in order: a name, or null) - for the chips' face pictures and the card
             face_names: this.faceNames ? this.faceNames(v.id) : [],
             // the household's animals on it: [{name ("Felix", or null: unknown), kind, maybe}]
             animals: this.animalsOf ? this.animalsOf(v.id) : [],
             // who drove a saved car away: {plate, names, maybe, at}
             drove: v.drove ? { ...v.drove, names: [...v.drove.names] } : null,
             // a car over a car line (Grænser): "kørte" (out) / "kom hjem" (in) - [{line, name, dir, at, plate}]
             car_moves: (v.car_moves || []).map(({ clip: _c, ...m }) => m),
             // every sure name (several people: "Anna og Bo"); `name` stays the first, for what read only one
             names: [...new Set((v.people || []).filter((p) => p && p.name && !p.maybe).map((p) => p.name))],
             name: ((v.people || []).find((p) => p && p.name && !p.maybe) || {}).name || null };
  }

  list() { return this.recent.map((v) => this.view(v)); }

  stop() { if (this.timer) this.clearTimer(this.timer); if (this._saveT) clearTimeout(this._saveT); }
}

module.exports = { Visits, dedupePeople, trimUnknown, kindAt, crowdOf, trackNames, FACE_SOURCES, SPLIT_GAP_S, QUIET_GAP_S };
