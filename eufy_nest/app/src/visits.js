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

const BIG_ENOUGH = 0.02;  // a detected thing's box this share of the frame: its frame is a better picture than Eufy's (a person 20 m away on a real clip: 4 %)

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
  const k = v.kinds || [];
  return v.parked && !(v.best && v.best.car) ? k.filter((x) => x !== "vehicle") : k;
}

/**
 * The visit's labels, with the owner's picks in its group: an animal named there makes it an animal visit; when the only
 * "person" was the dog (no person left, nobody named), it is no person visit either.
 */
function labelsSaid(v) {
  const l = labelsOf(v.best || {}, kindsSeen(v));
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
function personTracksView(v, spots) {
  const out = [];
  for (const c of v.ptracks || []) {
    for (const t of c.tracks) {
      const hit = (spots || []).find((s) => s.file && s.file.startsWith(`${c.clip}-`) &&
        t.path.some((p) => Math.abs(p.t - s.t) < 0.13 && boxIou(p.box, s.box) > 0.5));
      if (hit) t.name = hit.name;
      const p = t.path, at = (x) => Math.round(c.start + x * 1000);
      out.push({ sn: c.sn, clip: c.clip, name: t.name || null, first: at(p[0].t), last: at(p[p.length - 1].t),
                 t: p.map((x) => x.t), areas: p.map((x) => r4((x.box[2] - x.box[0]) * (x.box[3] - x.box[1]))),
                 centers: p.map((x) => [r4((x.box[1] + x.box[3]) / 2), r4((x.box[0] + x.box[2]) / 2)]),
                 bottoms: p.map((x) => r4(x.box[2])), edges: p.map((x) => atEdge(x.box)),
                 edge_start: atEdge(p[0].box), edge_end: atEdge(p[p.length - 1].box) });
    }
  }
  return out.sort((a, b) => a.first - b.first);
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
 * sure face on a track of its own (Dennis alone in the first clip, two others in a later one: 3, not 2). Names the owner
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
      v = { id: `${new Date(at).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${this.n}`, start: at, end: at, last: at,
            cameras: [], kinds: [], rang: false, picture: null, clips: [], open: true, best: {}, detected: 0, picture_frame: null,
            detect_ms: 0, people: null, personHits: [], tracks: [], cars: [] };
      this.open = v;
      this.recent.unshift(v);
      this.recent.length = Math.min(this.recent.length, this.keep);
    }
    v.last = at;
    v.end = Math.max(v.end, at);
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
                       tracks: result.people.filter((t) => t.path && t.path.length > 1).map((t) => ({ path: t.path.map((p) => ({ t: p.t, box: p.box.map(r4) })) })) });
      v.ptracks = v.ptracks.slice(-8);
    }
    v.detect_ms += result.ms || 0;
    if (result.labels && result.labels.person && result.labels.person.file) v.personHits.push({ ...result.labels.person, sn });
    if (Array.isArray(result.track) && result.track.some((a) => a)) v.tracks.push({ sn, areas: result.track });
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

  /** Whether the visit has a usable face (a crop with a print): only then are "It's …" buttons offered. */
  teachable(visitId, yes) {
    const v = this.recent.find((x) => x.id === visitId);
    if (!v || v.teachable === !!yes) return;
    v.teachable = !!yes;
    this.emit("visit", this.view(v));
  }

  people(visitId, people, { added = false } = {}) {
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
    this.emit("visit", this.view(v));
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
      if (was > now || (was === now && v.group.boxes.length >= g.boxes.length)) return false;
    }
    const names = (v.group && v.group.names) || [], as = (v.group && v.group.as) || [];
    const n = g.boxes.length, cut = (a) => (a || []).slice(0, n);
    v.group = { file: g.file, marked: g.marked, sn: g.sn, boxes: g.boxes.map((b) => [...b]), kinds, hists: cut(g.hists),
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
  plate(visitId, sn, read) {
    const v = this.recent.find((x) => x.id === visitId);
    if (!v || !read) return;
    if (!read.plate) {
      // a car whose plate couldn't be read: kept as "a car, plate unknown" with its colour - once, and not beside a read one
      if (v.cars.some((c) => c.plate) || v.cars.some((c) => !c.plate)) return;
      v.cars.push({ plate: null, conf: 0, sn, colour: read.colour || null });
      this.emit("visit", this.view(v));
      return;
    }
    v.cars = v.cars.filter((c) => c.plate);  // (a read replaces the unknown one)
    const was = v.cars.find((c) => c.plate === read.plate);
    if (was) { was.conf = Math.max(was.conf, read.conf); if (read.colour) was.colour = read.colour; } else v.cars.push({ plate: read.plate, conf: read.conf, sn, colour: read.colour || null });
    this.emit("visit", this.view(v));
  }

  raw(visitId) { return this.recent.find((x) => x.id === visitId) || null; }

  /** Only a parked car was seen (pipeline._parkedCar): Eufy's own "vehicle" flag doesn't make it a car visit either. */
  parked(visitId) {
    const v = this.raw(visitId);
    if (v) v.parked = true;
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
    return { id: v.id, start: v.start, end: v.end, open: v.open, rang: v.rang, kinds: [...v.kinds], picture: v.picture,
             picture_at: v.picture_at || null,
             picture_ready: !!v.picture_ready || !!v.picture_frame,  // the visit's own picture is kept (never an older event's)
             cameras: v.cameras.map((sn) => ({ sn, name: (this.info(sn) || {}).name || sn })),
             clips: v.clips.map((c) => ({ ...c })),
             // what was seen: our detection, plus Eufy's own person/pet/vehicle flags. "none" (ingen): the detection ran on
             // every clip so far and found nothing, and Eufy said no person and nobody rang - likely a false alarm
             labels: labelsSaid(v),
             detected: v.detected || 0,
             none: (v.detected || 0) > 0 && !labelsSaid(v).length && !v.rang,
             best: Object.fromEntries(Object.entries(v.best || {}).map(([l, h]) => [l, { sn: h.sn, score: Math.round(h.score * 100) / 100 }])),
             detect_ms: v.detect_ms || 0,
             people: v.people ? trimUnknown(v.people, crowdOf(v)).map((p) => ({ ...p })) : null,  // (older visits kept both)
             tracks: (v.tracks || []).map((t) => ({ sn: t.sn, areas: [...t.areas] })),
             // every person followed on every clip, with the name its face got (null: none tied to it) - home/away per person
             person_tracks: personTracksView(v, this.faceSpots ? this.faceSpots(v.id) : []),
             crowd: crowdOf(v),
             // several persons in one frame (and the animals beside them), a coloured frame round each (red, blue, yellow,
             // green): who is who. kinds: what each box is now (the owner's pick, else the detection's)
             group: v.group ? { n: v.group.boxes.length, names: [...v.group.names], sn: v.group.sn,
                                kinds: v.group.boxes.map((_b, i) => kindAt(v.group, i)) } : null,
             cars: (v.cars || []).map((c) => ({ ...c })),
             teachable: !!v.teachable, deleted: !!v.deleted,
             // which face got which name (the faces in order: a name, or null) - for the chips' face pictures and the card
             face_names: this.faceNames ? this.faceNames(v.id) : [],
             // the household's animals on it: [{name ("Felix", or null: unknown), kind, maybe}]
             animals: this.animalsOf ? this.animalsOf(v.id) : [],
             // who drove a saved car away: {plate, names, maybe, at}
             drove: v.drove ? { ...v.drove, names: [...v.drove.names] } : null,
             // every sure name (several people: "Anna og Bo"); `name` stays the first, for what read only one
             names: [...new Set((v.people || []).filter((p) => p && p.name && !p.maybe).map((p) => p.name))],
             name: ((v.people || []).find((p) => p && p.name && !p.maybe) || {}).name || null };
  }

  list() { return this.recent.map((v) => this.view(v)); }

  stop() { if (this.timer) this.clearTimer(this.timer); if (this._saveT) clearTimeout(this._saveT); }
}

module.exports = { Visits, dedupePeople, trimUnknown, kindAt, crowdOf };
