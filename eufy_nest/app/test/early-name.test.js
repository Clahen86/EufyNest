"use strict";
// 0.26: the name in the notification sooner - the clip's best person frame is read for a face before the plate, the
// animals and the body prints, and the visit is told at once (Home Assistant updates the notification quietly by its tag)
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Pipeline } = require("../src/pipeline");

function setup() {
  const order = [];
  const v = { id: "v1", crowd: 1, people: [], kinds: ["person"], cameras: [{ sn: "DOOR" }] };
  const visits = Object.assign(new EventEmitter(), {
    raw: () => v, detected: () => v, touch() {}, teachable() {}, crowdAcross() {},
    people(_id, p) { v.people = p; order.push(`told ${p.map((x) => x.name || "?").join(",")}`); },
  });
  const person = { score: 0.9, frame: 2, area: 0.2, box: [0.1, 0.3, 0.9, 0.6] };
  const detector = {
    detect: async () => ({ labels: { person: { ...person }, car: { score: 0.8, frame: 1, area: 0.1, box: [0.5, 0, 0.9, 0.4] } },
                           persons: [{ ...person }], people: [], track: [], ms: 5 }),
    saveFrame: async () => true,
  };
  const faces = {
    seen: [],
    async clip(_id, _sn, hits) {
      this.seen.push(hits.map((h) => h.file));
      order.push(`face ${hits.map((h) => h.file).join(",")}`);
      return [{ name: "Anna", source: "builtin", confidence: 0.9, maybe: false }];
    },
    people: () => [{ name: "Anna", source: "builtin", confidence: 0.9, maybe: false }],
    teachable: () => true, facesOf: () => [],
  };
  const store = { file: (n) => `/nowhere/${n}.jpg` };
  const p = new Pipeline({ bridge: Object.assign(new EventEmitter(), { snapshotFile: () => null }), visits, store, detector, faces });
  p.plates = true;
  p._plate = async () => { order.push("plate"); };
  return { p, order, faces };
}

test("the sure name is told before the plate is read - from the clip's best person frame, the crowd frame after", async () => {
  const { p, order, faces } = setup();
  await p._detectOne({ id: "c1", sn: "DOOR", visit: "v1", start: 1 }, "/nowhere/c1.mp4");
  assert.deepEqual(order.slice(0, 3), ["face c1-person", "told Anna", "plate"], "the name goes out first");
  assert.deepEqual(faces.seen, [["c1-person"], ["c1-persons"]], "the best frame once, then only the crowd frame");
});
