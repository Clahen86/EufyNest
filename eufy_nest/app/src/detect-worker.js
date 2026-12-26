"use strict";
/**
 * The model, in a process of its own at the lowest priority (nice 19), with one thread: it never takes the CPU from Home
 * Assistant. Loaded once, then it answers {id, frames: [base64 RGB], w, h} with each frame's boxes.
 * onnxruntime-web (WebAssembly): it runs on Alpine (musl), where onnxruntime-node's binaries don't.
 */
const fs = require("node:fs");

let session = null;
async function load(model, threads) {
  const ort = require("onnxruntime-web");
  ort.env.wasm.numThreads = threads || 1;
  ort.env.logLevel = "error";
  session = await ort.InferenceSession.create(fs.readFileSync(model));
  return ort;
}

let ort = null;
process.on("message", async (msg) => {
  try {
    if (msg.cmd === "load") {
      ort = await load(msg.model, msg.threads);
      process.send({ id: msg.id, ok: true });
      return;
    }
    if (msg.cmd === "run") {
      const buf = Buffer.from(msg.rgb, "base64");
      const t0 = Date.now();
      const out = await session.run({ inputs: new ort.Tensor("uint8", new Uint8Array(buf.buffer, buf.byteOffset, buf.length), [1, msg.h, msg.w, 3]) });
      const n = Math.round(out.num_detections.data[0]);
      process.send({ id: msg.id, ok: true, ms: Date.now() - t0, num: n,
                     classes: Array.from(out.detection_classes.data.slice(0, n)), scores: Array.from(out.detection_scores.data.slice(0, n)),
                     boxes: Array.from(out.detection_boxes.data.slice(0, 4 * n)) });
    }
  } catch (e) {
    process.send({ id: msg.id, ok: false, error: String((e && e.message) || e).slice(0, 300) });
  }
});
