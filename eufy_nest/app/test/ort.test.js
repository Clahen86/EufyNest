"use strict";
const test = require("node:test");
const assert = require("node:assert");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { makeRuntime } = require("../src/ort");
const detectors = require("../src/detectors");

// a fake runtime module: InferenceSession.create records its options; `fail` makes it throw
function fakeOrt(kind, { fail = false, log = [] } = {}) {
  class Tensor { constructor(type, data, dims) { Object.assign(this, { type, data, dims, kind }); } }
  return {
    Tensor,
    env: { wasm: {}, versions: { node: "9.9.9" } },
    InferenceSession: {
      async create(file, opts) {
        log.push({ kind, file, opts });
        if (fail) throw new Error("no such op on this build");
        return { inputNames: ["x"], outputNames: ["y"], run: async () => ({ y: { data: [kind] } }), release() { this.released = true; } };
      },
    },
  };
}
const tmpModel = () => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ort-")), "m.onnx"); fs.writeFileSync(f, "x"); return f; };

test("native first: onnxruntime-node with the threads asked for, one inter-op thread, no spinning", async () => {
  const calls = [];
  const rt = makeRuntime({ env: {}, requireFn: (n) => (n === "onnxruntime-node" ? fakeOrt("native", { log: calls }) : fakeOrt("web", { log: calls })) });
  const m = await rt.create(tmpModel(), { threads: 2 });
  assert.equal(m.runtime, "native");
  assert.equal(rt.kind, "native");
  assert.equal(rt.version, "9.9.9");
  const o = calls[0].opts;
  assert.equal(o.intraOpNumThreads, 2);
  assert.equal(o.interOpNumThreads, 1);
  assert.equal(o.extra.session.intra_op.allow_spinning, "0");
  assert.equal(typeof calls[0].file, "string", "native reads the file itself (no copy in JS memory)");
  assert.equal(m.tensor("float32", [1], [1]).kind, "native", "a tensor of the session's own runtime");
});

test("native won't load: onnxruntime-web, with one clear log line and the reason", async () => {
  const lines = [], calls = [];
  const rt = makeRuntime({ env: {}, log: (l) => lines.push(l),
    requireFn: (n) => { if (n === "onnxruntime-node") throw new Error("Error relocating libonnxruntime.so.1: fcntl64: symbol not found\nmore"); return fakeOrt("web", { log: calls }); } });
  const m = await rt.create(tmpModel(), { threads: 2 });
  assert.equal(m.runtime, "wasm");
  assert.equal(m.threads, 1, "WebAssembly: one thread whatever was asked");
  assert.equal(rt.kind, "wasm");
  assert.match(rt.why, /fcntl64/);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /native onnxruntime not available .*fcntl64.* using onnxruntime-web/);
  assert.ok(Buffer.isBuffer(calls[0].file), "WebAssembly gets the bytes");
  await rt.create(tmpModel());
  assert.equal(lines.length, 1, "tried once a process");
});

test("EUFY_NEST_ORT=wasm forces WebAssembly - native is never even required", async () => {
  const asked = [];
  const rt = makeRuntime({ env: { EUFY_NEST_ORT: "wasm" }, requireFn: (n) => { asked.push(n); return fakeOrt(n); } });
  assert.equal((await rt.create(tmpModel())).runtime, "wasm");
  assert.deepEqual(asked, ["onnxruntime-web"]);
  assert.equal(rt.why, "EUFY_NEST_ORT=wasm");
});

test("{wasm: true} for one model; EUFY_NEST_ORT_NODE points at another copy of onnxruntime-node", async () => {
  const asked = [];
  const rt = makeRuntime({ env: { EUFY_NEST_ORT_NODE: "/app/native/node_modules/onnxruntime-node" }, requireFn: (n) => { asked.push(n); return fakeOrt(n.includes("web") ? "web" : "native"); } });
  assert.equal((await rt.create(tmpModel(), { wasm: true })).runtime, "wasm");
  assert.equal((await rt.create(tmpModel())).runtime, "native");
  assert.ok(asked.includes("/app/native/node_modules/onnxruntime-node"));
});

test("a model that won't open natively opens on WebAssembly (logged, kept in fallbacks)", async () => {
  const lines = [];
  const rt = makeRuntime({ env: {}, log: (l) => lines.push(l), requireFn: (n) => (n === "onnxruntime-node" ? fakeOrt("native", { fail: true }) : fakeOrt("web")) });
  const m = await rt.create(tmpModel(), { name: "yolox" });
  assert.equal(m.runtime, "wasm");
  assert.equal(rt.fallbacks[0].name, "yolox");
  assert.match(lines[0], /model yolox won't open on native onnxruntime/);
});

test("sessions are kept per name and opened again when the level's threads change", async () => {
  const calls = [];
  const rt = makeRuntime({ env: {}, requireFn: (n) => fakeOrt(n === "onnxruntime-node" ? "native" : "web", { log: calls }) });
  const f = tmpModel();
  const [a, b] = await Promise.all([rt.session("nd", f, { threads: 1 }), rt.session("nd", f, { threads: 1 })]);
  assert.equal(a, b, "a second ask while it opens: the same session");
  assert.equal(calls.length, 1);
  const c = await rt.session("nd", f, { threads: 2 });
  assert.notEqual(c, a);
  assert.equal(c.threads, 2);
  assert.ok(a.session.released, "the old one let go");
  assert.equal(await rt.session("nd", f, { threads: 2 }), c);
});

test("the detector by level: YOLOX on Normal/Høj on x64, NanoDet on Let and on ARM; threads 1 / 2", () => {
  const lvl = (level, parts = {}) => ({ level, parts });
  assert.equal(detectors.wanted(lvl("normal"), { arch: "x64", env: {} }), "yolox");
  assert.equal(detectors.wanted(lvl("high"), { arch: "x64", env: {} }), "yolox");
  assert.equal(detectors.wanted(lvl("low"), { arch: "x64", env: {} }), "nanodet");
  assert.equal(detectors.wanted(lvl("high"), { arch: "arm64", env: {} }), "nanodet", "aarch64: NanoDet by default");
  assert.equal(detectors.wanted(lvl("custom", { bodyplus: true }), { arch: "x64", env: {} }), "yolox");
  assert.equal(detectors.wanted(lvl("custom", { reid: true }), { arch: "x64", env: {} }), "nanodet");
  assert.equal(detectors.wanted(lvl("high"), { arch: "x64", env: { EUFY_NEST_DETECTOR: "nanodet" } }), "nanodet");
  assert.equal(detectors.wanted(lvl("low"), { arch: "arm64", env: { EUFY_NEST_DETECTOR: "yolox" } }), "yolox");
  assert.equal(detectors.threadsFor(lvl("low")), 1);
  assert.equal(detectors.threadsFor(lvl("normal")), 2);
  assert.equal(detectors.threadsFor(lvl("high")), 2);
  assert.equal(detectors.profile("nope").name, "nanodet");
});

test("a worker killed by a crash (not by stop): WebAssembly from then on, one log line", async () => {
  const { Detector } = require("../src/detect");
  const lines = [];
  const d = new Detector({ busy: () => false, log: (l) => lines.push(l) });
  const gone = new Promise((ok) => { const c = d._fork(() => {}, (_code, signal) => ok(signal)); setTimeout(() => c.kill("SIGSEGV"), 50); });
  assert.equal(await gone, "SIGSEGV");
  assert.equal(d.wasmOnly, true);
  assert.match(lines[0], /crashed \(SIGSEGV\) - using onnxruntime-web/);
  const quiet = new Detector({ busy: () => false, log: (l) => lines.push(l) });
  await new Promise((ok) => { const c = quiet._fork(() => {}, ok); setTimeout(() => c.kill(), 50); });
  assert.equal(quiet.wasmOnly, false, "stop()'s SIGTERM is no crash");
});

test("the smoke check's failure line names the Alpine base and the maintenance doc", async () => {
  const { smoke, HINT } = require("../src/smoke");
  const rt = makeRuntime({ env: {}, requireFn: (n) => { if (n === "onnxruntime-node") throw new Error("Error loading shared library"); return fakeOrt("web"); } });
  const r = await smoke({ rt });
  assert.equal(r.ok, false);
  assert.match(r.error, /onnxruntime-node didn't load: Error loading shared library/);
  assert.match(HINT(), /^Native onnxruntime failed: the Alpine base \(node:24-alpine[0-9X]+\.[0-9Y]+\) and onnxruntime-node must match – see docs\/maintenance\.md$/);
});
