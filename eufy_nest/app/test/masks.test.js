"use strict";
/** "Ignorer områder" (masks.js): the hit test (feet, centre, mostly inside), a turning camera's shift, detect() dropping
 *  what is masked, the visit not made by Eufy's flag alone, the suggestion (never applied by itself) and persistence. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Masks, hitPoly, spotOf, placed } = require("../src/masks");
const { Detector } = require("../src/detect");
const { Visits } = require("../src/visits");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-mk-"));
// the road: a band across the top of the picture (x 0..1, y 0.1..0.3)
const ROAD = [[0, 0.1], [1, 0.1], [1, 0.3], [0, 0.3]];
const out = (list) => ({ num: list.length, ms: 10, classes: list.map((x) => x[0]), scores: list.map((x) => x[1]), boxes: list.flatMap((x) => x[2]) });

test("a person counts by the feet, a car by its centre - and a box mostly inside counts too", () => {
  // boxes are [y0, x0, y1, x1]
  assert.equal(hitPoly(ROAD, [0.05, 0.4, 0.25, 0.5], "person"), true, "feet on the road");
  assert.equal(hitPoly(ROAD, [0.05, 0.4, 0.45, 0.5], "person"), false, "head on the road, feet in the garden");
  assert.equal(hitPoly(ROAD, [0.12, 0.4, 0.26, 0.6], "car"), true, "a car on the road");
  assert.equal(hitPoly(ROAD, [0.32, 0.4, 0.5, 0.6], "car"), false);
  // its centre just outside, most of the box on the road
  assert.equal(hitPoly([[0, 0.1], [1, 0.1], [1, 0.3], [0.5, 0.3], [0.5, 0.2], [0.45, 0.2], [0.45, 0.3], [0, 0.3]], [0.12, 0.3, 0.28, 0.6], "car"), true);
  assert.deepEqual(spotOf([0.1, 0.2, 0.5, 0.4], "animal"), [0.30000000000000004, 0.5]);
  assert.equal(hitPoly([[0, 0], [1, 0]], [0, 0, 1, 1], "car"), false, "under 3 points: no mask");
});

test("a turning camera: the mask moves with the frame's shift; an unknown shift masks nothing", () => {
  const m = new Masks({ ptz: (sn) => sn === "PTZ" });
  m.create({ sn: "PTZ", points: ROAD });
  m.create({ sn: "FIX", points: ROAD });
  const t = m.tester("PTZ");
  assert.equal(t.ptz, true);
  // the view turned: the home picture's content shows 0.2 further down - the road is at y 0.3..0.5 in this frame
  const car = [0.35, 0.4, 0.45, 0.6];
  assert.deepEqual(placed(car, [0, 0.2]).map((n) => Math.round(n * 100) / 100), [0.15, 0.4, 0.25, 0.6]);
  assert.equal(t.test(car, "car", [0, 0.2]), true, "placed back on the home picture: on the road");
  assert.equal(t.test(car, "car", [0, 0]), false, "at home position the same box is in the garden");
  assert.equal(t.test([0.15, 0.4, 0.25, 0.6], "car", null), false, "no shift known: never masked");
  assert.equal(t.test([0.15, 0.4, 0.25, 0.6], "car", undefined), false);
  // a fixed camera: as it is, a shift never applies
  assert.equal(m.tester("FIX").test([0.15, 0.4, 0.25, 0.6], "car", null), true);
  assert.equal(m.tester("FIX").test([0.35, 0.4, 0.45, 0.6], "car", [0, 0.2]), false);
  assert.equal(m.tester("NONE"), null, "a camera without masks: nothing to test");
});

test("on/off per mask: a switched-off mask masks nothing", () => {
  const m = new Masks({});
  const a = m.create({ sn: "A", points: ROAD });
  assert.ok(m.tester("A"));
  m.update(a.id, { enabled: false });
  assert.equal(m.tester("A"), null);
  m.update(a.id, { enabled: true });
  assert.equal(m.tester("A").test([0.12, 0.4, 0.26, 0.6], "car"), true);
  assert.throws(() => m.create({ sn: "A", points: [[0, 0], [1, 1]] }), (e) => e.code === "invalid");
});

test("detect(): a car on the road and a person in the garden - only the person is left; nothing is made of the car", async () => {
  const m = new Masks({});
  m.create({ sn: "A", points: ROAD });
  const road = [0.12, 0.4, 0.26, 0.6], person = [0.4, 0.45, 0.9, 0.55];
  const d = new Detector({ busy: () => false, dense: 0, frames: async () => [1, 2, 3, 4].map(() => Buffer.alloc(3)),
                           infer: async () => out([[2, 0.9, road], [0, 0.9, person]]) });
  const r = await d.detect("clip.mp4", { mask: m.tester("A") });
  assert.deepEqual(Object.keys(r.labels).sort(), ["person"]);
  assert.equal(r.cars.length, 0, "no car track, no plate, no car line");
  assert.deepEqual(r.carFrames.filter(Boolean), []);
  assert.deepEqual(r.masked, { n: 4, labels: ["car"] });
  const plain = await new Detector({ busy: () => false, dense: 0, frames: async () => [1, 2].map(() => Buffer.alloc(3)),
                                     infer: async () => out([[2, 0.9, road], [0, 0.9, person]]) }).detect("clip.mp4");
  assert.deepEqual(Object.keys(plain.labels).sort(), ["car", "person"], "without the mask both");
});

test("detect() on a turning camera: masked only on frames whose shift is known", async () => {
  const m = new Masks({ ptz: () => true });
  m.create({ sn: "P", points: ROAD });
  const shifted = [0.35, 0.4, 0.45, 0.6];  // the car on the road, the view turned 0.2 down
  const d = new Detector({ busy: () => false, dense: 0, frames: async () => [1, 2, 3].map(() => Buffer.alloc(3)),
                           infer: async () => out([[2, 0.9, shifted]]) });
  // frame 0 and 1 matched (turned), frame 2 not known
  const align = () => [[0, 0.2], [0, 0.2], null];
  const r = await d.detect("clip.mp4", { mask: m.tester("P"), align });
  assert.equal(r.masked.n, 2);
  assert.ok(r.labels.car, "the frame without a known shift keeps its car - better than masking the wrong place");
});

test("a visit made only of what an ignored area held: Eufy's own flag for it doesn't make it a person visit", () => {
  const v = new Visits({ info: () => ({ name: "Fordør" }) });
  const a = v.event({ sn: "A", kind: "person", state: true, at: 1 });
  assert.deepEqual(v.view(a).labels, ["person"], "Eufy's person flag");
  v.detected(a.id, "A", { labels: {}, frames: 4, ms: 5 });
  v.masked(a.id, ["person"]);
  assert.deepEqual(v.view(a).labels, []);
  assert.equal(v.view(a).none, true, "nothing: no notification");
  // a person seen elsewhere in the clip still counts
  v.detected(a.id, "A", { labels: { person: { score: 0.9, area: 0.1, box: [0.4, 0.4, 0.9, 0.5], frame: 1 } }, frames: 4, ms: 5 });
  assert.deepEqual(v.view(a).labels, ["person"]);
  v.stop();
});

test("the suggestion: many small far-off detections on visits nobody cared about, several days - offered, never applied", () => {
  let now = Date.UTC(2026, 11, 1, 12);
  const m = new Masks({ now: () => now });
  const visits = [];
  for (let d = 0; d < 5; d++) {
    for (let k = 0; k < 8; k++) {
      const id = `v${d}-${k}`;
      visits.push({ id, people: [], cars: [] });
      // a passing car far off on the road (small), around x 0.6..0.7, y 0.2
      const x = 0.6 + (k % 3) * 0.02;
      m.record("A", id, [{ box: [0.18, x, 0.22, x + 0.05], label: "car" }]);
    }
    now += 24 * 3600e3;
  }
  // one big, close car is never kept for it
  assert.equal(m.record("A", "vbig", [{ box: [0.3, 0.2, 0.9, 0.8], label: "car" }]), 0);
  const s = m.check({ visits, force: true });
  assert.ok(s, "suggested");
  assert.equal(s.sn, "A");
  assert.ok(s.n >= 30 && s.days >= 4);
  assert.equal(m.list().length, 0, "nothing masked until the owner says yes");
  assert.equal(m.tester("A"), null);
  // "Nej tak": that place is never offered again
  assert.equal(m.answer("refuse"), null);
  assert.equal(m.pending(), null);
  assert.equal(m.check({ visits, force: true }), null);
});

test("the suggestion: a place where a visit mattered (a name, a ring) is never offered; 'Brug det' makes the mask", () => {
  let now = Date.UTC(2026, 11, 1, 12);
  const m = new Masks({ now: () => now });
  const visits = [];
  for (let d = 0; d < 5; d++) {
    for (let k = 0; k < 8; k++) {
      const id = `w${d}-${k}`;
      visits.push({ id, people: d === 2 && k === 0 ? [{ name: "Anna" }] : [] });
      m.record("A", id, [{ box: [0.18, 0.6, 0.22, 0.65], label: "person" }]);
    }
    now += 24 * 3600e3;
  }
  assert.equal(m.check({ visits, force: true }), null, "Anna was seen there once: not a place nobody cares about");
  // the same with nobody named: offered - and used
  for (const v of visits) v.people = [];
  const s = m.check({ visits, force: true });
  assert.ok(s);
  const mask = m.answer("use");
  assert.equal(mask.by, "suggest");
  assert.equal(m.tester("A").test([0.18, 0.6, 0.22, 0.65], "person"), true);
});

test("masks and the suggestion's answers are kept in /data", () => {
  const dir = tmp();
  const m = new Masks({ dataDir: dir, ptz: () => false });
  const a = m.create({ sn: "A", name: "Vejen", points: ROAD });
  m.update(a.id, { enabled: false });
  m.setAuto({ suggest: false });
  m.stop();
  const again = new Masks({ dataDir: dir });
  assert.equal(again.list().length, 1);
  assert.equal(again.list()[0].name, "Vejen");
  assert.equal(again.list()[0].enabled, false);
  assert.equal(again.auto().suggest, false);
  assert.ok(again.delete(a.id));
  assert.equal(new Masks({ dataDir: dir }).list().length, 0);
  // switched off: nothing kept for a suggestion
  assert.equal(again.record("A", "v", [{ box: [0.18, 0.6, 0.22, 0.65], label: "car" }]), 0);
});

test("the camera's picture stays while it has a mask, and its frames are placed for the masks without a line", () => {
  const { Boundaries } = require("../src/boundary");
  const b = new Boundaries({ dataDir: null });
  assert.equal(b.aligner("A"), null, "no line, no mask: no shift");
  b.alsoUses = (sn) => sn === "A";
  assert.equal(typeof b.aligner("A"), "function");
  b.stop && b.stop();
});

/* ---------- the neighbour behind the fence: who is told about, and who isn't ---------- */

// the neighbour's garden: right half, down to the top of the fence (y 0.62); our side is below it
const GARDEN = [[0.45, 0.3], [1, 0.3], [1, 0.62], [0.45, 0.62]];
const HIM = [0.4, 0.7, 0.61, 0.76], HIM_LOW = [0.4, 0.7, 0.635, 0.76];   // (the box ends at the fence's top, or jitters under it)
const AT_FENCE = [0.33, 0.6, 0.85, 0.72];                                // on our side, in front of the fence: most of the body over the garden
const AT_DOOR = [0.2, 0.2, 1, 0.5];

test("the fence: he is ignored, anybody on our side is always seen - also right in front of the fence", () => {
  assert.equal(hitPoly(GARDEN, HIM, "person"), true);
  assert.equal(hitPoly(GARDEN, HIM_LOW, "person"), true, "the box's jitter doesn't make him a guest");
  assert.equal(hitPoly(GARDEN, AT_FENCE, "person"), false);
  const small = [0.34, 0.6, 0.74, 0.7];  // 70 % of the body over the garden, the feet on our side
  assert.ok(require("../src/masks").shareInside(small, GARDEN) >= 0.6);
  assert.equal(hitPoly(GARDEN, small, "person"), false, "the feet decide");
  assert.equal(hitPoly(GARDEN, AT_DOOR, "person"), false);
});

/** A doorbell with the garden masked, Eufy's flags and pictures, and what the detection finds on each picture/clip. */
function door({ busy = 0 } = {}) {
  const { EventEmitter } = require("node:events");
  const { Pipeline } = require("../src/pipeline");
  const dir = tmp();
  let now = 1e12;
  const cam = { sn: "BELL", name: "Dør", camera: true, doorbell: true, snapshot_at: 0 };
  const bridge = Object.assign(new EventEmitter(), { device: () => cam, snapshotFile: () => path.join(dir, "snap.jpg") });
  fs.writeFileSync(path.join(dir, "snap.jpg"), "x");
  const visits = new Visits({ info: () => cam, now: () => now, setTimer: () => 0, clearTimer: () => {} });
  const masks = new Masks({ now: () => now });
  masks.create({ sn: "BELL", points: GARDEN });
  visits.hasMask = (sn) => masks.enabledOf(sn).length > 0;
  let found = [];
  const inner = new Detector({ busy: () => false, dense: 0, frames: async () => [1, 2, 3].map(() => Buffer.alloc(3)),
                               infer: async () => out(found.map((b) => [0, 0.9, b])) });
  const detector = { detect: async (f, o) => (busy-- > 0 ? { labels: {}, skipped: "busy" } : inner.detect(f, o)) };
  const faces = { asked: 0, teachable: () => false, people: () => [], fromClip: async () => { faces.asked += 1; } };
  const store = { file: (id, ext = "mp4") => path.join(dir, `${id}.${ext}`) };
  const pipe = new Pipeline({ bridge, visits, store, detector, faces, setTimer: (f) => setTimeout(f, 0), clearTimer: clearTimeout });
  pipe.detectOn = () => true;
  pipe.masks = masks;
  const settle = () => new Promise((r) => setTimeout(r, 30));
  return {
    visits, faces, view: () => visits.view(visits.recent[0]), tick: (s) => { now += s * 1000; },
    flag: (kind = "person") => visits.event({ sn: "BELL", kind, state: true, at: now }),
    picture: async (boxes) => { found = boxes; cam.snapshot_at = now; bridge.emit("snapshot", "BELL"); await settle(); },
    clip: async (boxes, start) => { found = boxes; const v = visits.recent[0];
      pipe._masked(v.id, "BELL", await inner.detect("c.mp4", { mask: masks.tester("BELL") }), now); await settle(); return start; },
  };
}

test("only the neighbour in his garden: unknown until the picture is here, then no person on the visit", async () => {
  const d = door();
  d.flag();
  assert.equal(d.view().mask_wait, "first", "Eufy says person, not where: the notification waits for the look");
  d.tick(2);
  await d.picture([HIM]);
  const v = d.view();
  assert.deepEqual([v.labels, v.kinds.includes("person"), v.masked, v.mask_wait, v.none], [[], false, true, false, true]);
  assert.equal(d.faces.asked, 0, "his face isn't read");
  d.tick(1);
  assert.equal(d.view().masked, true);
});

test("a guest: seen on the picture at once - alone, beside the neighbour, or right at the fence", async () => {
  for (const boxes of [[AT_DOOR], [HIM, AT_DOOR], [AT_FENCE], [HIM, AT_FENCE]]) {
    const d = door();
    d.flag(); d.tick(2);
    await d.picture(boxes);
    const v = d.view();
    assert.deepEqual([v.labels, v.masked, v.mask_wait], [["person"], false, false], JSON.stringify(boxes));
  }
});

test("a guest who comes after the neighbour, in the same visit, is told about", async () => {
  const d = door();
  d.flag(); d.tick(2); await d.picture([HIM]);
  assert.equal(d.view().masked, true);
  d.tick(20); d.flag();
  assert.equal(d.view().masked, false, "a new flag may be somebody else");
  assert.equal(d.view().mask_wait, "again");
  d.tick(2); await d.picture([HIM, AT_DOOR]);
  assert.deepEqual([d.view().labels, d.view().mask_wait], [["person"], false]);
});

test("nobody found on the picture: still unknown, and Eufy's flag stands - a guest is never lost", async () => {
  const d = door();
  d.flag(); d.tick(2); await d.picture([]);
  assert.deepEqual([d.view().labels, d.view().masked, d.view().mask_wait], [["person"], false, "first"]);
  d.tick(40); await d.clip([HIM]);
  assert.deepEqual([d.view().labels, d.view().masked], [[], true], "the clip shows it was only him");
});

test("a ring never waits, and a busy detection is asked again", async () => {
  const d = door();
  d.flag(); d.flag("ring");
  assert.equal(d.view().mask_wait, false);
  const b = door({ busy: 3 });
  b.flag(); b.tick(2); await b.picture([HIM]);
  assert.equal(b.view().masked, true);
});

test("without an ignored area nothing waits; a flag on another camera isn't taken away", async () => {
  const d = door();
  d.visits.hasMask = () => false;
  d.flag();
  assert.equal(d.view().mask_wait, false);
  const v = new Visits({ info: () => ({ name: "x" }) });
  const a = v.event({ sn: "A", kind: "person", state: true, at: 1000 });
  v.event({ sn: "B", kind: "person", state: true, at: 1500 });
  v.masked(a.id, ["person"], "A", 1200);
  assert.deepEqual(v.view(a).labels, ["person"], "B's person may be someone else");
  v.stop();
});
