"use strict";
// One person walking close past the doorbell: in one frame NanoDet gave a second person box on the same body, it never
// became a track - and the visit got two coloured frames and crowd 2. Only persons followed in two frames count.
const test = require("node:test");
const assert = require("node:assert");
const { Detector } = require("../src/detect");
const { followed } = require("../src/tracks");

function out(list) {
  return { num: list.length, ms: 1, classes: list.map(() => 0), scores: list.map((x) => x[0]), boxes: list.flatMap((x) => x[1]) };
}
const clip = (frames) => {
  let i = 0;
  return new Detector({ busy: () => false, frames: async () => frames.map(() => Buffer.alloc(3)), infer: async () => out(frames[i++] || []) });
};
// the walker moving left to right, a little each frame; a stray box elsewhere in one frame
const walker = (k) => [0.2, 0.39 + k * 0.03, 0.95, 0.5 + k * 0.03];
const STRAY = [0.05, 0.02, 0.4, 0.12];

test("one walker and a box seen in one frame only: one coloured frame, crowd 1", async () => {
  const frames = [0, 1, 2, 3, 4].map((k) => (k === 2 ? [[0.9, walker(k)], [0.6, STRAY]] : [[0.9, walker(k)]]));
  const r = await clip(frames).detect("c.mp4");
  assert.equal(r.persons.length, 1);
  assert.notDeepEqual(r.persons[0].box, STRAY);
  assert.equal(r.people.length, 1);
});

test("two people walking together, both followed: two frames, crowd 2", async () => {
  const other = (k) => [0.25, 0.05 + k * 0.03, 0.9, 0.2 + k * 0.03];
  const r = await clip([0, 1, 2, 3].map((k) => [[0.9, walker(k)], [0.8, other(k)]])).detect("c.mp4");
  assert.equal(r.persons.length, 2);
  assert.equal(r.people.length, 2);
});

test("a person seen in one frame only: still one person (its picture for the face), never two", async () => {
  const frames = [[], [], [[0.9, walker(0)], [0.7, STRAY]], []];
  const r = await clip(frames).detect("c.mp4");
  assert.equal(r.persons.length, 1);
  assert.deepEqual(r.persons[0].box, walker(0));
});

test("a clip of one frame or a still picture: everyone in it, as before", async () => {
  const one = [[[0.9, walker(0)], [0.7, STRAY]]];
  assert.equal((await clip(one).detect("c.mp4")).persons.length, 2);
  assert.equal((await clip(one).detect("c.jpg")).persons.length, 2);
});

test("followed(): only boxes of a track with two frames or more", () => {
  const a0 = walker(0), a1 = walker(1), s = STRAY;
  const set = followed([[a0], [a1, s]]);
  assert.ok(set.has(a0) && set.has(a1));
  assert.ok(!set.has(s));
  assert.equal(followed([[a0, s]]).size, 0);
});
