"use strict";
/** 0.25: what home/away per person needs from the add-on - each person's track with its name and clock times, the
 *  phone's "sandsynligvis" name, and the "Brug til HA's personer" setting. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Visits } = require("../src/visits");
const { personTracks } = require("../src/tracks");
const { Faces } = require("../src/faces");
const { ClipStore } = require("../src/clips");
const { applyPhoneHints, withPhone } = require("../src/phonehint");
const { Settings } = require("../src/settings");

const visits = () => {
  const v = new Visits({ setTimer: () => 0, clearTimer: () => {}, info: (sn) => ({ name: sn }) });
  const raw = v.event({ sn: "DOOR", kind: "person", state: true, at: 1e12 });
  return [v, raw.id];
};
const box = (y0, x0, y1, x1) => [y0, x0, y1, x1];

test("a track keeps every box with its second (which way the person went)", () => {
  const frames = [[box(0.3, 0.4, 0.6, 0.5)], [box(0.3, 0.4, 0.7, 0.52)], [box(0.3, 0.4, 0.8, 0.55)]];
  const t = personTracks(frames, [0, 0.25, 0.5]);
  assert.equal(t.length, 1);
  assert.deepEqual(t[0].path.map((p) => p.t), [0, 0.25, 0.5]);
  assert.deepEqual(t[0].path[2].box, frames[2][0]);
});

test("the visit tells each person's track: size, centre, feet, the border, clock times - and the face's name on it", () => {
  const [v, id] = visits();
  const anna = [box(0.3, 0.4, 0.6, 0.5), box(0.3, 0.4, 0.7, 0.52), box(0.3, 0.4, 0.99, 0.56)];  // (towards: at the border at last)
  const bo = [box(0.2, 0.1, 0.5, 0.2), box(0.25, 0.12, 0.45, 0.18)];
  const people = personTracks([[anna[0], bo[0]], [anna[1], bo[1]], [anna[2]]], [0, 1, 2]);
  // the face found on Anna's person box (frame 1) - the same clip, second and box
  v.faceSpots = () => [{ file: "c1-person", t: 1, box: anna[1], name: "Anna" }];
  v.detected(id, "DOOR", { labels: {}, people }, { id: "c1", start: 1e12 + 3000 });
  const pt = v.view(v.raw(id)).person_tracks;
  assert.equal(pt.length, 2);
  const a = pt.find((t) => t.name === "Anna"), b = pt.find((t) => t.name !== "Anna");
  assert.ok(a && b && b.name === null, "Bo's track has no face: no name");
  assert.equal(a.first, 1e12 + 3000);
  assert.equal(a.last, 1e12 + 5000, "the clip's recording start + the frame's second");
  assert.deepEqual(a.edges, [false, false, true]);
  assert.equal(a.edge_end, true);
  assert.equal(a.areas.length, 3);
  assert.ok(a.areas[2] > a.areas[0]);
  assert.deepEqual(a.centers[0], [0.45, 0.45]);
  assert.deepEqual(a.bottoms, [0.6, 0.7, 0.99]);
  // the faces are in memory only: the name stays on the track after they're gone
  v.faceSpots = () => [];
  assert.equal(v.view(v.raw(id)).person_tracks.find((t) => t.first === a.first && t.edge_end).name, "Anna");
  v.stop();
});

test("a face's person box is kept with it (spotsOf) - only for a face with a name", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-pres-"));
  const store = new ClipStore(dir);
  fs.writeFileSync(store.file("c1-person", "jpg"), "jpg");
  const fetchFn = async (url) => ({ status: 200, json: async () => (url.includes("/recognize") ? { result: [{ subjects: [{ subject: "Anna", similarity: 0.95 }] }] } : {}) });
  const faces = new Faces({ store, fetchFn, cropFn: async (_f, _b, out) => { fs.writeFileSync(out, "crop"); return true; } });
  faces.configure({ enabled: true, url: "http://cf:8000/", key: "k", threshold: 0.85, cameras: {} });
  await faces.clip("v1", "DOOR", [{ area: 0.04, box: [0.3, 0.4, 0.8, 0.5], frame: 1, file: "c1-person" }]);
  assert.deepEqual(faces.spotsOf("v1"), [{ file: "c1-person", t: 1, box: [0.3, 0.4, 0.8, 0.5], name: "Anna" }]);
  assert.deepEqual(faces.spotsOf("nope"), []);
});

test("the recording's own start (not the late event) is the clip's clock", async () => {
  const { ClipQueue } = require("../src/clips");
  let t = 1e12;
  const timers = [];
  const c = { now: () => t, setTimer: (fn, ms) => { const h = { at: t + ms, fn }; timers.push(h); return h; }, clearTimer: () => {} };
  const run = async (row) => {
    const store = new ClipStore(fs.mkdtempSync(path.join(os.tmpdir(), "en-pres-")), { now: c.now });
    const q = new ClipQueue({ busy: () => false, async find() { return row; }, async save(_sn, _r, file) { fs.writeFileSync(file, "x"); return { bytes: 1, seconds: 8 }; } },
      store, { retryMs: [], settleMs: 1e3, ...c });
    const got = [];
    q.on("clip", (x) => got.push(x));
    q.add({ sn: "T8173P0000000002", start: t, end: t + 5e3, visit: "v1" });
    while (timers.length) { const h = timers.shift(); t = Math.max(t, h.at); await h.fn(); for (let i = 0; i < 5; i++) await new Promise(setImmediate); }
    return got[0];
  };
  const start = t;
  assert.equal((await run({ storage_path: "p", start_time: new Date(start - 4000).toISOString() })).rec_start, start - 4000, "4 s before Eufy's event");
  assert.equal((await run({ storage_path: "p" })).rec_start > 0, true, "no time on the row: the event's");
  assert.equal((await run({ storage_path: "p", start_time: new Date(start - 3600e3).toISOString() })).rec_start > start - 120e3, true, "far off: not trusted");
});

test("'Telefonen kom lige hjem': a maybe name on a visit nobody is sure of - a face always wins", () => {
  const hint = (p) => withPhone(p, "Anna", true);
  assert.deepEqual(hint([{ name: null }]).map((p) => [p.name, p.maybe, p.source]), [["Anna", true, "phone"]], "the unknown becomes 'sandsynligvis Anna'");
  assert.equal(hint([{ name: "Bo", maybe: false }]), null, "a sure name: left alone");
  assert.equal(hint([{ name: "Bo", maybe: true, source: "builtin" }]), null, "a face's own guess wins");
  assert.deepEqual(hint([{ name: "Bo", maybe: true, source: "hints" }]).map((p) => p.source), ["phone"], "a phone beats a habit");
  assert.deepEqual(hint([]).map((p) => p.name), ["Anna"]);
  assert.equal(withPhone([], "Anna", false), null, "nobody seen at all: nothing");
  const [v, id] = visits();
  v.people(id, [{ name: null, source: "eufy", confidence: 0, maybe: false }]);
  assert.deepEqual(applyPhoneHints(v, { [id]: "Anna", nope: "Bo" }), [id]);
  const p = v.view(v.raw(id)).people;
  assert.deepEqual(p.map((x) => [x.name, x.maybe]), [["Anna", true]]);
  assert.deepEqual(v.view(v.raw(id)).names, [], "a maybe is never a sure name");
  v.people(id, [{ name: null }]);
  assert.deepEqual(applyPhoneHints(v, { [id]: "Anna" }), [], "once per visit");
  v.stop();
});

test("'Brug til HA's personer': off by default, needs home/away (and turns it on)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-pres-"));
  const s = new Settings(dir);
  assert.equal(s.get().presence_persons, false);
  s.set({ presence_persons: true });
  const g = s.get();
  assert.ok(g.presence_persons && g.presence && g.faces && g.detect && g.clips);
  assert.throws(() => s.set({ presence: false }), (e) => e.code === "needed" && e.blocked.presence.includes("presence_persons"));
  s.set({ presence: false, presence_persons: false });
  assert.equal(s.get().presence, false);
  assert.throws(() => s.set({ presence_persons: "yes" }), (e) => e.code === "invalid");
});

test("the People page: home/away with what said it last - 'Hjemme · kamera 10.42', 'Ude · telefon'", () => {
  const src = fs.readFileSync(path.join(__dirname, "../ui/app.js"), "utf8");
  const fn = src.slice(src.indexOf("function presenceText"), src.indexOf("function avatar"));
  const T = { home: "Hjemme", away: "Ude", homeSeen: "Hjemme · sidst set {t} ved {c}", presSrc: { camera: "kamera", phone: "telefon" } };
  // eslint-disable-next-line no-new-func
  const make = (presence) => new Function("S", "t", "fmt", "hhmm", `${fn}; return presenceText;`)({ presence }, T, (s) => s, () => "10.42");
  assert.equal(make({ A: { home: true, source: "camera", since: "2026-12-29T09:42:00Z" } })("A"), "Hjemme · kamera 10.42");
  assert.equal(make({ A: { home: false, source: "phone" } })("A"), "Ude · telefon");
  assert.equal(make({ A: { home: null } })("A"), "");
  assert.equal(make({ A: { home: false } })("A"), "Ude", "an older integration: as before");
  assert.match(src, /presence_persons/);
  assert.match(src, /s\.presence \? toggle\("presence_persons"/, "shown only with home/away on");
});
