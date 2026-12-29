"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { FaceBank } = require("../src/facebank");
const { alignToSface, FACE_MODEL, SAME, TEMPLATE } = require("../src/faceprint");
const { builtinThreshold } = require("../src/faces");

const vec = (k) => Array.from({ length: 128 }, (_v, i) => (i === k ? 1 : 0));

/** A bank file from before 0.24 (no model): two people, prints with small pictures. */
function oldBank() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bank-"));
  fs.mkdirSync(path.join(dir, "faces"));
  const meta = { "Person A": [{ id: "pa1aaaaa", visit: "v1", at: 1 }, { id: "pa2aaaaa", visit: "v2", at: 2 }], "Person B": [{ id: "pb1bbbbb", visit: "v3", at: 3 }] };
  for (const id of ["pa1aaaaa", "pa2aaaaa"]) fs.writeFileSync(path.join(dir, "faces", `${id}.jpg`), "jpg");  // (B's picture is missing)
  fs.writeFileSync(path.join(dir, "faceprints.json"), JSON.stringify({ version: 2, people: { "Person A": [vec(0), vec(1)], "Person B": [vec(2)] }, meta }));
  return dir;
}

test("SFace gets 0-255 as it is (the ONNX file normalises itself)", () => {
  const w = 112, h = 112, rgb = new Uint8Array(w * h * 3).fill(200);
  const out = alignToSface(rgb, w, h, TEMPLATE);
  assert.ok(Math.abs(out[112 * 56 + 56] - 200) < 1e-6);
});

test("the built-in threshold: the old default 0.363 means today's, a chosen one stays", () => {
  assert.strictEqual(SAME, 0.4);
  assert.strictEqual(builtinThreshold(0.363), SAME);
  assert.strictEqual(builtinThreshold(undefined), SAME);
  assert.strictEqual(builtinThreshold(0.45), 0.45);
});

test("an old bank: its prints are never compared, the people stay known and their pictures listed", () => {
  const b = new FaceBank(oldBank());
  assert.deepStrictEqual(b.people, {});
  assert.strictEqual(b.waiting(), 3);
  assert.deepStrictEqual(b.names(), { "Person A": 0, "Person B": 0 });
  assert.strictEqual(b.gallery("Person A").length, 2);
});

test("remake: each print made again from its small picture, the one without a picture is kept, not compared", async () => {
  const dir = oldBank(), b = new FaceBank(dir);
  const seen = [];
  const r = await b.remake(async (file) => { seen.push(path.basename(file)); return { print: vec(9), score: 0.9, norm: 9 }; });
  assert.deepStrictEqual(r, { made: 2, kept: 1 });
  assert.deepStrictEqual(seen.sort(), ["pa1aaaaa.jpg", "pa2aaaaa.jpg"]);
  assert.strictEqual(b.people["Person A"].length, 2);
  assert.ok(!b.people["Person B"]);  // (never compared)
  assert.ok("Person B" in b.names());  // (still known)
  const j = JSON.parse(fs.readFileSync(path.join(dir, "faceprints.json"), "utf8"));
  assert.strictEqual(j.model, FACE_MODEL);
  assert.strictEqual(j.old.length, 1);
  assert.deepStrictEqual(j.old[0].print, vec(2));  // (the old print itself is kept)
  const again = new FaceBank(dir);
  assert.strictEqual(again.waiting(), 0);  // (a start after: nothing to try again ...)
  assert.strictEqual(again.stuck(), 1);    // (... and nothing dropped)
  assert.strictEqual(again.people["Person A"].length, 2);
  assert.strictEqual(await again.remake(async () => ({ print: vec(4) })), null);
});

test("remake: no face found in a picture never deletes it - print and picture stay", async () => {
  const dir = oldBank(), b = new FaceBank(dir);
  const r = await b.remake(async (file) => (file.includes("pa1") ? { print: vec(3), score: 0.9, norm: 9 } : null));
  assert.deepStrictEqual(r, { made: 1, kept: 2 });
  assert.ok(fs.existsSync(path.join(dir, "faces", "pa2aaaaa.jpg")));
  assert.strictEqual(b.stuck(), 2);
  assert.deepStrictEqual(b.gallery("Person A").map((g) => g.id).sort(), ["pa1aaaaa", "pa2aaaaa"]);
  assert.ok(b.gallery("Person A").every((g) => g.picture));
});

test("remake: the engine failing stops it - nothing is lost, it waits for the next time", async () => {
  const dir = oldBank(), b = new FaceBank(dir);
  const r = await b.remake(async () => { throw new Error("no model"); });
  assert.ok(r.stopped);
  assert.strictEqual(b.waiting(), 3);
  // saved as waiting: a new start doesn't take them as new prints
  const again = new FaceBank(dir);
  assert.strictEqual(again.waiting(), 3);
  assert.deepStrictEqual(again.people, {});
});

test("waiting prints follow a delete, a rename and 'Not X?'", () => {
  const b = new FaceBank(oldBank());
  assert.ok(b.rename("Person A", "Person C"));
  assert.deepStrictEqual(Object.keys(b.names()).sort(), ["Person B", "Person C"]);
  assert.strictEqual(b.removeFrom("v1", "Person C"), 1);
  assert.ok(b.removeId("Person C", "pa2aaaaa"));
  assert.ok(b.remove("Person B"));
  assert.strictEqual(b.waiting(), 0);
});

test("a new print in an old bank: saved with the model, the old ones still waiting", () => {
  const dir = oldBank(), b = new FaceBank(dir);
  b.add("Person A", vec(5));
  const again = new FaceBank(dir);
  assert.strictEqual(again.people["Person A"].length, 1);
  assert.strictEqual(again.waiting(), 3);
});
