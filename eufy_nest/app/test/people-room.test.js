// 0.25.4: one came home alone, two others a little later - one visit. Its count of persons was the most in one frame (2), so
// naming the two by hand pushed out the first one's sure face. Sure faces on tracks of their own count too.
const test = require("node:test");
const assert = require("node:assert");
const { Visits } = require("../src/visits");

const INFO = { A: { name: "Dørklokke", type: 8 }, B: { name: "Fordør", type: 8 } };
const box = [0.2, 0.3, 0.8, 0.5];
const path = (t0) => [{ t: t0, box }, { t: t0 + 1, box }];

function visit({ annaOnTrack = true } = {}) {
  const v = new Visits({ info: (sn) => INFO[sn] });
  const x = v.event({ sn: "A", kind: "person", state: true, at: 1 });
  const raw = v.raw(x.id);
  raw.crowd = 2;
  raw.ptracks = [
    { sn: "A", clip: "c1", start: 1, tracks: [{ path: path(0), name: annaOnTrack ? "Anna" : undefined }] },
    { sn: "B", clip: "c2", start: 40e3, tracks: [{ path: path(0), name: "Bo" }, { path: path(0) }] }];
  return [v, x.id];
}

test("a sure face on its own track stays when the owner names the two others", () => {
  const [v, id] = visit();
  v.people(id, [{ name: "Anna", source: "builtin", confidence: 0.6, maybe: false }, { name: "Bo", source: "builtin", confidence: 0.5, maybe: false }]);
  v.people(id, [...v.raw(id).people.filter((p) => p.name !== "Bo"), { name: "Bo", source: "manual", confidence: 1, maybe: false },
    { name: "Cy", source: "manual", confidence: 1, maybe: false }]);
  assert.deepEqual(v.raw(id).people.map((p) => p.name).sort(), ["Anna", "Bo", "Cy"]);
});

test("Eufy's name and guesses never raise the count - the most in one frame still holds", () => {
  const [v, id] = visit();
  v.people(id, [{ name: "Bo", source: "manual", confidence: 1, maybe: false }, { name: "Cy", source: "manual", confidence: 1, maybe: false },
    { name: "Dan", source: "eufy", confidence: 0.5, maybe: false }, { name: "Eva", source: "builtin", confidence: 0.4, maybe: true }]);
  assert.deepEqual(v.raw(id).people.map((p) => p.name).sort(), ["Bo", "Cy"]);
});

test("a sure face with no track of its own (only matched, nowhere seen) doesn't raise the count", () => {
  const [v, id] = visit({ annaOnTrack: false });
  v.people(id, [{ name: "Anna", source: "builtin", confidence: 0.6, maybe: false }, { name: "Bo", source: "manual", confidence: 1, maybe: false },
    { name: "Cy", source: "manual", confidence: 1, maybe: false }]);
  assert.deepEqual(v.raw(id).people.map((p) => p.name).sort(), ["Bo", "Cy"]);
});

test("naming the boxes of the group's own frame replaces a face's name in that frame", () => {
  const [v, id] = visit();
  v.people(id, [{ name: "Anna", source: "builtin", confidence: 0.6, maybe: false }, { name: "Lu", source: "builtin", confidence: 0.5, maybe: false }]);
  v.raw(id).ptracks[1].tracks[0].name = "Lu";  // a wrong match on a box of the group's frame
  v.group(id, { file: "c2-persons", marked: "m", sn: "B", boxes: [[0.1, 0.1, 0.9, 0.3], [0.3, 0.4, 0.9, 0.55]] });
  v.nameInGroup(id, 0, "Bo");
  v.nameInGroup(id, 1, "Cy");
  assert.deepEqual(v.raw(id).people.map((p) => p.name).sort(), ["Anna", "Bo", "Cy"]);
});
