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
