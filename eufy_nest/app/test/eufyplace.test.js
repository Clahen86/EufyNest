"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { FaceBank } = require("../src/facebank");
const { normalize } = require("../src/faceprint");
const { Faces } = require("../src/faces");
const { ClipStore } = require("../src/clips");
const { Pipeline } = require("../src/pipeline");

// prints far apart per seed (31, 77, 5 are mutually below the threshold), a little noise per picture
const print = (seed, noise = 0) => normalize(Array.from({ length: 128 }, (_v, i) => Math.sin(seed * 7 + i) + noise * Math.cos(i * 3 + seed)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-eufy-"));

/** A visit with faces of the given seeds (size 120, clear) - nobody taught. */
function setup(seeds, { taught = {} } = {}) {
  const dir = tmp();
  const store = new ClipStore(dir);
  const bank = new FaceBank(dir);
  for (const [n, sd] of Object.entries(taught)) bank.add(n, print(sd));
  const faces = new Faces({ store, bank, dataDir: dir, printer: async () => null });
  faces.configure({ enabled: true });
  const v = faces._v("v1");
  seeds.forEach((sd, i) => {
    fs.writeFileSync(store.file(`c1-face-${i}`, "jpg"), "jpg");
    const m = Object.entries(taught).find(([, x]) => x === sd);
    faces._push(v, `c1-face-${i}`, print(sd, 0.02), false, 120, m ? m[0] : null, 0.95, null, 9);
  });
  return { dir, store, bank, faces, v };
}

test("Eufy's picture puts its name on exactly that face - of two unknown faces", () => {
  const s = setup([31, 77]);
  s.faces.eufy("v1", null, "Bo");
  assert.equal(s.faces.eufyPicture("v1", "Bo", [{ print: print(77, 0.04), size: 110 }]), true);
  const r = s.faces.place("v1", { persons: 2 });
  assert.equal(r.how, "picture");
  assert.deepEqual(s.faces.facesOf("v1").map((f) => f.name), [null, "Bo"], "the second face is Bo - not the first");
  assert.equal(r.teach.length, 1, "a close match: safe to learn from");
  // two faces in Eufy's picture: it doesn't say which - not used
  assert.equal(s.faces.eufyPicture("v1", "Bo", [{ print: print(31), size: 100 }, { print: print(77), size: 100 }]), false);
});

test("elimination: the built-in engine knows one face, Eufy's name goes to the other", () => {
  const s = setup([31, 77], { taught: { Anna: 31 } });
  s.faces.eufy("v1", null, "Bo");
  const r = s.faces.place("v1", { persons: 2 });
  assert.equal(r.how, "elimination");
  assert.deepEqual(s.faces.facesOf("v1").map((f) => f.name), ["Anna", "Bo"]);
  assert.equal(r.teach.length, 0, "elimination isn't learnt from by itself");
});

test("still ambiguous: no guess - 'Eufy: Bo – which face?' and 'Who is it?' stays open", () => {
  const s = setup([31, 77]);
  s.faces.eufy("v1", null, "Bo");
  const r = s.faces.place("v1", { persons: 2 });
  assert.equal(r.how, "open");
  assert.deepEqual(s.faces.facesOf("v1").map((f) => f.name), [null, null], "no face got the name");
  const people = s.faces.people("v1");
  assert.deepEqual(people.map((p) => [p.name, !!p.open]), [["Bo", true], [null, false]], "Bo (open) and one unknown");
  assert.equal(s.faces.teachable("v1"), true);
});

test("a single person named by Eufy: learnt automatically (marked Eufy's), not again within the hour; 'Not Bo?' undoes it", () => {
  const s = setup([31]);
  s.faces.eufy("v1", null, "Bo");
  const r = s.faces.place("v1", { persons: 1 });
  assert.equal(r.how, "single");
  assert.deepEqual(s.faces.autoTeach("v1", r.teach), ["Bo"]);
  assert.equal(s.bank.meta.Bo[0].source, "eufy");
  assert.equal(s.bank.meta.Bo[0].visit, "v1");
  // another visit the same day: not again
  const v2 = s.faces._v("v2");
  fs.writeFileSync(s.store.file("c2-face", "jpg"), "jpg");
  s.faces._push(v2, "c2-face", print(31, 0.03), false, 120, null, 0.95, null, 9);
  s.faces.eufy("v2", null, "Bo");
  assert.deepEqual(s.faces.autoTeach("v2", s.faces.place("v2", { persons: 1 }).teach), [], "not again within the hour (0.26: up to 4 a day)");
  assert.equal(s.bank.removeFrom("v1", "Bo"), 1, "'Ikke Bo?' takes it back like any teach");
});

test("never learnt automatically: a small or blurred face, or two persons on the clip", () => {
  for (const [size, score, persons] of [[40, 0.95, 1], [120, 0.6, 1], [120, 0.95, 2]]) {
    const s = setup([]);
    fs.writeFileSync(s.store.file("c1-face", "jpg"), "jpg");
    s.faces._push(s.v, "c1-face", print(31), false, size, null, score, null, 9);
    s.faces.eufy("v1", null, "Bo");
    const r = s.faces.place("v1", { persons });
    assert.deepEqual(s.faces.autoTeach("v1", r.teach), [], `size ${size}, score ${score}, ${persons} persons`);
  }
});

test("the pipeline: Eufy's picture is printed from a temporary file that is deleted; one log line per visit, no names", async () => {
  const s = setup([31, 77]);
  const visits = Object.assign(new EventEmitter(), { recent: [{ id: "v1", start: Date.now(), cameras: ["DOOR"] }], set: [], people(id, p) { this.set.push(p); }, teachable() {} });
  const bridge = new EventEmitter();
  const p = new Pipeline({ bridge, visits, faces: s.faces });
  let seenFile = null;
  p.detector = { facesInImage: async (file) => { seenFile = file; assert.ok(fs.existsSync(file)); return [{ print: print(31, 0.03), size: 100, score: 0.9 }]; } };
  p.detectOn = () => true;
  const logs = [], orig = console.log;
  console.log = (m) => logs.push(m);
  s.faces.eufy("v1", "DOOR", "Bo");
  await p._eufyPicture({ sn: "DOOR", person: "Bo", at: Date.now(), data: Buffer.from("JPEG") });
  p._place("v1");
  console.log = orig;
  assert.ok(seenFile && !fs.existsSync(seenFile), "Eufy's picture isn't kept");
  assert.deepEqual(s.faces.facesOf("v1").map((f) => f.name)[0], "Bo");
  assert.deepEqual(logs.filter((l) => l.startsWith("eufy's name on visit v1")), ["eufy's name on visit v1: picture match (1 face learnt from it)"], logs.join("\n"));
  assert.ok(!logs.some((l) => /Bo/.test(l)), "no names in the log");
});

test("the bridge passes Eufy's picture on with its name (either order), never for 'Unknown'", async () => {
  const { Bridge } = require("../src/bridge");
  const { FakeClient } = require("./fakeclient");
  const fake = new FakeClient();
  const b = new Bridge({ username: "u", password: "p", dataDir: tmp() }, async () => fake);
  await b.start();
  const got = [];
  b.on("person_picture", (e) => got.push([e.person, e.data.toString()]));
  const pic = (s) => ({ data: Buffer.from(s), type: { ext: "jpg", mime: "image/jpeg" } });
  fake.emit("device property changed", fake.bell, "personName", "Bo");
  fake.emit("device property changed", fake.bell, "picture", pic("A"));
  fake.emit("device property changed", fake.bell, "picture", pic("B"));
  fake.emit("device property changed", fake.bell, "personName", "Anna");
  fake.emit("device property changed", fake.cam, "personName", "Unknown");
  fake.emit("device property changed", fake.cam, "picture", pic("C"));
  assert.deepEqual(got, [["Bo", "A"], ["Anna", "B"]]);
});
