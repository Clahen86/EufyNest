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
  assert.deepEqual(effective({ recognition: "auto" }, "normal"), { level: "normal", chosen: "auto", recommended: "normal", parts: { reid: true, allframes: false } });
  assert.equal(effective({ recognition: "high" }, "low").parts.allframes, true);  // (a higher level than the machine: allowed)
  assert.deepEqual(effective({ recognition: "custom", reid: false, gait: true, allframes: true }, "high").parts, { reid: false, allframes: true });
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

test("look: the same person's print the same day speaks for the name, and a correction takes it back", () => {
  let now = new Date(2026, 11, 28, 16, 0).getTime();
  const h = new Hints({ now: () => now });
  const a = Array.from({ length: 512 }, (_v, i) => (i % 2 ? 1 : 0) / Math.sqrt(256));
  const b = Array.from({ length: 512 }, (_v, i) => (i % 2 ? 0 : 1) / Math.sqrt(256));
  h.learn("Person C", { sn: "A", at: now, look: a, visit: "v1" });
  h.learn("Person B", { sn: "A", at: now, look: b, visit: "v2" });
  const [first] = h.scores(["Person C", "Person B"], { sn: "A", at: now, look: a });
  assert.equal(first.name, "Person C");
  assert.ok(first.why.includes("look"));
  h.unlearn("v1", "Person C");
  assert.ok(!h.scores(["Person C"], { sn: "A", at: now, look: a })[0].why.includes("look"));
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

test("look: OSNet-AIN's levels - a different person at 0.62 gives no look, the same person at 0.75 does", () => {
  const { Hints: H, LOOK } = require("../src/hints");
  const now = new Date(2026, 11, 28, 16, 0).getTime();
  const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
  const base = unit(Array.from({ length: 512 }, (_v, i) => (i < 256 ? 1 : 0)));
  const at = (c) => unit(base.map((x, i) => (i < 256 ? x * c : (Math.sqrt(1 - c * c) / Math.sqrt(256)))));  // cosine c with base
  const h = new H({ now: () => now });
  h.learn("Bo", { sn: "A", at: now, look: base, visit: "v1" });
  assert.ok(LOOK.likely > 0.63 && LOOK.sure > LOOK.likely);
  assert.ok(!h.scores(["Bo"], { sn: "B", at: now, look: at(0.62) })[0].why.includes("look"));
  assert.ok(h.scores(["Bo"], { sn: "B", at: now, look: at(0.75) })[0].why.includes("look"));
});
