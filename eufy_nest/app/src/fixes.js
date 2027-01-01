"use strict";
/**
 * "Det var forkert" - the corrections a notification's button makes where EufyNest was SURE (0.33): the page and Home
 * Assistant's buttons do the same thing here.
 *  - correctName  "Ikke Anna": what this visit taught Anna is taken back (the page's "Ikke X?"), the right one taught
 *                 or nobody (unknown)
 *  - carParked    "Bilen holdt stille": the car that "drove" or "came" stood parked - its spot learnt (spots.js, as a
 *                 car seen standing still there), no drive, no car-line move, no car on the visit
 *  - notAnimal    "Ikke Felix" (a named animal: unknown again, what the visit taught Felix taken back) / "Ikke et dyr"
 *                 (no animal at all: off the visit, Eufy's "pet" no longer makes it an animal visit)
 *  - lineWrong    "Forkert" on a line's notification: that crossing is no crossing - never told again
 *  - patrolWrong  "Forkert" on a Natpatrulje notification: that person's place / that car spot quiet (patrol.js)
 * Each one is kept in the corrections log (corrections.js noteFix) with what the automatic answer was.
 */
const { noteFix, priorGuess } = require("./corrections");

const fail = (msg, code) => Object.assign(new Error(msg), { code });

/** "Not <name>?" (args {visit, from, to, face}) -> {removed, taught, poor?}. `api` for the integration's counts. */
async function correctName(rt, api, args) {
  const raw = rt.visits.raw ? rt.visits.raw(String(args.visit || "")) : null;
  if (!raw) throw fail("no such visit", "no_visit");
  const to = args.to ? String(args.to).trim().slice(0, 60) : null;
  const clips = (raw.clips || []).map((c) => ({ id: c.id, file: rt.store.file(c.id) })).filter((c) => c.file);
  // (the corrections log: the name taken away and where it came from - before anything changes)
  const g = rt.faces.faceGuess ? rt.faces.faceGuess(raw.id, args.face ?? null) : null;
  const prior = args.from ? priorGuess(raw.people, { name: String(args.from), faceSrc: g && g.name === String(args.from) ? g.src : null })
    : g && g.name ? priorGuess(raw.people, { name: g.name, faceSrc: g.src }) : priorGuess(raw.people, { crowd: raw.crowd || 0 });
  let out;
  try {
    out = await rt.faces.correct(raw.id, String(args.from || ""), to, { bestHits: raw.personHits || [], clipFiles: clips, faceIndex: args.face ?? null });
  } catch (e) {
    if (e.code !== "no_face") throw e;
    out = { removed: rt.faces.bank ? rt.faces.bank.removeFrom(raw.id, String(args.from || "")) : 0, taught: null, named: true };
  }
  let people = (raw.people || []).map((p) => (p.name === args.from ? (to ? { name: to, source: "manual", confidence: 1, maybe: false } : { name: null }) : p));
  if (rt.faces.namedPeople && rt.faces.facesOf && rt.faces.facesOf(raw.id).length) people = rt.faces.namedPeople(raw.id, people.filter((p) => p.name !== args.from), raw.crowd);
  rt.visits.people(raw.id, people.length ? people : [to ? { name: to, source: "manual", confidence: 1, maybe: false } : { name: null }]);
  noteFix({ corrections: rt.faces.corrections, visits: rt.visits, raw, how: args.how || "correct", prior, to });
  if (rt.visits.teachable && rt.faces.teachable) rt.visits.teachable(raw.id, rt.faces.teachable(raw.id));
  const learnt = !!(out.taught && !out.taught.poor);  // (a poor face names the visit but isn't learnt: the gate)
  if (rt.pipeline && rt.pipeline.unlearnHints && args.from) rt.pipeline.unlearnHints(raw.id, String(args.from));  // (every clue from this visit)
  if (to && rt.pipeline && rt.pipeline.learnHints) rt.pipeline.learnHints(raw.id, to);
  if (api && api.uiAction) api.uiAction("corrected", { from: args.from || null, to: learnt ? to : null }).catch(() => {});  // (its counts)
  return { removed: out.removed, taught: learnt, ...(out.taught && out.taught.poor ? { poor: true } : {}) };
}

/**
 * "Bilen holdt stille": every car of the visit kept as moving (its clips' verdicts) stood parked - each one's spot learnt
 * as a car seen standing still there, the drive and the car-line moves gone, the visit no car visit. -> {spots: n}
 */
function carParked(rt, args) {
  const raw = rt.visits.raw ? rt.visits.raw(String(args.visit || "")) : null;
  if (!raw) throw fail("no such visit", "no_visit");
  const had = !!(raw.drove || (raw.car_moves || []).length || (raw.perClip || []).some((c) => c.carVerdict && (c.carVerdict.kept || []).length));
  if (!had) throw fail("no car moved on this visit", "no_car");
  const spots = rt.pipeline && rt.pipeline.spots;
  let n = 0;
  const recs = [...(raw.perClip || []).filter((c) => c.carVerdict).map((c) => ({ sn: c.sn, cv: c.carVerdict })),
                ...(raw.picCar && raw.picCar.carVerdict ? [{ sn: raw.picCar.sn, cv: raw.picCar.carVerdict }] : [])];
  for (const r of recs) {
    for (const k of r.cv.kept || []) {
      if (spots && Array.isArray(k.place)) { spots.seen(r.sn, k.place, k.space || "raw0", { cut: !!k.cut, sure: true }); n += 1; }
      r.cv.parked = [...(r.cv.parked || []), { place: k.place, space: k.space, cut: k.cut }];
    }
    r.cv.kept = [];
  }
  const was = raw.drove ? "drove" : (raw.car_moves || []).length ? `line_${raw.car_moves[raw.car_moves.length - 1].dir}` : "came";
  delete raw.drove;
  raw.car_moves = [];
  raw.carFixed = true;
  raw.parked = true;
  noteFix({ corrections: rt.faces && rt.faces.corrections, visits: rt.visits, raw, how: "fix_parked",
            prior: { was, src: "car_motion", score: null, maybe: false }, to: "parked" });
  if (rt.visits.touch) rt.visits.touch(raw.id);
  console.log(`visit ${raw.id}: the car stood parked after all (the owner) - ${n} spot${n === 1 ? "" : "s"} learnt`);
  return { spots: n };
}

/**
 * "Ikke Felix" / "Ikke et dyr" (args {visit, i, from}): a named animal (from) is unknown again; no name given (or
 * args.none): no animal at all on the visit. -> {none}
 */
function notAnimal(rt, args) {
  const raw = rt.visits.raw ? rt.visits.raw(String(args.visit || "")) : null;
  if (!raw) throw fail("no such visit", "no_visit");
  const i = Number(args.i || 0), from = String(args.from || "");
  const list = rt.animals ? rt.animals.of(raw.id) : [];
  const a = list[i];
  if (from && a && a.name === from && !args.none) {
    rt.animals.correct(raw.id, i, from, null, null);
    noteFix({ corrections: rt.faces && rt.faces.corrections, visits: rt.visits, raw, how: "fix_animal",
              prior: { was: from, src: "animal_print", score: null, maybe: false }, to: null });
    if (rt.visits.touch) rt.visits.touch(raw.id);
    return { none: false };
  }
  // no animal at all: every animal of the visit off it, and the visit's animal label with them
  if (rt.animals && rt.animals.dropVisit) rt.animals.dropVisit(raw.id);
  raw.notAnimal = true;
  noteFix({ corrections: rt.faces && rt.faces.corrections, visits: rt.visits, raw, how: "fix_animal",
            prior: { was: (a && a.name) || "animal", src: "detect", score: null, maybe: false }, to: null });
  if (rt.visits.touch) rt.visits.touch(raw.id);
  return { none: true };
}

/** "Forkert" on a line's notification (args {visit, line, at}): that crossing is none - never told again. -> {fixed} */
function lineWrong(rt, args) {
  const raw = rt.visits.raw ? rt.visits.raw(String(args.visit || "")) : null;
  if (!raw) throw fail("no such visit", "no_visit");
  const line = String(args.line || ""), at = Number(args.at) || 0;
  if (!line) throw fail("no line", "invalid");
  raw.lineFixes = [...(raw.lineFixes || []).filter((x) => !(x.line === line && Math.abs(x.at - at) < 1500)), { line, at }].slice(-20);
  noteFix({ corrections: rt.faces && rt.faces.corrections, visits: rt.visits, raw, how: "fix_line",
            prior: { was: "crossed", src: `line_${line}`, score: null, maybe: false }, to: null });
  if (rt.visits.touch) rt.visits.touch(raw.id);
  return { fixed: true };
}

/** One correction by its name (Home Assistant's `fix` command, the page's `fix` action). */
/** "Forkert" on a Natpatrulje notification (args {visit: the round, i: its finding}): that place isn't told again. */
function patrolWrong(rt, args) {
  if (!rt.patrol) throw fail("no night patrol", "no_visit");
  return rt.patrol.wrong(String(args.visit || ""), Number(args.i) || 0);
}

async function fix(rt, api, args = {}) {
  switch (args.what) {
    case "not":
      if (!rt.faces || !rt.faces.correct) throw fail("faces are off", "no_faces");
      return correctName(rt, api, { visit: args.visit, from: args.name, to: null, how: "fix_not" });
    case "parked": return carParked(rt, args);
    case "animal": return notAnimal(rt, { visit: args.visit, i: args.i, from: args.name || "", none: !args.name });
    case "line": return lineWrong(rt, args);
    case "patrol": return patrolWrong(rt, args);
    default: throw fail("unknown correction", "invalid");
  }
}

module.exports = { fix, correctName, carParked, notAnimal, lineWrong, patrolWrong };
