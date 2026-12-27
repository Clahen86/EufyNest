"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { searchTerms, visitMatchesSearch } = require("../ui/search");

const now = new Date(2026, 11, 27, 20, 0).getTime();
const V = [
  { id: "a", start: new Date(2026, 11, 27, 15, 40).getTime(), cameras: [{ name: "Fordør" }], people: [{ name: "Silas" }], kinds: ["person"], labels: ["person"] },
  { id: "b", start: new Date(2026, 11, 26, 9, 0).getTime(), cameras: [{ name: "Indkørsel" }], labels: ["car"], cars: [{ plate: "AB12345", colour: "white" }] },
  { id: "c", start: new Date(2026, 11, 22, 22, 0).getTime(), cameras: [{ name: "Baghave" }], labels: ["animal"] },
  { id: "d", start: new Date(2026, 11, 27, 11, 0).getTime(), cameras: [{ name: "Fordør" }], people: [{ name: null }], kinds: ["person", "package_delivered"], rang: true },
];
const cars = [{ plate: "AB12345", name: "Familiebilen", colour: "Hvid" }];
const find = (q) => V.filter((v) => visitMatchesSearch(v, searchTerms(q), { now, cars })).map((v) => v.id);

test("search: names, cars by name or colour, cameras, time words and kinds - every term must match", () => {
  assert.deepEqual(find("Silas"), ["a"]);
  assert.deepEqual(find("hvid bil"), ["b"]);
  assert.deepEqual(find("white car"), ["b"]);
  assert.deepEqual(find("Familiebilen"), ["b"]);
  assert.deepEqual(find("baghave"), ["c"]);
  assert.deepEqual(find("i dag"), ["a", "d"]);
  assert.deepEqual(find("yesterday"), ["b"]);
  assert.deepEqual(find("denne uge"), ["a", "b", "c", "d"], "this week: the last 7 days");
  assert.deepEqual(find("this week dyr"), ["c"]);
  assert.deepEqual(find("dyr"), ["c"]);
  assert.deepEqual(find("pakke"), ["d"]);
  assert.deepEqual(find("ukendt ringede"), ["d"]);
  assert.deepEqual(find("fordør i dag ukendt"), ["d"], "AND");
  assert.deepEqual(find("silas i går"), [], "AND: nothing");
  assert.deepEqual(find(""), ["a", "b", "c", "d"]);
});
