"use strict";
/**
 * The image's own check (the Dockerfile runs it, so a build that can't run native onnxruntime fails):
 * `node src/smoke.js [model dir]` loads onnxruntime-node over Alpine's libonnxruntime, runs one frame through NanoDet
 * (and holds it against WebAssembly: fp32 gives the same numbers), one through YOLOX-tiny, and one crop through SigLIP2
 * int8 on both runtimes (its prints must agree - the int8-on-native caveat, docs/maintenance.md). Exit 1 on any failure,
 * with the line that says what to do.
 */
const fs = require("node:fs");
const path = require("node:path");
const { makeRuntime } = require("./ort");

function alpine() {
  try { return fs.readFileSync("/etc/alpine-release", "utf8").trim().split(".").slice(0, 2).join("."); } catch (_e) { return "X.Y"; }
}
const HINT = () => `Native onnxruntime failed: the Alpine base (node:24-alpine${alpine()}) and onnxruntime-node must match – see docs/maintenance.md`;

/** A test frame (no camera picture): soft gradients and a few blocks, the same bytes every time. */
function frame(w, h) {
  const rgb = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3, block = ((x >> 5) + (y >> 5)) % 3;
    rgb[i] = (x * 255 / w + block * 40) & 255; rgb[i + 1] = (y * 255 / h) & 255; rgb[i + 2] = (128 + block * 50) & 255;
  }
  return rgb;
}

const cosine = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return d / Math.sqrt(x * y || 1); };

/** -> {ok, lines: [..], error?} */
async function smoke({ dir = "/app/model", rt = makeRuntime({ log: () => {} }), siglip = true } = {}) {
  const lines = [];
  const nat = rt.native();
  if (!nat) return { ok: false, lines, error: `onnxruntime-node didn't load: ${rt.why}` };
  lines.push(`onnxruntime-node ${rt.version || "?"} loaded (native)`);
  const W = 416, H = 234, rgb = frame(W, H);
  const run = async (name, lib, file, opts) => {
    const m = await rt.create(path.join(dir, file), { threads: 2, name, ...opts });
    if (!opts || !opts.wasm) if (m.runtime !== "native") throw new Error(`${name} opened on ${m.runtime}, not native: ${JSON.stringify(rt.fallbacks)}`);
    const t0 = Date.now();
    const out = await m.run({ [m.inputNames[0]]: m.tensor("float32", lib.preprocess(rgb, W, H), [1, 3, lib.S, lib.S]) });
    const o = out[m.outputNames[0]];
    return { m, o, ms: Date.now() - t0 };
  };
  const nd = require("./nanodet"), yx = require("./yolox");
  const a = await run("nanodet", nd, "nanodet-plus-m_416.onnx");
  if (a.o.dims.join("x") !== `1x${nd.anchors().length / 3}x${nd.ROW}`) throw new Error(`NanoDet output ${a.o.dims}`);
  const b = await run("nanodet-wasm", nd, "nanodet-plus-m_416.onnx", { wasm: true });
  let diff = 0;
  for (let i = 0; i < a.o.data.length; i++) diff = Math.max(diff, Math.abs(a.o.data[i] - b.o.data[i]));
  if (!(diff < 1e-3)) throw new Error(`NanoDet native and WebAssembly differ by ${diff}`);
  lines.push(`NanoDet native ${a.ms} ms, WebAssembly ${b.ms} ms, largest difference ${diff.toExponential(1)}`);
  const y = await run("yolox", yx, "yolox_tiny.onnx");
  if (y.o.dims.join("x") !== `1x${yx.CELLS}x${yx.ROW}` || !y.o.data.every(Number.isFinite)) throw new Error(`YOLOX output ${y.o.dims}`);
  lines.push(`YOLOX-tiny native ${y.ms} ms, ${yx.decode(y.o.data, W, H).num} boxes on the test frame`);
  const sigFile = path.join(dir, "siglip2_reid_int8.onnx");
  if (siglip && fs.existsSync(sigFile)) {
    const sg = require("./siglip");
    const crop = { rgb: frame(96, 224), w: 96, h: 224 };
    const sn = await rt.create(sigFile, { threads: 2, name: "siglip" });
    const sw = await rt.create(sigFile, { wasm: true, name: "siglip-wasm" });
    const pn = (await sn.run(sg.inputs(sn.ort, [crop]))).embedding.data, pw = (await sw.run(sg.inputs(sw.ort, [crop]))).embedding.data;
    const c = cosine(pn, pw);
    if (!(c >= 0.98)) throw new Error(`SigLIP2 int8 prints differ on native (cosine ${c.toFixed(4)} to WebAssembly's) - see the int8 caveat`);
    lines.push(`SigLIP2 int8 native ~ WebAssembly: cosine ${c.toFixed(4)}`);
  }
  return { ok: true, lines };
}

module.exports = { smoke, HINT, frame };

if (require.main === module) {
  smoke({ dir: process.argv[2] || "/app/model" })
    .catch((e) => ({ ok: false, lines: [], error: String((e && e.message) || e) }))
    .then((r) => {
      for (const l of r.lines) console.log(`smoke: ${l}`);
      if (r.ok) { console.log("smoke: ok"); return; }
      console.error(`smoke: ${r.error}`);
      console.error(HINT());
      process.exit(1);
    });
}
