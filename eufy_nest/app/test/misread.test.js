"use strict";
// A real doorbell clip (2026-12-30): a boy read as a "horse" on his own person box, and his mirror image in a parked car's window
// got a person box of its own (two persons at the door).
const test = require("node:test");
const assert = require("node:assert");
const { Detector } = require("../src/detect");
const { largeAnimals, reflections, personOrAnimal, frameHits } = require("../src/labels");

// one frame's model output: [class, score, box] -> the arrays onnxruntime gives
function out(list) {
  return { num: list.length, ms: 10, classes: list.map((x) => x[0]), scores: list.map((x) => x[1]), boxes: list.flatMap((x) => x[2]) };
}
// a clip of `frames` (each a list of [class, score, box]), one a second
const clip = (frames) => new Detector({ busy: () => false, dense: 0, frames: async () => frames.map(() => Buffer.alloc(3)),
  infer: (() => { let i = 0; return async () => out(frames[i++] || []); })() });

const BOY = [0.2, 0.3, 0.99, 0.7];           // close up at the doorbell, feet at the bottom
const ON_BOY = [0.5, 0.2, 0.99, 0.6];        // the "horse": the boy's legs and side (IoU 0.4, 75 % on him - personOrAnimal kept it)
const AWAY = [0.4, 0.75, 0.7, 0.95];         // somewhere else in the picture
const FEET = [0.85, 0.35, 0.99, 0.55];       // a small dog at the boy's feet

test("a 'horse' on the boy's own person box: gone, the boy stays - even when the horse scored higher", async () => {
  const same = await clip([0, 1, 2].map(() => [[0, 0.66, BOY], [17, 0.66, ON_BOY]])).detect("c.mp4");
  assert.ok(same.labels.person);
  assert.ok(!same.labels.animal, "the real case: horse and boy both 0.66");
  const surer = await clip([0, 1, 2].map(() => [[0, 0.6, BOY], [17, 0.9, ON_BOY]])).detect("c.mp4");
  assert.ok(surer.labels.person, "a sure 'horse' on him never takes the person with it");
  assert.ok(!surer.labels.animal);
  for (const cls of [18, 19]) {  // (sheep, cow: the same)
    assert.ok(!(await clip([0, 1].map(() => [[0, 0.7, BOY], [cls, 0.7, ON_BOY]])).detect("c.mp4")).labels.animal);
  }
});

test("a large animal beside a person: only when sure; without any person in the clip: as before", async () => {
  assert.ok(!(await clip([0, 1].map(() => [[0, 0.8, BOY], [17, 0.75, AWAY]])).detect("c.mp4")).labels.animal, "0.75 with a person: no");
  // (the person in another frame of the clip than the horse: still a person-at-the-door clip)
  assert.ok(!(await clip([[[0, 0.8, BOY]], [[17, 0.75, AWAY]], [[17, 0.75, AWAY]]]).detect("c.mp4")).labels.animal);
  assert.equal((await clip([0, 1].map(() => [[0, 0.8, BOY], [17, 0.85, AWAY]])).detect("c.mp4")).labels.animal.species, "horse", "a sure horse");
  assert.ok((await clip([0, 1].map(() => [[17, 0.7, AWAY]])).detect("c.mp4")).labels.animal, "a horse in the field, nobody there");
});

test("dogs and cats are left alone: the dog at the feet, the cat in the arms, a dog beside a person at 0.7", async () => {
  const dog = await clip([0, 1, 2].map(() => [[0, 0.8, BOY], [16, 0.7, FEET]])).detect("c.mp4");
  assert.equal(dog.labels.animal.species, "dog");
  assert.ok(dog.labels.person);
  assert.equal(dog.crowdAnimals.length, 1, "(its own coloured frame beside the person)");
  const cat = await clip([0, 1].map(() => [[0, 0.8, BOY], [15, 0.7, [0.45, 0.4, 0.6, 0.6]]])).detect("c.mp4");
  assert.equal(cat.labels.animal.species, "cat");
  assert.equal((await clip([0, 1].map(() => [[0, 0.8, BOY], [16, 0.7, AWAY]])).detect("c.mp4")).labels.animal.species, "dog");
  // the plain rules: the frame's hits in place, and personOrAnimal untouched for a dog on the same spot
  const f = out([[0, 0.7, BOY], [16, 0.8, BOY]]);
  const h = largeAnimals([frameHits(f.classes, f.scores, f.boxes, f.num)]);
  assert.deepEqual(personOrAnimal(h[0]).map((x) => x.label), ["animal"], "(the household's dog read as a person too: the surer one, as before)");
});

const CAR = [0.35, 0.05, 0.75, 0.6];           // a parked car beside the drive
const WINDOW = [0.4, 0.2, 0.55, 0.3];          // a small person in its window: no feet
const WALKER = [0.3, 0.65, 0.95, 0.85];        // the boy himself, feet on the ground
const IN_FRONT = [0.45, 0.25, 0.98, 0.4];      // someone in front of the car: feet below it

test("a person in a parked car's window beside a real one: a reflection - not a person, not counted", async () => {
  const frames = [0, 1, 2, 3, 4].map(() => [[2, 0.8, CAR], [0, 0.7, WINDOW], [0, 0.9, WALKER]]);
  const r = await clip(frames).detect("c.mp4");
  assert.equal(r.persons.length, 1, "one person at the door, not two");
  assert.deepEqual(r.persons[0].box, WALKER);
  assert.equal(r.people.length, 1, "one person track");
  assert.ok(r.personFrames.every((f) => f.length === 1));
  assert.ok(r.labels.car, "the car itself is still seen (the pipeline knows it as parked)");
});

test("not a reflection: a driver in a car that drives in, someone in front of the car, or a person alone by the car", async () => {
  // the car arrives: a person in its window is the driver ("who drove" still has someone)
  // (its box moving in while seen: a box that only stood still would be a parked car the camera turned to)
  const sh = (b, k) => [b[0], b[1] + 0.06 * k, b[2], b[3] + 0.06 * k];
  const drive = [[[0, 0.9, WALKER]], [[0, 0.9, WALKER]], ...[3, 2, 1, 0].map((k) => [[2, 0.8, sh(CAR, k)], [0, 0.7, sh(WINDOW, k)], [0, 0.9, WALKER]])];
  const d = await clip(drive).detect("c.mp4");
  assert.equal(d.cars[0].motion, "arrived");
  assert.equal(d.persons.length, 2, "the driver counts");
  const front = await clip([0, 1, 2, 3, 4].map(() => [[2, 0.8, CAR], [0, 0.8, IN_FRONT], [0, 0.9, WALKER]])).detect("c.mp4");
  assert.equal(front.persons.length, 2, "feet below the car: a person in front of it");
  const alone = await clip([0, 1, 2, 3, 4].map(() => [[2, 0.8, CAR], [0, 0.7, WINDOW]])).detect("c.mp4");
  assert.equal(alone.persons.length, 1, "nobody else to mirror: someone sitting in the car stays");
  // the plain rule: nothing parked -> nothing touched
  const f = out([[0, 0.7, WINDOW], [0, 0.9, WALKER]]);
  const hits = [frameHits(f.classes, f.scores, f.boxes, f.num)];
  assert.equal(reflections(hits, [[]])[0].length, 2);
  assert.equal(reflections(hits, [[CAR]])[0].length, 1);
});
