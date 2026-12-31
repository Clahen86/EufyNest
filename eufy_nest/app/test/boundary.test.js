"use strict";
/** The boundary line (Grænse): crossing at the feet (direction, jitter, a bent line), a turning camera's view matched
 *  against the line's picture, what a visit tells Home Assistant, the 7 days' walks and the page's API. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const geo = require("../ui/boundary-geo");
const { Boundaries, shiftOf, edges, gray, GW, GH } = require("../src/boundary");
const { Visits } = require("../src/visits");
const { personTracks } = require("../src/tracks");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-bd-"));
// a line across the drive at 60 % down the picture; "out" is up the picture (away from the camera)
const LINE = { points: [[0.1, 0.6], [0.9, 0.6]], out: -1 };
const walk = (...ys) => ys.map((y) => (y === null ? null : [0.5, y]));

// ---- crossing ----

test("walking up over the line is out, down over it is in - and the out side can be flipped", () => {
  assert.equal(geo.cross(LINE.points[0], LINE.points[1], [0.5, 0.4]) < 0, true, "(up is the - side)");
  assert.deepEqual(geo.crossings(walk(0.9, 0.8, 0.7, 0.5, 0.4), LINE), [{ dir: "out", i: 3 }]);
  assert.deepEqual(geo.crossings(walk(0.3, 0.45, 0.55, 0.7, 0.8), LINE), [{ dir: "in", i: 3 }]);
  assert.deepEqual(geo.crossings(walk(0.9, 0.8, 0.7, 0.5, 0.4), { ...LINE, out: 1 }), [{ dir: "in", i: 3 }]);
  assert.deepEqual(geo.crossings(walk(0.9, 0.8, 0.7), LINE), [], "never reached the line");
});

test("one frame over the line and straight back is jitter, not a crossing", () => {
  assert.deepEqual(geo.crossings(walk(0.7, 0.65, 0.55, 0.65, 0.7), LINE), []);
  // the feet hovering on the line: over and back several times by a hair
  assert.deepEqual(geo.crossings(walk(0.61, 0.59, 0.61, 0.59, 0.61, 0.605), LINE), []);
  // over for one frame at the clip's end, only just: not sure; clearly over: a crossing
  assert.deepEqual(geo.crossings(walk(0.8, 0.7, 0.61, 0.595), LINE), []);
  assert.deepEqual(geo.crossings(walk(0.8, 0.7, 0.61, 0.5), LINE), [{ dir: "out", i: 3 }]);
  // ... and the same needs to hold before it: one frame just under the line at the start
  assert.deepEqual(geo.crossings(walk(0.605, 0.5, 0.4), LINE), []);
});

test("out and back again: both crossings, the last one is in", () => {
  const c = geo.crossings(walk(0.8, 0.7, 0.5, 0.4, 0.4, 0.5, 0.7, 0.8), LINE);
  assert.deepEqual(c.map((x) => x.dir), ["out", "in"]);
});

test("a frame without feet (no box, the line not usable) is skipped, not a jump", () => {
  assert.deepEqual(geo.crossings(walk(0.8, 0.7, null, 0.5, 0.4), LINE), [{ dir: "out", i: 3 }]);
  assert.deepEqual(geo.crossings(walk(0.8, null, null, null), LINE), []);
});

test("a bent line: crossed where it bends counts once, beside its ends not at all", () => {
  const bent = { points: [[0.1, 0.7], [0.5, 0.5], [0.9, 0.7]], out: -1 };
  // straight up through the bend point itself
  assert.deepEqual(geo.crossings(walk(0.8, 0.65, 0.4, 0.3), bent).map((x) => x.dir), ["out"]);
  // over its second segment
  assert.deepEqual(geo.crossings([[0.7, 0.8], [0.7, 0.7], [0.7, 0.5], [0.7, 0.4]], bent).map((x) => x.dir), ["out"]);
  // beside the line (left of its first point)
  assert.deepEqual(geo.crossings([[0.05, 0.9], [0.05, 0.8], [0.05, 0.4], [0.05, 0.3]], bent), []);
});

test("a line is checked: two points apart, inside the picture, out 1 or -1", () => {
  assert.equal(geo.clean({ points: [[0.5, 0.5]] }), null);
  assert.equal(geo.clean({ points: [[0.5, 0.5], [0.51, 0.5]] }), null, "(a dot)");
  assert.deepEqual(geo.clean({ points: [[-1, 0.5], [2, "0.5"]], out: 0 }), { points: [[0, 0.5], [1, 0.5]], out: 1 });
});

test("the feet on the line's picture: moved back by the view's shift; unknown or the line out of view gives none", () => {
  const box = (cx, bottom) => [bottom - 0.3, cx - 0.05, bottom, cx + 0.05];
  const feet = geo.feetOf([{ box: box(0.5, 0.7) }, { box: box(0.6, 0.7), off: [0.1, -0.1] }, { box: box(0.5, 0.7), off: null },
                           { box: box(0.5, 0.7), off: [0, 0.6] }], LINE);
  assert.deepEqual(feet, [[0.5, 0.7], [0.5, 0.8], null, null]);
  assert.equal(geo.near(walk(0.9, 0.8, 0.65), LINE), true, "0.05 from it: near");
  assert.equal(geo.near(walk(0.2, 0.25), LINE), false);
  assert.deepEqual(geo.summary([{ feet: walk(0.8, 0.7, 0.5, 0.4) }, { feet: walk(0.4, 0.5, 0.7, 0.8) }, { feet: walk(0.2, 0.3) }], LINE), { out: 1, in: 1 });
});

// ---- a turning camera ----

const W = 416, H = 234;
/** A made-up picture: soft shapes at fixed spots of a big scene, the camera looking at it from (sx, sy) px. */
function scene(sx = 0, sy = 0, dark = false) {
  const rgb = Buffer.alloc(W * H * 3);
  const blobs = [[60, 40, 30, 200], [200, 90, 45, 60], [330, 160, 35, 230], [120, 180, 25, 30], [280, 40, 20, 140], [380, 70, 28, 90], [30, 140, 22, 180]];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const X = x - sx, Y = y - sy;
    let v = 80 + 30 * Math.sin(X / 23) * Math.cos(Y / 31);
    for (const [bx, by, r, c] of blobs) if ((X - bx) ** 2 + (Y - by) ** 2 < r * r) v = c;
    if (Math.floor(X / 40) % 3 === 0 && Y > 200) v += 40;  // (a fence)
    v = Math.max(0, Math.min(255, dark ? v * 0.6 + 20 : v));
    const i = 3 * (y * W + x);
    rgb[i] = rgb[i + 1] = rgb[i + 2] = v;
  }
  return rgb;
}

test("a turned view is matched against the line's picture: the shift, and none when it can't be told", () => {
  const ref = edges(gray(scene(), W, H));
  const same = shiftOf(ref, edges(gray(scene(), W, H)));
  assert.deepEqual([same.dx, same.dy], [0, 0]);
  // the camera turned: the scene shows up 52 px right and 13 px down
  const s = shiftOf(ref, edges(gray(scene(52, 13), W, H)));
  assert.ok(s, "matched");
  assert.ok(Math.abs(s.dx - 52 / W) <= 1.5 / GW && Math.abs(s.dy - 13 / H) <= 1.5 / GH, `shift ${s.dx} ${s.dy}`);
  // an empty picture (fog, a lens covered) says nothing
  assert.equal(shiftOf(ref, edges(gray(Buffer.alloc(W * H * 3, 90), W, H))), null);
  // turned much further than can be matched
  assert.equal(shiftOf(ref, edges(gray(scene(300, 0), W, H))), null);
});

test("the aligner: a fixed camera needs no matching (only a view switch is unknown); a turning one is matched per frame", () => {
  const dir = tmp();
  const b = new Boundaries({ dataDir: dir, model: (sn) => (sn === "T8423PTZ00001" ? "T8423" : "T8160") });
  assert.equal(b.aligner("T8160FIX00001"), null, "no line: nothing to do");
  b.set("T8160FIX00001", LINE);
  assert.equal(b.get("T8160FIX00001").ptz, false);
  assert.deepEqual(b.aligner("T8160FIX00001")([1, 2, 3], null, [0, 0, 1], W, H), [[0, 0], [0, 0], null]);
  b.set("T8423PTZ00001", LINE);
  assert.equal(b.get("T8423PTZ00001").ptz, true, "a pan-tilt model is guessed");
  assert.deepEqual(b.aligner("T8423PTZ00001")([scene()], null, null, W, H), [null], "no picture to match yet: the line isn't used");
  b.setRef("T8423PTZ00001", "day", scene(), W, H);
  const offs = b.aligner("T8423PTZ00001")([scene(), scene(26, 0), Buffer.alloc(W * H * 3, 90), scene()], null, null, W, H, [true, true, true, false]);
  assert.deepEqual(offs[0], [0, 0]);
  assert.ok(Math.abs(offs[1][0] - 26 / W) < 0.03 && offs[1][1] === 0, String(offs[1]));
  assert.equal(offs[2], null, "not matched: the line not used on that frame");
  assert.equal(offs[3], null, "(no person on that frame: not matched)");
  // a night frame at the home position becomes the night picture (there was none)
  b.aligner("T8423PTZ00001")([scene(0, 0, true)], [true], null, W, H);
  assert.equal(b.get("T8423PTZ00001").ref.ir, true);
  // kept across a restart
  const again = new Boundaries({ dataDir: dir });
  assert.deepEqual(again.active().sort(), ["T8160FIX00001", "T8423PTZ00001"]);
  assert.equal(again.remove("T8423PTZ00001"), true);
  assert.deepEqual(new Boundaries({ dataDir: dir }).active(), ["T8160FIX00001"]);
});

test("detect's person tracks carry each frame's shift", () => {
  const frames = [[[0.3, 0.4, 0.7, 0.5]], [[0.3, 0.42, 0.65, 0.52]], [[0.3, 0.44, 0.6, 0.54]]];
  const t = personTracks(frames, [0, 1, 2], null, [[0, 0], null, [0.1, 0]]);
  assert.deepEqual(t[0].path.map((p) => p.off), [[0, 0], null, [0.1, 0]]);
  assert.equal(personTracks(frames, [0, 1, 2])[0].path[0].off, undefined, "(no line: as before)");
});

// ---- what the visit tells Home Assistant ----

function visitWith(b, sn, paths) {
  const v = new Visits({ setTimer: () => 0, clearTimer: () => {}, info: (x) => ({ name: x }) });
  v.boundaries = b;
  const raw = v.event({ sn, kind: "person", state: true, at: 1e12 });
  const people = paths.map((p) => ({ path: p }));
  v.detected(raw.id, sn, { labels: {}, people }, { id: "c1", start: 1e12 });
  return v.view(v.raw ? v.raw(raw.id) : raw);
}
const boxAt = (y, off) => ({ box: [y - 0.3, 0.45, y, 0.55], ...(off !== undefined ? { off } : {}) });

test("a visit's track says it crossed the line (out, when) and the visit which cameras have a line", () => {
  const b = new Boundaries({});
  b.set("DRIVE00001", LINE);
  const view = visitWith(b, "DRIVE00001", [[0.9, 0.8, 0.7, 0.5, 0.4].map((y, i) => ({ t: i, ...boxAt(y) })), [0.9, 0.8, 0.75].map((y, i) => ({ t: i, ...boxAt(y) }))]);
  assert.deepEqual(view.boundary, ["DRIVE00001"]);
  const [a, c] = view.person_tracks;
  assert.equal(a.bounded, true);
  assert.deepEqual(a.crossed, { dir: "out", at: 1e12 + 3000 });
  assert.equal(a.feet.length, 5, "(the walk, for the visit's small drawing)");
  assert.equal(c.bounded, true);
  assert.equal(c.crossed, undefined, "seen, never over the line");
});

test("a turning camera: a track from before its frames were matched isn't bounded; unmatched frames don't cross", () => {
  const b = new Boundaries({ model: () => "T8423" });
  b.set("PTZCAM0001", LINE);
  let view = visitWith(b, "PTZCAM0001", [[0.9, 0.8, 0.5, 0.4].map((y, i) => ({ t: i, ...boxAt(y) }))]);
  assert.equal(view.person_tracks[0].bounded, false, "no shift known: the old rules");
  view = visitWith(b, "PTZCAM0001", [[0.9, 0.8, 0.5, 0.4].map((y, i) => ({ t: i, ...boxAt(y, null) }))]);
  assert.equal(view.person_tracks[0].bounded, false);
  // the view turned 0.2 down: the feet at 0.9..0.6 in the frame are 0.7..0.4 on the line's picture - over it
  view = visitWith(b, "PTZCAM0001", [[0.9, 0.8, 0.7, 0.6].map((y, i) => ({ t: i, ...boxAt(y, [0, 0.2]) }))]);
  assert.deepEqual(view.person_tracks[0].crossed.dir, "out");
});

test("no line anywhere: the visit and its tracks are as before", () => {
  const v = new Visits({ setTimer: () => 0, clearTimer: () => {}, info: (x) => ({ name: x }) });
  const raw = v.event({ sn: "DRIVE00001", kind: "person", state: true, at: 1e12 });
  v.detected(raw.id, "DRIVE00001", { labels: {}, people: [{ path: [0.9, 0.5].map((y, i) => ({ t: i, ...boxAt(y) })) }] }, { id: "c1", start: 1e12 });
  const view = v.view(raw);
  assert.equal(view.boundary, undefined);
  assert.equal(view.person_tracks[0].bounded, undefined);
});

// ---- the last 7 days' walks ----

test("walks are kept 7 days per camera; the visits' own tracks fill in what came before", () => {
  let now = 1e12;
  const dir = tmp();
  const b = new Boundaries({ dataDir: dir, now: () => now });
  b.record("DRIVE00001", "c-1", now - 1000, [{ path: [0.9, 0.5].map((y, i) => ({ t: i, ...boxAt(y) })) }, { path: [{ t: 0, ...boxAt(0.5) }] }], "v-1");
  b.record("GARDEN0001", "c-2", now, [{ path: [0.9, 0.5].map((y, i) => ({ t: i, ...boxAt(y) })) }]);
  const visits = [{ id: "v-0", start: now - 3600e3, ptracks: [{ sn: "DRIVE00001", clip: "c-0", start: now - 3600e3, tracks: [{ path: [0.4, 0.8].map((y, i) => ({ t: i, box: [y - 0.3, 0.4, y, 0.5] })) }] },
                                                     { sn: "DRIVE00001", clip: "c-1", start: now - 1000, tracks: [{ path: [0.4, 0.8].map((y, i) => ({ t: i, box: [y - 0.3, 0.4, y, 0.5] })) }] }] }];
  const p = b.paths("DRIVE00001", { visits, nameOf: (vid) => (vid === "v-0" ? "Anna" : null) });
  assert.deepEqual(p.map((x) => x.id), ["c-1-0", "c-0-0"], "a one-frame track left out; the visit's clip c-1 not twice");
  assert.deepEqual(p[1].name, "Anna");
  assert.deepEqual(p[0].feet, [[0.5, 0.9], [0.5, 0.5]]);
  now += 8 * 864e5;
  assert.deepEqual(b.paths("DRIVE00001", { visits }), [], "older than 7 days: gone");
  b.stop();
});

// ---- the page's API ----

test("the page: the line read, saved (its picture kept), shown on the camera, deleted", async () => {
  const { make } = require("./fake-ui");
  const dir = tmp();
  const f = make({ dir });
  const port = await f.ui.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${port}`;
  const call = async (p, o = {}) => { const r = await fetch(base + p, { ...o, headers: { "content-type": "application/json" } }); return { status: r.status, body: await r.json().catch(() => null) }; };
  try {
    const sn = f.cams[1].sn;
    let r = await call(`/api/boundary/${sn}`);
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.line, r.body.picture, r.body.ptz_guess], [null, false, false]);
    assert.equal((await call("/api/boundary/NOSUCHCAM01")).status, 404);
    assert.equal((await call(`/api/boundary/${sn}`, { method: "PUT", body: JSON.stringify({ points: [[0.5, 0.5]] }) })).status, 400);
    r = await call(`/api/boundary/${sn}`, { method: "PUT", body: JSON.stringify({ points: [[0.1, 0.6], [0.5, 0.55], [0.9, 0.6]], out: -1 }) });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.line.points, [[0.1, 0.6], [0.5, 0.55], [0.9, 0.6]]);
    assert.equal(r.body.picture, true, "the snapshot it was drawn on is kept");
    assert.ok(fs.existsSync(path.join(dir, "boundary", `${sn}-day.jpg`)));
    const pic = await fetch(`${base}/api/boundary/${sn}.jpg`);
    assert.equal(pic.status, 200);
    const st = await call("/api/state");
    assert.deepEqual(st.body.cameras.find((c) => c.sn === sn).boundary.out, -1);
    assert.equal(st.body.cameras.find((c) => c.sn === f.cams[0].sn).boundary, null);
    // the walks (read only)
    f.rt.boundaries.record(sn, "c-x", Date.now() - 60e3, [{ path: [0.9, 0.5].map((y, i) => ({ t: i, ...boxAt(y) })) }]);
    r = await call(`/api/boundary/${sn}`);
    assert.equal(r.body.paths.length, 1);
    assert.deepEqual(geo.summary(r.body.paths, r.body.line), { out: 1, in: 0 });
    assert.equal((await call(`/api/boundary/${sn}`, { method: "DELETE" })).status, 200);
    assert.equal((await call(`/api/boundary/${sn}`)).body.line, null);
    assert.ok(!fs.existsSync(path.join(dir, "boundary", `${sn}-day.jpg`)), "its picture gone too");
  } finally { f.rt.boundaries.stop(); await f.ui.close(); }
});

test("feet landing exactly on the line and walking on: one crossing", () => {
  assert.deepEqual(geo.crossings(walk(0.8, 0.7, 0.6, 0.5, 0.4), LINE), [{ dir: "out", i: 3 }]);
  assert.deepEqual(geo.crossings(walk(0.8, 0.7, 0.6, 0.7, 0.8), LINE), [], "on it and back: nothing");
});

// ---- the suggested line and how good a line is (Foreslå streg, "Fanger N af M ture ud") ----

/** A pan-tilt front camera's week: walks out start near the bottom and vanish at 0.35-0.45 (the camera turns), walks in
 *  the other way, plus people passing along the road high up in the picture. */
function frontWeek() {
  let seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const P = [];
  for (let k = 0; k < 40; k++) {
    const out = k % 5 < 3, x = 0.3 + rnd() * 0.4, top = 0.35 + rnd() * 0.1, bot = 0.88 + rnd() * 0.08, n = 8;
    P.push({ feet: Array.from({ length: n }, (_v, i) => { const f = i / (n - 1); return [x + (rnd() - 0.5) * 0.02, out ? bot - f * (bot - top) : top + f * (bot - top)]; }) });
  }
  for (let k = 0; k < 6; k++) P.push({ feet: Array.from({ length: 6 }, (_v, i) => [0.1 + i * 0.15, 0.3 + rnd() * 0.02]) });
  return P;
}

test("the suggested line: across the walks, well inside where the feet go, out up the picture", () => {
  const P = frontWeek();
  const s = geo.suggest(P);
  assert.ok(s, "a line");
  assert.equal(s.out, -1, "out is up (away from where the walks out begin)");
  const ys = s.points.map((p) => p[1]);
  assert.ok(ys.every((y) => y > 0.5 && y < 0.8), `not up where the feet vanish, not at the door: ${ys}`);
  assert.ok(s.points[0][0] < 0.3 && s.points[1][0] > 0.7, "as wide as the walks");
  const q = geo.quality(P, s);
  assert.equal(q.caught, q.leaving, "catches every walk out");
  assert.equal(q.leaving, 24);
  assert.equal(q.warn, null);
  // the walks reversed (the camera looks the other way): out flips too
  const rev = P.map((p) => ({ feet: [...p.feet].reverse() }));
  const s2 = geo.suggest(rev);
  assert.equal(s2.out, 1);
});

test("no suggestion from fewer than 5 walks, or when no walk crosses anywhere", () => {
  assert.equal(geo.suggest(frontWeek().slice(0, 4)), null);
  assert.equal(geo.suggest([]), null);
  // (only by the door, along it: no line from 0.2 to 0.8 down the picture is crossed)
  const along = Array.from({ length: 6 }, (_v, k) => ({ feet: [[0.3, 0.92 + k * 0.005], [0.5, 0.92 + k * 0.005], [0.7, 0.92 + k * 0.005]] }));
  assert.equal(geo.suggest(along), null);
});

test("a line's quality: walks leaving caught, and the one warning worth giving", () => {
  const P = frontWeek();
  const top = geo.quality(P, { points: [[0.1, 0.25], [0.9, 0.25]], out: -1 });
  assert.equal(top.reach, 0);
  assert.equal(top.warn, "reach", "no feet get up there");
  const high = geo.quality(P, { points: [[0.1, 0.38], [0.9, 0.38]], out: -1 });
  assert.ok(high.caught < high.leaving / 2);
  assert.equal(high.warn, "few");
  const door = geo.quality(P, { points: [[0.1, 0.95], [0.9, 0.95]], out: -1 });
  assert.equal(door.warn, "edge", "right at the door's edge of the picture");
  // the same line with out down: the door's edge is now the top - no edge warning, and nothing looks like leaving
  const flipped = geo.quality(P, { points: [[0.1, 0.62], [0.9, 0.62]], out: 1 });
  assert.equal(flipped.leaving, 16);
  assert.equal(flipped.caught, 16);
  assert.equal(geo.quality([], LINE).warn, null, "no walks: nothing to warn about");
});

test("leaving: far enough and toward the out side", () => {
  assert.equal(geo.leaving(walk(0.9, 0.8, 0.7), LINE), true);
  assert.equal(geo.leaving(walk(0.9, 0.85, 0.8), LINE), false, "too short");
  assert.equal(geo.leaving(walk(0.5, 0.7, 0.9), LINE), false, "the other way");
  assert.equal(geo.leaving([[0.1, 0.8], [0.5, 0.8], [0.9, 0.78]], LINE), false, "along the line");
  const n = geo.outNormal(LINE);
  assert.ok(Math.abs(n[0]) < 1e-9 && n[1] === -1, "out is straight up");
});

test("the picture split by the line for the tint: each side's polygon, carried on to the edges", () => {
  const s = geo.sides(LINE.points);
  const A = geo.centroid(s.plus), B = geo.centroid(s.minus);
  assert.ok(Math.abs(A.area - 0.4) < 1e-6 && A.c[1] > 0.6, "below the line is +");
  assert.ok(Math.abs(B.area - 0.6) < 1e-6 && B.c[1] < 0.6);
  // a bend round the bins, both ends to the bottom edge: the + side is the pocket inside it
  const bend = geo.sides([[0.3, 0.95], [0.3, 0.7], [0.6, 0.7], [0.6, 0.95]]);
  assert.ok(geo.inPoly([0.45, 0.85], bend.minus) !== geo.inPoly([0.45, 0.85], bend.plus));
  assert.ok(geo.inPoly([0.1, 0.2], bend.plus) !== geo.inPoly([0.1, 0.2], bend.minus));
  assert.ok(Math.abs(geo.centroid(bend.plus).area + geo.centroid(bend.minus).area - 1) < 1e-6, "together the whole picture");
});
