"use strict";
/** Grænser 2.0: several lines per camera with a kind each (home, alert, kids, car, count) - the old single line migrated
 *  to a home line, presence only from enabled home lines, what each kind does with a crossing, the one-time suggestion,
 *  the weekly re-check, a turning camera found by itself, and the page's /api/lines. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const geo = require("../ui/boundary-geo");
const L = require("../src/lines");
const { Boundaries } = require("../src/boundary");
const { Visits } = require("../src/visits");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-ln-"));
const LINE = { points: [[0.1, 0.6], [0.9, 0.6]], out: -1 };  // across at 60 %, out up the picture
const CAM = "DRIVE00001", DOOR = "DOOR000001";
const boxAt = (y, x = 0.5) => ({ box: [y - 0.3, x - 0.05, y, x + 0.05] });
const pathOf = (ys, x = 0.5) => ys.map((y, i) => ({ t: i, ...boxAt(y, x) }));
const OUT = [0.9, 0.8, 0.7, 0.5, 0.4], IN = [0.4, 0.5, 0.7, 0.8, 0.9];

function visitWith(b, sn, paths, start = 1e12) {
  const v = new Visits({ setTimer: () => 0, clearTimer: () => {}, info: (x) => ({ name: x }) });
  v.boundaries = b;
  const raw = v.event({ sn, kind: "person", state: true, at: start });
  v.detected(raw.id, sn, { labels: {}, people: paths.map((p) => ({ path: p })) }, { id: "c1", start });
  return { v, view: v.view(v.raw(raw.id)), id: raw.id };
}

// ---- the model and the migration ----

test("an older boundaries.json (one line per camera) becomes home lines - presence sees the same", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "boundaries.json"), JSON.stringify({ [CAM]: { ...LINE, ptz: true, at: 5, ref: { day: { g: "AAAA", at: 5 } } } }));
  const b = new Boundaries({ dataDir: dir });
  const [l] = b.list();
  assert.deepEqual([l.kind, l.sn, l.enabled, l.points, l.out, l.ptz], ["home", CAM, true, LINE.points, -1, true]);
  assert.deepEqual(b.active(), [CAM]);
  assert.equal(b.get(CAM).ref.day, true, "the reference picture kept with the camera");
  // kept in the new shape at once
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "boundaries.json"), "utf8"));
  assert.equal(saved.v, 2);
  assert.equal(saved.lines.length, 1);
  assert.deepEqual(new Boundaries({ dataDir: dir }).active(), [CAM]);
  b.stop();
});

test("lines: made, changed, deleted - one home line per camera, a line keeps its kind and camera", () => {
  const dir = tmp();
  const b = new Boundaries({ dataDir: dir, now: () => 1e12 });
  const told = [];
  b.on("lines", (x) => told.push(x.length));
  const a = b.create({ sn: DOOR, kind: "alert", name: "Hoveddøren", ...LINE, dir: "out", night_only: true });
  assert.deepEqual([a.kind, a.name, a.dir, a.night_only, a.notify.on], ["alert", "Hoveddøren", "out", true, true]);
  const h = b.create({ sn: CAM, kind: "home", ...LINE });
  assert.throws(() => b.create({ sn: CAM, kind: "home", ...LINE }), (e) => e.code === "exists");
  assert.throws(() => b.create({ sn: CAM, kind: "spy", ...LINE }), (e) => e.code === "invalid");
  assert.throws(() => b.create({ sn: CAM, kind: "count", points: [[0.5, 0.5]] }), (e) => e.code === "invalid");
  const u = b.update(a.id, { kind: "home", sn: CAM, name: "Døren", enabled: false });
  assert.deepEqual([u.kind, u.sn, u.name, u.enabled, u.points], ["alert", DOOR, "Døren", false, LINE.points], "kind and camera stay");
  assert.equal(b.update("nope", { name: "x" }), null);
  assert.deepEqual(told, [1, 2, 2], "each change told (Home Assistant hears the lines)");
  // the older endpoints work on the home line
  assert.equal(b.set(CAM, { points: [[0.1, 0.7], [0.9, 0.7]], out: 1 }).out, 1);
  assert.equal(b.list().filter((l) => l.kind === "home").length, 1);
  assert.equal(b.line(h.id).out, 1);
  assert.equal(b.delete(a.id), true);
  assert.equal(b.remove(CAM), true);
  assert.deepEqual(b.list(), []);
  b.stop();
});

// ---- presence only from enabled home lines ----

test("presence: only an enabled home line - other kinds' crossings are told apart, per track", () => {
  const b = new Boundaries({});
  b.create({ sn: CAM, kind: "count", ...LINE });
  const al = b.create({ sn: CAM, kind: "alert", points: [[0.1, 0.75], [0.9, 0.75]], out: -1 });
  let { view } = visitWith(b, CAM, [pathOf(OUT)]);
  assert.equal(view.boundary.length, 0, "no home line: presence as before");
  const [t0] = view.person_tracks;
  assert.equal(t0.crossed, undefined);
  assert.equal(t0.bounded, undefined);
  assert.deepEqual(t0.lines.map((x) => [x.kind, x.dir]), [["alert", "out"], ["count", "out"]], "the other lines' crossings, in time order");
  const h = b.create({ sn: CAM, kind: "home", ...LINE });
  ({ view } = visitWith(b, CAM, [pathOf(OUT)]));
  assert.deepEqual(view.boundary, [CAM]);
  assert.equal(view.person_tracks[0].crossed.dir, "out");
  b.update(h.id, { enabled: false });
  b.update(al.id, { enabled: false });
  ({ view } = visitWith(b, CAM, [pathOf(OUT)]));
  assert.deepEqual(view.boundary, [], "a home line switched off: as without one");
  assert.equal(view.person_tracks[0].crossed, undefined);
  assert.deepEqual(view.person_tracks[0].lines.map((x) => x.kind), ["count"], "a switched-off line crosses nothing");
});

// ---- the kinds ----

test("alert and kids: which crossings notify", () => {
  const alert = L.cleanLine({ sn: DOOR, kind: "alert", ...LINE });
  assert.equal(L.wants(alert, "out"), true);
  assert.equal(L.wants(alert, "in"), true);
  assert.equal(L.wants({ ...alert, dir: "out" }, "in"), false);
  assert.equal(L.wants({ ...alert, night_only: true }, "out", { night: false }), false);
  assert.equal(L.wants({ ...alert, night_only: true }, "out", { night: true }), true);
  assert.equal(L.wants({ ...alert, notify: { on: false, targets: [] } }, "out"), false);
  assert.equal(L.wants({ ...alert, enabled: false }, "out"), false);
  const kids = L.cleanLine({ sn: DOOR, kind: "kids", ...LINE, persons: ["Cy", "Cy", ""] });
  assert.deepEqual(kids.persons, ["Cy"]);
  assert.equal(kids.dir, "out");
  assert.equal(L.wants(kids, "out", { name: "Cy" }), true);
  assert.equal(L.wants(kids, "in", { name: "Cy" }), false, "only out");
  assert.equal(L.wants(kids, "out", { name: "Bo" }), false, "only the chosen persons");
  assert.equal(L.wants(kids, "out", { name: null }), false, "an unknown person: not yet");
});

test("count: each person's crossing counted once per clip, today only, from local midnight", () => {
  let now = Date.UTC(2026, 11, 31, 12, 0, 0);
  const b = new Boundaries({ now: () => now, zone: () => "Europe/Copenhagen" });
  const c = b.create({ sn: CAM, kind: "count", ...LINE });
  const start = now - 60e3;
  b.record(CAM, "clip1", start, [{ path: pathOf(OUT) }, { path: pathOf(IN, 0.3) }, { path: pathOf([0.9, 0.85, 0.8]) }]);
  assert.deepEqual(b.today(c.id), { day: "2026-12-31", in: 1, out: 1, total: 2, last: b.today(c.id).last });
  b.record(CAM, "clip1", start, [{ path: pathOf(OUT) }]);
  assert.equal(b.today(c.id).total, 2, "the same clip read again counts nothing more");
  b.record(CAM, "clip2", start, [{ path: pathOf(OUT) }]);
  assert.equal(b.today(c.id).out, 2);
  b.record(CAM, "clip0", now - 2 * 864e5, [{ path: pathOf(OUT) }]);
  assert.equal(b.today(c.id).out, 2, "an old clip read late isn't today's");
  assert.deepEqual(b.forHa().find((x) => x.id === c.id).count.out, 2, "Home Assistant hears today's count");
  // past midnight in Copenhagen (23:00 UTC): a new day, from 0
  now = Date.UTC(2026, 11, 31, 23, 5, 0);
  assert.deepEqual([b.today(c.id).day, b.today(c.id).total], ["2027-01-01", 0]);
  b.stop();
});

test("car: a moving car over a car line - out 'kørte' (and who drove, when it's a saved car), in 'kom hjem'", () => {
  const { Pipeline } = require("../src/pipeline");
  const b = new Boundaries({});
  const line = b.create({ sn: CAM, kind: "car", name: "Indkørslen", ...LINE });
  const car = (ys) => ({ frames: ys.map((y) => (y === null ? null : [y - 0.2, 0.4, y, 0.6])), ts: ys.map((_y, i) => i), motion: "left" });
  assert.deepEqual(L.carCrossings(car([0.9, 0.7, 0.5, 0.4]), line, 1000).map((x) => [x.dir, x.at]), [["out", 3000]]);
  assert.deepEqual(L.carCrossings(car([0.4, 0.5, null, 0.8]), line, 0).map((x) => x.dir), ["in"]);
  const moves = [], drives = [];
  const visit = { id: "v1", start: 1e12, cars: [{ plate: "AB12345" }], people: [{ name: "Bo" }], cameras: [CAM] };
  const fake = { boundaries: b, context: () => ({ saved: ["AB12345"] }), visits: { carMove: (id, m) => moves.push([id, m.dir, m.plate, m.name]), drove: (id, d) => drives.push([id, d.names, d.at]), recent: [] } };
  const res = { cars: [car([0.9, 0.7, 0.5, 0.4])], carFrames: [[0, 0, 1, 1]] };
  const got = Pipeline.prototype._carLines.call(fake, visit, { id: "c1", sn: CAM, start: 1e12 }, res);
  assert.deepEqual(got.map((m) => m.dir), ["out"]);
  assert.deepEqual(moves, [["v1", "out", "AB12345", "Indkørslen"]]);
  Pipeline.prototype._drove.call(fake, visit, { id: "c1", sn: CAM, start: 1e12 }, { cars: [{ motion: "parked" }], carFrames: [[0, 0, 1, 1]] }, got[0]);
  assert.deepEqual(drives, [["v1", ["Bo"], 1e12 + 2000]], "who drove: from the line's crossing, even when the car's motion didn't say left");
  // a switched-off car line sees nothing
  b.update(line.id, { enabled: false });
  assert.deepEqual(Pipeline.prototype._carLines.call(fake, visit, { id: "c2", sn: CAM, start: 1e12 }, res), []);
  // the visit shows it
  const v = new Visits({ setTimer: () => 0, clearTimer: () => {}, info: (x) => ({ name: x }) });
  const raw = v.event({ sn: CAM, kind: "vehicle", state: true, at: 1e12 });
  v.carMove(raw.id, { line: line.id, name: "Indkørslen", dir: "in", at: 1e12 + 5000, clip: "c1", plate: "AB12345" });
  v.carMove(raw.id, { line: line.id, name: "Indkørslen", dir: "in", at: 1e12 + 6000, clip: "c1", plate: "AB12345" });
  assert.deepEqual(v.view(v.raw(raw.id)).car_moves, [{ line: line.id, name: "Indkørslen", dir: "in", at: 1e12 + 6000, plate: "AB12345" }], "once per line and clip");
});

test("the moving cars' paths are kept for a car line's editor (apart from the persons')", () => {
  const b = new Boundaries({ now: () => 1e12 });
  b.record(CAM, "c1", 1e12 - 5000, [{ path: pathOf(OUT) }], null, [{ frames: [[0.6, 0.4, 0.9, 0.6], null, [0.3, 0.4, 0.5, 0.6]], ts: [0, 1, 2] }]);
  assert.equal(b.paths(CAM).length, 1);
  const cars = b.paths(CAM, { cars: true });
  assert.equal(cars.length, 1);
  assert.deepEqual(cars[0].feet, [[0.5, 0.9], null, [0.5, 0.5]]);
  b.stop();
});

// ---- automatic ----

/** A week of walks out over the drive at about 75 % down (and a few in), on a camera. */
function week(b, sn, n, now, { y0 = 0.95, y1 = 0.45 } = {}) {
  for (let k = 0; k < n; k++) {
    const ys = Array.from({ length: 6 }, (_v, i) => y0 + ((y1 - y0) * i) / 5);
    b.record(sn, `w${k}`, now - (n - k) * 3600e3, [{ path: pathOf(k % 4 === 3 ? [...ys].reverse() : ys, 0.3 + (k % 5) * 0.08) }]);
  }
}

test("the suggestion: once, after a week of walks, on a camera watching outside - and never again after Nej tak", () => {
  let now = Date.UTC(2026, 11, 20);
  const b = new Boundaries({ now: () => now, cams: () => [DOOR, CAM], roles: () => ({ [CAM]: "outside_in" }) });
  const told = [];
  b.on("suggest", (s) => told.push(s));
  week(b, CAM, 12, now);
  week(b, DOOR, 20, now);
  assert.equal(b.check(), null, "not a week yet");
  now += 8 * 864e5;
  week(b, CAM, 12, now);
  const s = b.check();
  assert.ok(s, "suggested");
  assert.equal(s.sn, CAM, "the camera watching outside first");
  assert.ok(s.caught >= 5);
  assert.equal(told.length, 1);
  assert.equal(b.check(), null, "only once");
  assert.equal(b.pending().sn, CAM);
  b.answer("sent");
  assert.equal(b.pending().sent, true);
  b.answer("refuse");
  assert.equal(b.pending(), null);
  now += 30 * 864e5;
  week(b, CAM, 12, now);
  assert.equal(b.check(), null, "refused: never again");
  assert.equal(told.length, 1);
  b.stop();
});

test("the suggestion used ('Brug den'): a home line from it; switched off or a home line drawn: none", () => {
  let now = Date.UTC(2026, 11, 20);
  const make = (o = {}) => new Boundaries({ now: () => now, cams: () => [CAM], ...o });
  let b = make();
  week(b, CAM, 10, now);
  now += 8 * 864e5;
  week(b, CAM, 10, now);
  assert.ok(b.check());
  const line = b.answer("use");
  assert.deepEqual([line.kind, line.sn], ["home", CAM]);
  assert.deepEqual(b.active(), [CAM]);
  assert.equal(b.pending(), null);
  b.stop();
  now = Date.UTC(2026, 11, 20);
  b = make();
  b.setAuto({ suggest: false });
  week(b, CAM, 10, now); now += 8 * 864e5; week(b, CAM, 10, now);
  assert.equal(b.check(), null, "switched off");
  b.stop();
  now = Date.UTC(2026, 11, 20);
  b = make();
  b.create({ sn: CAM, kind: "home", ...LINE });
  week(b, CAM, 10, now); now += 8 * 864e5; week(b, CAM, 10, now);
  assert.equal(b.check(), null, "a home line already");
  b.stop();
});

test("the weekly re-check (off by default): a home line catching under half the walks out gets a better one offered", () => {
  let now = Date.UTC(2026, 11, 20);
  const b = new Boundaries({ now: () => now, cams: () => [CAM] });
  b.setAuto({ suggest: false });
  const h = b.create({ sn: CAM, kind: "home", points: [[0.1, 0.2], [0.9, 0.2]], out: -1 });  // (high up: the walks never get there)
  week(b, CAM, 16, now);
  b.check();
  assert.equal(b.line(h.id).better, null, "off: nothing");
  b.setAuto({ recheck: true });
  b.check();
  const better = b.line(h.id).better;
  assert.ok(better && better.caught > better.was, JSON.stringify(better));
  now += 864e5;
  b.check();
  assert.ok(b.line(h.id).better, "kept until dismissed");
  b.dismissBetter(h.id);
  assert.equal(b.line(h.id).better, null);
  now += 5 * 864e5;
  b.check();
  assert.equal(b.line(h.id).better, null, "the next check a week after the last");
  now += 864e5;
  week(b, CAM, 16, now);  // (this week's walks - last week's are gone after 7 days)
  b.check();
  assert.ok(b.line(h.id).better, "a week on: checked again");
  b.update(h.id, { points: better.points, out: better.out });
  assert.equal(b.line(h.id).better, null, "the line moved: the badge goes");
  b.stop();
});

// a picture with something in it (as boundary.test.js's scene), shifted sx/sy pixels
const W = 416, H = 234;
function scene(sx = 0, sy = 0) {
  const rgb = Buffer.alloc(W * H * 3);
  const blobs = [[60, 40, 30, 200], [200, 90, 45, 60], [330, 160, 35, 230], [120, 180, 25, 30], [280, 40, 20, 140], [380, 70, 28, 90], [30, 140, 22, 180]];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const X = x - sx, Y = y - sy;
    let v = 80 + 30 * Math.sin(X / 23) * Math.cos(Y / 31);
    for (const [bx, by, r, c] of blobs) if ((X - bx) ** 2 + (Y - by) ** 2 < r * r) v = c;
    const i = 3 * (y * W + x);
    rgb[i] = rgb[i + 1] = rgb[i + 2] = Math.max(0, Math.min(255, v));
  }
  return rgb;
}

test("auto pan-tilt: a fixed camera whose frames moved against its picture in two clips turns - unless set by hand", () => {
  const b = new Boundaries({ model: () => "T8160" });
  b.create({ sn: CAM, kind: "home", ...LINE });
  b.setRef(CAM, "day", scene(), W, H);
  assert.equal(b.ptzOf(CAM), false);
  const still = [scene(), scene(), scene()];
  b.aligner(CAM)(still, null, null, W, H);
  b.aligner(CAM)(still, null, null, W, H);
  assert.equal(b.ptzOf(CAM), false, "standing still: no");
  const turned = [scene(), scene(40, 0), scene(60, 8)];
  assert.deepEqual(b.aligner(CAM)(turned, null, null, W, H), [[0, 0], [0, 0], [0, 0]], "(this clip still as a fixed camera)");
  assert.equal(b.ptzOf(CAM), false, "one clip: not yet");
  b.aligner(CAM)(turned, null, null, W, H);
  assert.equal(b.ptzOf(CAM), true, "two clips turned: it turns");
  assert.equal(b.list()[0].ptz_by, "auto");
  const offs = b.aligner(CAM)([scene(26, 0)], null, null, W, H);
  assert.ok(offs[0] && Math.abs(offs[0][0] - 26 / W) < 0.03, "now matched per frame");
  // set by hand (off): never changed by itself again
  b.setPtz(CAM, false);
  b.aligner(CAM)(turned, null, null, W, H);
  b.aligner(CAM)(turned, null, null, W, H);
  assert.equal(b.ptzOf(CAM), false);
  // and switched off in Automatisk: nothing either
  const c = new Boundaries({ model: () => "T8160" });
  c.setAuto({ ptz: false });
  c.create({ sn: CAM, kind: "home", ...LINE });
  c.setRef(CAM, "day", scene(), W, H);
  c.aligner(CAM)(turned, null, null, W, H);
  c.aligner(CAM)(turned, null, null, W, H);
  assert.equal(c.ptzOf(CAM), false);
});

// ---- the editor's dots and playback ----

test("the editor's dots: where each walk crossed, faint ones for near misses; a walk's place along its time", () => {
  const paths = [{ id: "a", at: 1000, t: [0, 1, 2, 3], feet: [[0.5, 0.9], [0.5, 0.7], [0.5, 0.5], [0.5, 0.4]], name: "Bo" },
                 { id: "b", at: 2000, feet: [[0.3, 0.9], [0.3, 0.63]] }];
  const d = geo.dots(paths, LINE);
  assert.equal(d.length, 2);
  assert.deepEqual([d[0].dir, d[0].name, d[0].x, Math.round(d[0].y * 100) / 100, d[0].at], ["out", "Bo", 0.5, 0.6, 3000]);
  assert.equal(d[1].near, true);
  assert.deepEqual(geo.along(paths[0], 0.5), [0.5, 0.6]);
  assert.deepEqual(geo.along(paths[0], 0), [0.5, 0.9]);
  assert.deepEqual(geo.along(paths[0], 1), [0.5, 0.4]);
});

// ---- the page ----

test("the page: /api/lines - made, changed, switched off, deleted; Automatisk; the suggestion answered", async () => {
  const { make } = require("./fake-ui");
  const dir = tmp();
  const f = make({ dir });
  const port = await f.ui.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${port}`;
  const call = async (p, o = {}) => { const r = await fetch(base + p, { ...o, headers: { "content-type": "application/json" } }); return { status: r.status, body: await r.json().catch(() => null) }; };
  try {
    const sn = f.cams[1].sn;
    let r = await call("/api/lines");
    assert.deepEqual([r.body.lines, r.body.auto], [[], { suggest: true, recheck: false, ptz: true }]);
    assert.equal((await call("/api/lines", { method: "POST", body: JSON.stringify({ sn: "NOSUCHCAM01", kind: "home", ...LINE }) })).status, 404);
    r = await call("/api/lines", { method: "POST", body: JSON.stringify({ sn, kind: "count", name: "Stien", ...LINE }) });
    assert.equal(r.status, 200);
    const id = r.body.line.id;
    assert.deepEqual([r.body.line.kind, r.body.line.count.total], ["count", 0]);
    assert.ok(fs.existsSync(path.join(dir, "boundary", `${sn}-day.jpg`)), "the camera's picture kept");
    assert.equal((await call("/api/lines", { method: "POST", body: JSON.stringify({ sn, kind: "home", ...LINE }) })).status, 200);
    assert.equal((await call("/api/lines", { method: "POST", body: JSON.stringify({ sn, kind: "home", ...LINE }) })).status, 409);
    r = await call(`/api/lines/${id}`, { method: "PUT", body: JSON.stringify({ enabled: false }) });
    assert.equal(r.body.line.enabled, false);
    assert.equal((await call(`/api/lines/${id}`, { method: "PUT", body: JSON.stringify({ points: [[0.5, 0.5]] }) })).status, 400);
    const st = await call("/api/state");
    assert.equal(st.body.lines.length, 2);
    assert.deepEqual(st.body.cameras.find((c) => c.sn === sn).boundary.points, LINE.points, "the camera's home line, as before");
    r = await call("/api/lines/auto", { method: "PUT", body: JSON.stringify({ recheck: true, ptz: false }) });
    assert.deepEqual(r.body.auto, { suggest: true, recheck: true, ptz: false });
    assert.deepEqual((await call("/api/lines/suggestion", { method: "POST", body: JSON.stringify({ answer: "refuse" }) })).body, { line: null }, "(none waiting)");
    assert.equal((await call(`/api/lines/${id}`, { method: "DELETE" })).status, 200);
    assert.equal((await call(`/api/lines/${id}`, { method: "DELETE" })).status, 404);
    assert.equal((await call("/api/lines")).body.lines.length, 1);
  } finally { f.rt.boundaries.stop(); await f.ui.close(); }
});
