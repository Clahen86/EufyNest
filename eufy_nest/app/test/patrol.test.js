"use strict";
/** "Natpatrulje" (patrol.js) with a mocked bridge and made-up looks - no camera is turned: the window across midnight,
 *  the interval and its minimum, the skip rules (battery, busy, not everyone home), home again even when a turn or a look
 *  throws, and what is told (an unknown person, a car missing from its home spot - nothing on a normal round).
 *  Names: Anna, Bo, Cy. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const P = require("../src/patrol");
const { Patrol, clean, due, inWindow, windowStart, missingCars, strangers, MIN_EVERY } = P;
const fixes = require("../src/fixes");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-pt-"));
const MIN = 60e3, DAY = 24 * 3600e3;
const SN = "T8173ABCD0001";
// a moment at a wall-clock time in UTC (the tests' zone is "UTC")
const at = (hhmm, day = 10) => Date.UTC(2026, 11, day, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3)));
const SPOT = [0.5, 0.1, 0.8, 0.4];         // the household car's home spot (on the home picture)
const homeSpot = (extra = {}) => ({ box: SPOT, space: "line", days: ["2026-12-07", "2026-12-08", "2026-12-09"], at: at("18:00", 9), ...extra });
const carOn = (box = SPOT) => ({ box, place: box, space: "line", cut: false });

/** A patrol with everything mocked; `calls` records what the camera was told, in order. */
function make({ battery = 80, power = "battery", busy = null, home = true, looks = null, spots = [homeSpot()], cfg = {}, ptz = { pan: true, presets: true },
                now = at("23:30"), moveFail = null, lookFail = null, eyesFail = false } = {}) {
  const calls = [], alerts = [];
  let t = now;
  const p = new Patrol({
    file: path.join(tmp(), "patrol.json"), now: () => t, zone: () => "UTC", sleep: async () => {}, log: () => {},
    cams: () => [{ sn: SN, name: "Fordør", battery, power, ptz }],
    busy: typeof busy === "function" ? busy : () => busy,
    home: () => home, household: () => ["Anna", "Bo", "Cy"],
    move: {
      preset: async (sn, n) => { calls.push(`preset ${n}`); if (moveFail && moveFail(`preset ${n}`)) throw new Error("the camera didn't answer"); },
      pan: async (sn, d) => { calls.push(`pan ${d}`); if (moveFail && moveFail(`pan ${d}`)) throw new Error("the camera didn't answer"); },
    },
    eyes: { open: async () => { if (eyesFail) throw new Error("the camera didn't start"); calls.push("open"); let n = 0;
                                return { snap: async () => `snap${n++}`, close: () => calls.push("close") }; } },
    look: async (sn, file, info) => {
      calls.push(`look ${info.pos}`);
      if (lookFail && lookFail(info)) throw new Error("the detector failed");
      return looks ? looks(info) : { ok: true, persons: [], cars: info.pos === "home" ? [carOn()] : [] };
    },
    spots: () => spots, keep: (file, id) => id,
  });
  p.on("alert", (a) => alerts.push(a));
  p.set({ on: true, cams: { [SN]: { mode: "presets", positions: ["p1", "p2"] } }, ...cfg });
  return { p, calls, alerts, set: (v) => { t = v; } };
}

// ---------- the schedule ----------

test("the window across midnight: 23:00-06:00 holds 23:00 and 05:59, not 06:00 or 22:59; a day window works too", () => {
  const m = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  for (const s of ["23:00", "23:59", "00:00", "03:00", "05:59"]) assert.ok(inWindow(m(s), "23:00", "06:00"), s);
  for (const s of ["06:00", "12:00", "22:59"]) assert.ok(!inWindow(m(s), "23:00", "06:00"), s);
  assert.ok(inWindow(m("13:00"), "12:00", "14:00"));
  assert.ok(!inWindow(m("14:00"), "12:00", "14:00"));
  // the window began last evening when it's 02:00 - and this evening at 23:10
  assert.equal(windowStart(at("02:00", 11), "23:00", "06:00", "UTC"), at("23:00", 10));
  assert.equal(windowStart(at("23:10", 10), "23:00", "06:00", "UTC"), at("23:00", 10));
  assert.equal(windowStart(at("12:00", 10), "23:00", "06:00", "UTC"), null);
});

test("the interval: the first round at the window's start, then every 30 min - none outside the window", () => {
  const s = { start: "23:00", end: "06:00", every: 30 };
  assert.ok(due(at("23:00"), 0, s, "UTC"));
  assert.ok(due(at("23:00"), at("05:50"), s, "UTC"), "last night's round doesn't hold tonight's first");
  assert.ok(!due(at("23:20"), at("23:00"), s, "UTC"));
  assert.ok(due(at("23:30"), at("23:00"), s, "UTC"));
  assert.ok(due(at("00:10", 11), at("23:40"), s, "UTC"), "across midnight");
  assert.ok(!due(at("06:00", 11), at("05:00", 11), s, "UTC"), "the window is over");
  assert.ok(!due(at("18:00"), 0, s, "UTC"));
});

test("the interval: 30 min by default, 15 at the least - under it is refused, the defaults are off and 23:00-06:00", () => {
  const d = clean({});
  assert.equal(d.on, false);
  assert.equal(d.start, "23:00");
  assert.equal(d.end, "06:00");
  assert.equal(d.every, 30);
  assert.equal(d.all_home, false);
  assert.equal(MIN_EVERY, 15);
  assert.equal(clean({ every: 15 }).every, 15);
  assert.throws(() => clean({ every: 10 }), (e) => e.code === "invalid" && e.keys.includes("every"));
  assert.throws(() => clean({ start: "25:00" }), (e) => e.keys.includes("start"));
  assert.throws(() => clean({ cams: { [SN]: { mode: "presets", positions: ["l1"] } } }), (e) => e.keys.includes("cams"));
  // (a setting kept below the minimum by hand still waits 15 minutes)
  assert.ok(!due(at("23:10"), at("23:00"), { start: "23:00", end: "06:00", every: 5 }, "UTC"));
  // steps are kept left to right, at most 3
  assert.deepEqual(clean({ cams: { [SN]: { mode: "steps", positions: ["r2", "l1"] } } }).cams[SN].positions, ["l1", "r2"]);
  assert.throws(() => clean({ cams: { [SN]: { mode: "steps", positions: ["l1", "l2", "r1", "r2"] } } }));
});

test("tick: off does nothing; on runs the round when due and not again until the interval has passed", async () => {
  const { p, calls, set } = make({ now: at("23:00") });
  p.set({ on: false });
  assert.deepEqual(await p.tick(), []);
  p.set({ on: true });
  assert.equal((await p.tick()).length, 1);
  set(at("23:15"));
  assert.deepEqual(await p.tick(), []);
  set(at("23:30"));
  assert.equal((await p.tick()).length, 1);
  assert.equal(calls.filter((c) => c === "open").length, 2);
  set(at("12:00", 11));
  assert.deepEqual(await p.tick(), [], "daytime: no round");
});

test("the settings are kept in /data and read again", () => {
  const dir = tmp(), file = path.join(dir, "patrol.json");
  const p = new Patrol({ file, log: () => {} });
  p.set({ on: true, start: "22:30", end: "05:00", every: 45, all_home: true, cams: { [SN]: { mode: "steps", positions: ["l1", "r1"] } } });
  const again = new Patrol({ file, log: () => {} });
  assert.deepEqual(again.settings(), { on: true, start: "22:30", end: "05:00", every: 45, all_home: true,
                                       cams: { [SN]: { on: true, mode: "steps", positions: ["l1", "r1"] } } });
});

// ---------- the skip rules ----------

test("skipped: battery under 30 % (a mains camera never), busy, not everyone home - the camera is never touched", async () => {
  for (const [o, why] of [[{ battery: 29 }, "battery"], [{ busy: "live" }, "live"], [{ busy: "recording" }, "recording"],
                          [{ busy: "visit" }, "visit"]]) {
    const { p, calls } = make(o);
    const r = await p.round(SN);
    assert.equal(r.result, "skipped");
    assert.equal(r.why, why);
    assert.deepEqual(calls, [], `${why}: nothing was asked of the camera`);
    assert.equal(p.summary().last.why, why, "the section shows why");
  }
  const mains = make({ battery: 5, power: "mains" });
  assert.equal((await mains.p.round(SN)).result, "ok", "a mains camera's battery figure doesn't count");
  const ok30 = make({ battery: 30 });
  assert.equal((await ok30.p.round(SN)).result, "ok", "30 % is enough");
  const noBattery = make({ battery: null });
  assert.equal((await noBattery.p.round(SN)).result, "ok", "no battery reported: it runs");
});

test("skipped: 'kun når alle er hjemme' - not everyone home, or not known; off, it runs anyway", async () => {
  for (const [home, why] of [[false, "not_home"], [null, "home_unknown"]]) {
    const { p, calls } = make({ home, cfg: { all_home: true } });
    const r = await p.round(SN);
    assert.equal(r.why, why);
    assert.deepEqual(calls, []);
  }
  const all = make({ home: true, cfg: { all_home: true } });
  assert.equal((await all.p.round(SN)).result, "ok");
  const off = make({ home: false });
  assert.equal((await off.p.round(SN)).result, "ok");
});

test("a visit opening during the round: no more turning - straight home", async () => {
  let n = 0;
  const { p, calls } = make({ busy: (sn, o) => (o && o.patrol && ++n > 1 ? "visit" : null) });
  const r = await p.round(SN);
  assert.equal(r.stopped, "visit");
  assert.deepEqual(calls, ["open", "look home", "preset 1", "look p1", "preset 0", "look home", "close"]);
});

// ---------- home again ----------

test("a normal round: home look, each preset, back to preset 0, home look, the stream closed", async () => {
  const { p, calls, alerts } = make();
  const r = await p.round(SN);
  assert.equal(r.result, "ok");
  assert.deepEqual(calls, ["open", "look home", "preset 1", "look p1", "preset 2", "look p2", "preset 0", "look home", "close"]);
  assert.equal(alerts.length, 0);
});

test("steps: turned step by step and the same number back", async () => {
  const { p, calls } = make({ cfg: { cams: { [SN]: { mode: "steps", positions: ["l2", "r1"] } } } });
  await p.round(SN);
  assert.deepEqual(calls.filter((c) => c.startsWith("pan")), ["pan left", "pan left", "pan right", "pan right", "pan right", "pan left"]);
});

test("home again when a turn throws, when a look throws, and with steps half-way", async () => {
  const a = make({ moveFail: (c) => c === "preset 2" });
  const r = await a.p.round(SN);
  assert.equal(r.result, "error");
  assert.equal(a.calls.at(-2), "preset 0", "turned home after the failed turn");
  assert.equal(a.calls.at(-1), "close");
  assert.equal(a.p.running, null);

  const b = make({ lookFail: (i) => i.pos === "p1" });
  assert.equal((await b.p.round(SN)).result, "error");
  assert.deepEqual(b.calls.slice(-2), ["preset 0", "close"]);

  const c = make({ cfg: { cams: { [SN]: { mode: "steps", positions: ["r2", "r3"] } } }, lookFail: (i) => i.pos === "r2" });
  await c.p.round(SN);
  assert.deepEqual(c.calls.filter((x) => x.startsWith("pan")), ["pan right", "pan right", "pan left", "pan left"], "two steps out, two back");
});

test("home again: the first try to turn home fails - tried once more; both fail - said in the log and the section", async () => {
  let n = 0;
  const a = make({ moveFail: (c) => c === "preset 0" && ++n === 1 });
  const r = await a.p.round(SN);
  assert.equal(a.calls.filter((c) => c === "preset 0").length, 2);
  assert.ok(!r.home_failed);
  const b = make({ moveFail: (c) => c === "preset 0" });
  const r2 = await b.p.round(SN);
  assert.equal(r2.result, "error");
  assert.ok(r2.home_failed);
  assert.ok(b.p.summary().last.home_failed);
});

test("the stream didn't start: nothing turned, nothing to turn back, the round failed", async () => {
  const { p, calls } = make({ eyesFail: true });
  const r = await p.round(SN);
  assert.equal(r.result, "error");
  assert.deepEqual(calls, []);
  assert.equal(p.running, null);
});

// ---------- what is told ----------

test("a normal round tells nothing: the household's sure faces, the car on its spot, nobody at all", async () => {
  const { p, alerts } = make({ looks: (i) => ({ ok: true, persons: i.pos === "p1" ? [{ box: [0.2, 0.2, 0.7, 0.3], name: "Bo" }] : [],
                                                cars: i.pos === "home" ? [carOn()] : [] }) });
  const r = await p.round(SN);
  assert.equal(r.result, "ok");
  assert.deepEqual(alerts, []);
});

test("an unknown person is told (no face, a maybe, a name that isn't the household's) - once a night for the same place", async () => {
  const box = [0.2, 0.6, 0.7, 0.7];
  const { p, alerts, set } = make({ looks: (i) => ({ ok: true, persons: i.pos === "p2" ? [{ box }, { box: [0.1, 0.1, 0.5, 0.2], name: "Anna", maybe: true }] : [],
                                                       cars: i.pos === "home" ? [carOn()] : [] }) });
  const r = await p.round(SN);
  assert.equal(r.result, "alert");
  assert.equal(alerts.length, 1);
  assert.deepEqual(alerts[0].findings.map((f) => [f.kind, f.pos]), [["person", "p2"], ["person", "p2"]]);
  assert.equal(alerts[0].findings[0].picture, `${r.id}-0`, "the look's picture kept for the notification");
  set(at("00:00", 11));
  assert.equal((await p.round(SN)).result, "ok", "the same place isn't told twice in one night");
  assert.deepEqual(strangers({ ok: true, persons: [{ box, name: "Dan" }] }, ["Anna", "Bo"]).length, 1, "not the household's name");
});

test("a car missing from its home spot in both home looks is told; seen in one of them, it isn't", async () => {
  const a = make({ looks: () => ({ ok: true, persons: [], cars: [] }) });
  const r = await a.p.round(SN);
  assert.equal(r.result, "alert");
  assert.deepEqual(a.alerts[0].findings.map((f) => f.kind), ["car"]);
  let n = 0;
  const b = make({ looks: (i) => ({ ok: true, persons: [], cars: i.pos === "home" && n++ === 0 ? [carOn()] : [] }) });
  assert.equal((await b.p.round(SN)).result, "ok");
});

test("missing cars: only home spots (3+ days); one driven off before the night doesn't count; an unread look tells nothing", () => {
  const night = at("23:00");
  const empty = { ok: true, cars: [] };
  assert.equal(missingCars([homeSpot({ days: ["2026-12-09"] })], [empty, empty], { since: night }).length, 0, "a fresh spot");
  assert.equal(missingCars([homeSpot({ gone: at("17:00") })], [empty, empty], { since: night }).length, 0, "drove off in the evening");
  assert.equal(missingCars([homeSpot({ gone: at("23:40") })], [empty, empty], { since: night }).length, 1, "drove off at night");
  assert.equal(missingCars([homeSpot()], [empty, { ok: false }], { since: night }).length, 0, "a look the detector didn't read");
  // the car seen a little off its box (the camera's shift): still on its spot
  const near = [0.52, 0.12, 0.81, 0.41];
  assert.equal(missingCars([homeSpot()], [{ ok: true, cars: [carOn(near)] }, empty], { since: night }).length, 0);
});

test("'Forkert' on a person: that place at that position is quiet - the next night too; the fix goes through fixes.js", async () => {
  const box = [0.2, 0.6, 0.7, 0.7];
  const { p, alerts, set } = make({ looks: (i) => ({ ok: true, persons: i.pos === "p1" ? [{ box }] : [], cars: i.pos === "home" ? [carOn()] : [] }) });
  await p.round(SN);
  assert.equal(alerts.length, 1);
  const r = await fixes.fix({ patrol: p }, null, { what: "patrol", visit: alerts[0].id, i: 0 });
  assert.deepEqual(r, { quiet: "person" });
  set(at("23:30", 11));
  assert.equal((await p.round(SN)).result, "ok", "the next night: not told again");
  assert.throws(() => p.wrong("patrol-nope", 0), (e) => e.code === "no_visit");
});

test("'Forkert' on a missing car: that spot is quiet", async () => {
  const { p, alerts, set } = make({ looks: () => ({ ok: true, persons: [], cars: [] }) });
  await p.round(SN);
  p.wrong(alerts[0].id, 0);
  set(at("23:30", 12));
  assert.equal((await p.round(SN)).result, "ok");
  set(at("23:30", 12) + 15 * DAY);
  assert.equal((await p.round(SN)).result, "alert", "after 14 days it is told again");
});

test("summary: the turning camera, its presets and battery, the last round's time and result", async () => {
  const { p } = make();
  assert.equal(p.summary().last, null);
  await p.round(SN);
  const s = p.summary();
  assert.equal(s.cameras[0].sn, SN);
  assert.ok(s.cameras[0].presets);
  assert.equal(s.cameras[0].battery, 80);
  assert.equal(s.last.result, "ok");
  assert.equal(s.last.at, at("23:30"));
  assert.equal(s.log.length, 1);
});

test("a camera without presets can't be set to presets: no round for it", async () => {
  const { p } = make({ ptz: { pan: true, presets: false } });
  await assert.rejects(() => p.round(SN), (e) => e.code === "no_positions");
  void MIN;
});

test("the stream's pictures: opened through Live (its pause let go), snap() gives a copy of a picture newer than the ask, close() lets go", async () => {
  const { EventEmitter } = require("node:events");
  const { StreamEyes } = P;
  const dir = tmp(), seen = { allow: 0, left: 0, killed: 0 };
  let sink = null, out = null;
  const live = { allow: () => { seen.allow += 1; }, open: async (sn, s) => { sink = s; s.on("close", () => { seen.left += 1; }); return {}; } };
  const spawnFn = (_cmd, args) => {
    out = args.at(-1);
    const proc = new EventEmitter();
    proc.stdin = Object.assign(new EventEmitter(), { write: () => fs.writeFileSync(out, "jpeg"), end: () => {} });
    proc.kill = () => { seen.killed += 1; };
    return proc;
  };
  const eyes = new StreamEyes({ live, dir, spawnFn, waitMs: 2000 });
  const sess = await eyes.open(SN);
  assert.equal(seen.allow, 1);
  setTimeout(() => sink.write(Buffer.from("ts")), 50);
  const f = await sess.snap();
  assert.equal(fs.readFileSync(f, "utf8"), "jpeg");
  assert.notEqual(f, out, "a copy - the next picture doesn't overwrite it");
  sess.close();
  assert.equal(seen.left, 1);
  assert.equal(seen.killed, 1);
  assert.ok(!fs.existsSync(out));
  const none = await new StreamEyes({ live, dir, spawnFn, waitMs: 300 }).open(SN);
  await assert.rejects(() => none.snap(), (e) => e.code === "no_picture");
  none.close();
});
