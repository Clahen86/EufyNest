// One person seen by two cameras, Eufy's "Bo" beside a face matched as "Cy": one person got two names. A visit never
// has more people than were seen at once (the most in one frame); a name added by hand always stays.
const test = require("node:test");
const assert = require("node:assert");
const { Visits } = require("../src/visits");

const INFO = { A: { name: "Dør", type: 8 }, B: { name: "Fordør", type: 8 } };

function visit() {
  const v = new Visits({ info: (sn) => INFO[sn] });
  const x = v.event({ sn: "A", kind: "person", state: true, at: 1 });
  v.event({ sn: "B", kind: "person", state: true, at: 2 });
  return [v, x.id];
}

test("two cameras, one person in each frame: one name, the surest", () => {
  const [v, id] = visit();
  v.detected(id, "A", { persons: [{ box: [0, 0, 1, 1] }], labels: {} });
  v.detected(id, "B", { persons: [{ box: [0, 0, 1, 1] }], labels: {} });
  v.people(id, [{ name: "Bo", source: "eufy", confidence: 1, maybe: false }, { name: "Cy", source: "manual", confidence: 1, maybe: false }]);
  assert.deepEqual(v.view(v.raw(id)).names, ["Cy"]);
  assert.equal(v.view(v.raw(id)).crowd, 1);
  v.stop();
});

test("two people in one frame keep two names; a name added by hand stays", () => {
  const [v, id] = visit();
  v.detected(id, "A", { persons: [{}, {}], labels: {} });
  v.people(id, [{ name: "Bo", source: "eufy", confidence: 1, maybe: false }, { name: "Cy", source: "builtin", confidence: 0.8, maybe: false }]);
  assert.deepEqual(v.view(v.raw(id)).names, ["Bo", "Cy"]);
  v.people(id, [...v.raw(id).people, { name: "Dora", source: "manual", confidence: 1, maybe: false }], { added: true });
  assert.deepEqual(v.view(v.raw(id)).names, ["Bo", "Cy", "Dora"]);
  v.stop();
});

test("no detection yet: nothing is cut", () => {
  const [v, id] = visit();
  v.people(id, [{ name: "Bo", source: "eufy", confidence: 1, maybe: false }, { name: "Cy", source: "eufy", confidence: 1, maybe: false }]);
  assert.deepEqual(v.view(v.raw(id)).names, ["Bo", "Cy"]);
  v.stop();
});

test("a deleted visit is gone altogether", () => {
  const [v, id] = visit();
  let gone = null;
  v.on("gone", (x) => { gone = x; });
  v.people(id, [{ name: "Bo", source: "eufy", confidence: 1, maybe: false }]);
  assert.equal(v.remove(id), true);
  assert.equal(v.raw(id), null);
  assert.equal(gone, id);
  assert.equal(v.remove(id), false);
  v.stop();
});
