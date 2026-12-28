// Several persons in one frame and no face (a boy and his two sisters from behind): a coloured frame round each, a name
// per colour - and each name learns its own person's height and clothes, never the biggest one's.
const test = require("node:test");
const assert = require("node:assert");
const { Visits } = require("../src/visits");
const { Pipeline } = require("../src/pipeline");

const INFO = { A: { name: "Fordør", type: 8 } };
const BOXES = [[0.1, 0.1, 0.9, 0.3], [0.3, 0.4, 0.9, 0.55], [0.35, 0.6, 0.9, 0.75]];

function visit() {
  const v = new Visits({ info: (sn) => INFO[sn] });
  const x = v.event({ sn: "A", kind: "person", state: true, at: 1 });
  v.detected(x.id, "A", { persons: BOXES.map((box) => ({ box })), labels: {} });
  return [v, x.id];
}

test("a group: one name per colour, the next one asked, the same name moves", () => {
  const [v, id] = visit();
  assert.equal(v.group(id, { file: "f", marked: "m", sn: "A", boxes: BOXES, hists: [[1], [2], [3]] }), true);
  assert.deepEqual(v.view(v.raw(id)).group, { n: 3, names: [null, null, null], sn: "A" });
  assert.equal(v.nameInGroup(id, 0, "Silas"), 1);
  assert.equal(v.nameInGroup(id, 1, "Cecilie"), 2);
  assert.deepEqual(v.view(v.raw(id)).names, ["Silas", "Cecilie"]);
  assert.equal(v.nameInGroup(id, 2, "Silas"), 0);  // Silas was the yellow one after all: red is open again
  assert.deepEqual(v.raw(id).group.names, [null, "Cecilie", "Silas"]);
  assert.equal(v.nameInGroup(id, 0, "Cathrine"), null);
  assert.deepEqual(v.view(v.raw(id)).names.sort(), ["Cathrine", "Cecilie", "Silas"]);
  assert.equal(v.group(id, { file: "g", marked: "n", sn: "A", boxes: BOXES.slice(0, 2) }), false);  // fewer persons: kept
  v.stop();
});

function pipe(v) {
  const learnt = [], unlearnt = [];
  const p = Object.create(Pipeline.prototype);
  Object.assign(p, { visits: v, _clue: new Map(), _tracks: new Map(), context: () => ({}),
                     hints: { learn: (name, c) => learnt.push({ name, ...c }), unlearn: (visit, name) => unlearnt.push([visit, name]) } });
  return [p, learnt, unlearnt];
}

test("a name on the whole visit with several persons learns no height or clothes", () => {
  const [v, id] = visit();
  const [p, learnt] = pipe(v);
  p._clue.set(id, { sn: "A", box: BOXES[0], hist: [9] });
  p.learnHints(id, "Silas");
  assert.equal(learnt[0].box, null);
  assert.equal(learnt[0].hist, null);
  v.stop();
});

test("a name on one person of the group: that visit's clues taken back, then its own person's", () => {
  const [v, id] = visit();
  v.group(id, { file: "f", marked: "m", sn: "A", boxes: BOXES, hists: [[1], [2], [3]], looks: [[0.1], [0.2], [0.3]] });
  const [p, learnt, unlearnt] = pipe(v);
  p.learnPerson(id, 1, "Cecilie");
  assert.deepEqual(unlearnt, [[id, "Cecilie"]]);
  assert.deepEqual(learnt[0].box, BOXES[1]);
  assert.deepEqual(learnt[0].hist, [2]);
  assert.deepEqual(learnt[0].look, [0.2]);  // (its own body and clothes print)
  v.stop();
});
