"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Animals } = require("../src/animals");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-animals-"));
// prints: a unit vector per "animal" (seed), a little noise per picture
function print(seed, noise = 0) {
  const v = Array.from({ length: 384 }, (_x, i) => Math.sin(seed * 13.7 + i * 0.91) + noise * Math.cos(i * 7.3 + noise * 100));
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}
function setup() {
  const dir = tmp();
  const clips = path.join(dir, "clips");
  fs.mkdirSync(clips);
  const store = { file: (id, ext = "mp4") => path.join(clips, `${id}.${ext}`) };
  const queue = [];
  const printer = async (_frame, _box, out) => { fs.writeFileSync(out, "JPG"); return { print: queue.shift() }; };
  return { dir, store, queue, a: new Animals({ dataDir: dir, store, printer }) };
}

test("animals: unknown first; named 'Felix' (a cat) it's Felix next time; a cat never matches a dog", async () => {
  const { a, queue, dir, store } = setup();
  queue.push(print(1));
  await a.clip("v1", "v1-1", "/f.jpg", { box: [0, 0, 1, 1], species: "cat" });
  assert.deepEqual(a.of("v1"), [{ name: null, maybe: false, kind: "cat" }]);
  assert.ok(a.teach("v1", 0, "Felix", "cat"));
  assert.equal(a.list()[0].name, "Felix");
  assert.ok(fs.existsSync(a.thumb(a.list()[0].thumbs[0])), "a small picture kept under the name");
  queue.push(print(1, 0.05));
  await a.clip("v2", "v2-1", "/f.jpg", { box: [0, 0, 1, 1], species: "cat" });
  assert.equal(a.of("v2")[0].name, "Felix");
  queue.push(print(1, 0.05));
  await a.clip("v3", "v3-1", "/f.jpg", { box: [0, 0, 1, 1], species: "dog" });
  assert.equal(a.of("v3")[0].name, null, "a dog isn't Felix the cat");
  queue.push(print(9));
  await a.clip("v4", "v4-1", "/f.jpg", { box: [0, 0, 1, 1], species: "cat" });
  assert.equal(a.of("v4")[0].name, null, "another cat");
  // kept: after a restart the bank and the visits' animals are there
  const b = new Animals({ dataDir: dir, store });
  assert.equal(b.match(print(1, 0.05), "cat").name, "Felix");
  assert.equal(b.of("v4").length, 1);
});

test("animals: the same animal on two cameras of a visit is one; 'Ikke Felix?' takes back what that visit taught", async () => {
  const { a, queue } = setup();
  queue.push(print(1), print(1, 0.02));
  await a.clip("v1", "v1-1", "/f.jpg", { box: [0, 0, 1, 1] });
  await a.clip("v1", "v1-2", "/f.jpg", { box: [0, 0, 1, 1] });
  assert.equal(a.of("v1").length, 1);
  a.teach("v1", 0, "Felix", "cat");
  a.teach("v1", 0, "Felix", "cat");
  assert.equal(a.list()[0].pictures, 2);
  assert.ok(a.correct("v1", 0, "Felix", "Bamse", "dog"));
  assert.deepEqual(a.list().map((x) => [x.name, x.kind, x.pictures]), [["Bamse", "dog", 1]], "Felix's prints from v1 gone (and Felix with them)");
  assert.equal(a.of("v1")[0].name, "Bamse");
  assert.ok(a.rename("Bamse", "Bo-hund") && a.of("v1")[0].name === "Bo-hund");
  assert.ok(a.forget("Bo-hund") && a.of("v1")[0].name === null && !a.list().length);
});

test("an animal taught from a photo is known on its first visit", () => {
  const fs2 = require("node:fs"), os2 = require("node:os"), path2 = require("node:path");
  const dir = fs2.mkdtempSync(path2.join(os2.tmpdir(), "anph-"));
  const crop = path2.join(dir, "c.jpg"); fs2.writeFileSync(crop, "x");
  const { Animals } = require("../src/animals");
  const a = new Animals({ dataDir: dir });
  assert.equal(a.teachPhoto("Rex", "dog", [1, 0, 0], crop), true);
  assert.equal(a.match([1, 0, 0], "dog").name, "Rex");
  assert.equal(a.list()[0].pictures, 1);
  assert.equal(fs2.readdirSync(path2.join(dir, "animals")).length, 1, "its small crop kept for the gallery");
});

test("animals: a sure camera sighting is learnt too (once a day), a 'maybe' isn't; 'Ikke Felix?' takes it back", async () => {
  const { a, queue } = setup();
  queue.push(print(1));
  await a.clip("v1", "v1-1", "/f.jpg", { box: [0, 0, 1, 1], species: "cat" });
  a.teach("v1", 0, "Felix", "cat");
  queue.push(print(1, 0.05), print(1, 0.05));
  await a.clip("v2", "v2-1", "/f.jpg", { box: [0, 0, 1, 1], species: "cat" });
  await a.clip("v3", "v3-1", "/f.jpg", { box: [0, 0, 1, 1], species: "cat" });
  assert.equal(a.of("v3")[0].name, "Felix");
  assert.equal(a.list()[0].pictures, 2, "the first sure sighting of the day learnt, the second not");
  assert.ok(a.correct("v2", 0, "Felix", null));
  assert.equal(a.list()[0].pictures, 1, "the wrong one taken back");
});

test("animals: the thresholds - a look-alike at 0.74 is only 'maybe'", () => {
  const { SURE, MAYBE } = require("../src/animals");
  assert.ok(SURE > 0.74 && MAYBE <= 0.6);
});
