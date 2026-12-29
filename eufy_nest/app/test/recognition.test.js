// Recognition in three levels: the machine picks one, each part can be set by hand, and nothing set before is lost.
const test = require("node:test");
const assert = require("node:assert");
const { machineLevel, effective, faceFrames } = require("../src/recognition");
const { Hints } = require("../src/hints");

const GB = 1024 ** 3;

test("the machine picks the level: a Pi 4 light, an N100 normal, an i5 high", () => {
  assert.equal(machineLevel({ cores: 4, mem: 4 * GB, arch: "arm64" }), "low");
  assert.equal(machineLevel({ cores: 4, mem: 8 * GB, arch: "arm64" }), "normal");  // (a Pi 5 8 GB)
  assert.equal(machineLevel({ cores: 4, mem: 8 * GB, arch: "x64" }), "high");
  assert.equal(machineLevel({ cores: 4, mem: 4 * GB, arch: "x64" }), "normal");
  assert.equal(machineLevel({ cores: 2, mem: 8 * GB, arch: "x64" }), "normal");
  assert.equal(machineLevel({ cores: 2, mem: 2 * GB, arch: "x64" }), "low");
  assert.equal(machineLevel({ cores: 1, mem: 8 * GB, arch: "x64" }), "low");
});

test("auto, a level, and custom", () => {
  assert.deepEqual(effective({ recognition: "auto" }, "normal"), { level: "normal", chosen: "auto", recommended: "normal", parts: { reid: true, bodyplus: true, allframes: false } });
  assert.equal(effective({ recognition: "high" }, "low").parts.allframes, true);  // (a higher level than the machine: allowed)
  assert.deepEqual(effective({ recognition: "custom", reid: false, gait: true, allframes: true }, "high").parts, { reid: false, bodyplus: false, allframes: true });
  assert.deepEqual(effective({ recognition: "custom", bodyplus: true }, "low").parts, { reid: false, bodyplus: true, allframes: false });
  assert.deepEqual(faceFrames({ allframes: true }), { fps: 3, frames: 30 });
});

test("gait is gone (0.24): a saved gait setting is let go, nothing else changes", () => {
  const { Settings } = require("../src/settings");
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-"));
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ gait: true, clips: true, detect: true, faces: true }));
  const s = new Settings(dir, {}).get();
  assert.equal(s.gait, undefined);
  assert.equal(s.recognition, "auto");
  assert.equal(s.faces, true);
});

test("levels: Let has OSNet only (never SigLIP2), Normal and Høj both", () => {
  assert.deepEqual(effective({ recognition: "low" }, "high").parts, { reid: true, bodyplus: false, allframes: false });
  assert.equal(effective({ recognition: "auto" }, "low").parts.bodyplus, false);
  assert.equal(effective({ recognition: "normal" }, "low").parts.bodyplus, true);
  assert.equal(effective({ recognition: "high" }, "low").parts.bodyplus, true);
});

test("look: the household layer names the person, and a correction takes the visit's prints back", () => {
  const { household } = require("./household-fake");
  const now = new Date(2026, 11, 28, 16, 0).getTime();
  const h = new Hints({ now: () => now });
  const hh = household(3);
  hh.teach(h, ["Anna", "Bo", "Cy"], { visits: 3, at: now, kind: "look" });
  const [first] = h.scores(["Anna", "Bo", "Cy"], { sn: "A", at: now, look: hh.sample("Anna") });
  assert.equal(first.name, "Anna");
  assert.ok(first.why.includes("look"));
  assert.ok(!first.sure);  // (OSNet: never sure)
  for (let v = 0; v < 3; v++) h.unlearn(`Anna-${v}`, "Anna");
  assert.equal(h.d.look.Anna, undefined);
  assert.ok(!h.scores(["Anna", "Bo", "Cy"], { sn: "A", at: now, look: hh.sample("Anna") }).find((x) => x.name === "Anna").why.includes("look"));
});

test("look: prints from another re-ID model are dropped on start, so the household is learnt again (faces untouched)", () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const { Hints: H, REID_MODEL: M } = require("../src/hints");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "look-")), "hints.json");
  const p = Array.from({ length: 512 }, () => 1 / Math.sqrt(512));
  fs.writeFileSync(file, JSON.stringify({ look: { Bo: [{ p, day: "2026-12-1", visit: "v0" }], Ida: [{ p, day: "2026-12-1", visit: "v9", m: M }] },
                                          byVisit: { v0: { Bo: { done: true, look: true } } }, height: { Bo: { A: [0.2] } } }));
  const h = new H({ file });
  assert.equal(h.d.look.Bo, undefined);           // (the old ViT-Tiny print)
  assert.equal(h.d.look.Ida.length, 1);           // (a print from this model stays)
  assert.equal(h.d.byVisit.v0.Bo.look, undefined);  // (so that visit's print can be learnt again)
  assert.deepEqual(h.d.height.Bo, { A: [0.2] });  // (the other clues stay)
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).look.Bo, undefined);  // (saved without the old print at start)
  h.learn("Bo", { sn: "A", at: Date.now(), look: p, visit: "v0" });
  assert.equal(h.d.look.Bo[0].m, M);                // (learnt again, from this model)
});

test("look: no fixed OSNet thresholds any more - one print each of two people says nothing (too few to set a threshold)", () => {
  const { Hints: H, LOOK } = require("../src/hints");
  const now = new Date(2026, 11, 28, 16, 0).getTime();
  const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
  const base = unit(Array.from({ length: 512 }, (_v, i) => (i < 256 ? 1 : 0)));
  const other = unit(Array.from({ length: 512 }, (_v, i) => (i >= 256 ? 1 : 0)));
  const h = new H({ now: () => now });
  h.learn("Bo", { sn: "A", at: now, look: base, visit: "v1" });
  h.learn("Ida", { sn: "A", at: now, look: other, visit: "v2" });
  assert.equal(LOOK.sure, undefined);
  assert.ok(!h.scores(["Bo", "Ida"], { sn: "B", at: now, look: base })[0].why.includes("look"));  // (even the very same print)
});
