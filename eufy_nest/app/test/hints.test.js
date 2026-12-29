"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Hints, histogram, overlap } = require("../src/hints");

const px = (r, g, b, n = 64) => Buffer.from(Array.from({ length: n }, () => [r, g, b]).flat());
const at = (h, dayOffset = 0) => new Date(2026, 11, 27 + dayOffset, h, 10).getTime();

test("a colour histogram: the same clothes overlap, other clothes don't", () => {
  const red = histogram(px(200, 30, 30)), red2 = histogram(px(210, 40, 35)), blue = histogram(px(20, 40, 200));
  assert.ok(overlap(red, red2) > 0.9);
  assert.ok(overlap(red, blue) < 0.1);
});

test("height, clothes of the day, habits and the car suggest a name - only when clear; the clothes are forgotten the next day", () => {
  let now = at(8);
  const h = new Hints({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "en-h-")), "hints.json"), now: () => now });
  const tall = [0.1, 0.3, 0.8, 0.5], short = [0.3, 0.3, 0.9, 0.5];
  for (let i = 0; i < 4; i++) {
    h.learn("Anna", { sn: "DOOR", at: at(8), box: tall, hist: histogram(px(200, 30, 30)), plates: ["AB12345"] });
    h.learn("Ida", { sn: "DOOR", at: at(15), box: short, hist: histogram(px(20, 40, 200)) });
  }
  const s = h.suggest(["Anna", "Ida"], { sn: "DOOR", at: at(8), box: [0.11, 0.3, 0.8, 0.5], hist: histogram(px(205, 35, 30)), plates: ["AB12345"] });
  assert.equal(s.name, "Anna");
  assert.ok(s.why.includes("height") && s.why.includes("clothes") && s.why.includes("car"));
  assert.equal(h.suggest(["Anna", "Ida"], { sn: "GARDEN", at: at(12) }), null, "no clear clue: no guess");
  now = at(8, 1);
  const next = h.suggest(["Anna", "Ida"], { sn: "DOOR", at: at(12, 1), hist: histogram(px(205, 35, 30)) });
  assert.equal(next, null, "the next day the red jacket means nothing any more");
  const again = new Hints({ file: h.file, now: () => now });
  assert.equal(again.d.height.Anna.DOOR.length, 4, "kept across restarts");
});

test("gait learnt before 0.24 is let go when the hints load", () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hints-")), "hints.json");
  fs.writeFileSync(file, JSON.stringify({ gait: { "Person A": [{ leg_torso: 1.4, visit: "v1" }] }, height: { "Person A": { DOOR: [0.2] } } }));
  const h = new Hints({ file });
  assert.equal(h.d.gait, undefined);
  assert.deepEqual(h.d.height["Person A"].DOOR, [0.2]);
});

// a camera looking down a path: the further off (feet higher up in the picture) the smaller - an average person's box
// is 0.5 * feet - 0.1 tall; Anna is 10 % taller than that, Bo 15 % shorter
const pathBox = (feet, k) => { const h = (0.5 * feet - 0.1) * k; return [feet - h, 0.4, feet, 0.4 + h / 3]; };

test("height per camera: learnt where people stand, an unknown person judged by their size there - wherever they stand", () => {
  const h = new Hints({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "en-h-")), "hints.json") });
  [0.5, 0.7, 0.9].forEach((f, i) => h.learn("Anna", { sn: "PATH", box: pathBox(f, 1.1), visit: `a${i}` }));
  [0.6, 0.8, 0.95].forEach((f, i) => h.learn("Bo", { sn: "PATH", box: pathBox(f, 0.85), visit: `b${i}` }));
  assert.equal(h.d.size.PATH.length, 6);
  // somewhere neither stood before: their size against the camera's line still tells them apart
  const anna = h.scores(["Anna", "Bo"], { sn: "PATH", box: pathBox(0.55, 1.1) });
  assert.equal(anna[0].name, "Anna");
  assert.ok(anna[0].why.includes("height"));
  assert.ok(anna.find((x) => x.name === "Bo").score < 0, "much smaller than Anna there: not Anna's height");
  const bo = h.scores(["Anna", "Bo"], { sn: "PATH", box: pathBox(0.75, 0.85) });
  assert.equal(bo[0].name, "Bo");
  assert.ok(bo[0].why.includes("height"));
  // too far off to tell (under a tenth of the picture): the height says nothing
  const far = h.scores(["Anna", "Bo"], { sn: "PATH", box: pathBox(0.38, 1.1) });
  assert.ok(far.every((x) => x.score === 0));
  // kept across restarts; "Ikke Bo?" takes Bo's sample back
  const again = new Hints({ file: h.file });
  assert.equal(again.d.size.PATH.length, 6);
  assert.equal(again.unlearn("b2", "Bo"), true);
  assert.equal(again.d.size.PATH.filter((x) => x.n === "Bo").length, 2);
});

test("height per camera: under 5 samples on a camera it is as before (the top of the head, close by)", () => {
  const h = new Hints();
  const tall = [0.1, 0.3, 0.8, 0.5], short = [0.3, 0.3, 0.9, 0.5];
  for (let i = 0; i < 2; i++) h.learn("Anna", { sn: "DOOR", box: tall, visit: `a${i}` });
  h.learn("Anna", { sn: "DOOR", box: tall, visit: "a2" });
  assert.equal(h.d.size.DOOR.length, 3);
  assert.equal(h._sizeModel("DOOR"), null, "3 samples: no camera model yet");
  const s = h.scores(["Anna", "Bo"], { sn: "DOOR", box: [0.11, 0.3, 0.8, 0.5] });
  assert.equal(s[0].name, "Anna");
  assert.ok(s[0].why.includes("height"), "the old clue still speaks");
  assert.equal(h.scores(["Anna"], { sn: "DOOR", box: short })[0].score, -0.6);
  // another camera with 5+ samples has its own model - this one is not touched by it
  for (let i = 0; i < 5; i++) h.learn("Bo", { sn: "PATH", box: pathBox(0.5 + i * 0.1, 0.85), visit: `p${i}` });
  assert.ok(h._sizeModel("PATH"));
  assert.equal(h._sizeModel("DOOR"), null);
});

test("height per camera: a doorbell's close-up (feet always cut at the bottom) is one average height", () => {
  const h = new Hints();
  for (let i = 0; i < 3; i++) h.learn("Anna", { sn: "BELL", box: [0.05 + i * 0.01, 0.2, 1, 0.7], visit: `a${i}` });
  for (let i = 0; i < 3; i++) h.learn("Bo", { sn: "BELL", box: [0.3 + i * 0.01, 0.2, 1, 0.7], visit: `b${i}` });
  const s = h.scores(["Anna", "Bo"], { sn: "BELL", box: [0.31, 0.2, 1, 0.7] });
  assert.equal(s[0].name, "Bo");
  assert.ok(s[0].why.includes("height"));
});
