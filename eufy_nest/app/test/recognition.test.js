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
  assert.deepEqual(effective({ recognition: "auto" }, "normal"), { level: "normal", chosen: "auto", recommended: "normal", parts: { reid: true, gait: false, allframes: false } });
  assert.equal(effective({ recognition: "high" }, "low").parts.gait, true);  // (a higher level than the machine: allowed)
  assert.deepEqual(effective({ recognition: "custom", reid: false, gait: true, allframes: false }, "high").parts, { reid: false, gait: true, allframes: false });
  assert.deepEqual(faceFrames({ allframes: true }), { fps: 3, frames: 30 });
});

test("gait turned on before the levels stays on", () => {
  const { Settings } = require("../src/settings");
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "en-"));
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ gait: true, clips: true, detect: true, faces: true }));
  assert.equal(new Settings(dir, {}).get().recognition, "custom");
  const s = new Settings(fs.mkdtempSync(path.join(os.tmpdir(), "en-")), { gait: true });
  assert.equal(s.get().recognition, "custom");
  assert.equal(s.get().gait, true);
  assert.equal(s.get().reid, true);
  assert.equal(new Settings(fs.mkdtempSync(path.join(os.tmpdir(), "en-")), { gait: false }).get().recognition, "auto");
});

test("look: the same person's print the same day speaks for the name, and a correction takes it back", () => {
  let now = new Date(2026, 11, 28, 16, 0).getTime();
  const h = new Hints({ now: () => now });
  const a = Array.from({ length: 512 }, (_v, i) => (i % 2 ? 1 : 0) / Math.sqrt(256));
  const b = Array.from({ length: 512 }, (_v, i) => (i % 2 ? 0 : 1) / Math.sqrt(256));
  h.learn("Silas", { sn: "A", at: now, look: a, visit: "v1" });
  h.learn("Cecilie", { sn: "A", at: now, look: b, visit: "v2" });
  const [first] = h.scores(["Silas", "Cecilie"], { sn: "A", at: now, look: a });
  assert.equal(first.name, "Silas");
  assert.ok(first.why.includes("look"));
  h.unlearn("v1", "Silas");
  assert.ok(!h.scores(["Silas"], { sn: "A", at: now, look: a })[0].why.includes("look"));
});
