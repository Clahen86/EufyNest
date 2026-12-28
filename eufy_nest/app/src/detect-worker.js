"use strict";
/**
 * The model, in a process of its own at the lowest priority (nice 19), with one thread: it never takes the CPU from Home
 * Assistant. Loaded once, then it answers {id, frames: [base64 RGB], w, h} with each frame's boxes.
 * onnxruntime-web (WebAssembly): it runs on Alpine (musl), where onnxruntime-node's binaries don't.
 */
const fs = require("node:fs");

let session = null;
let modelFile = null;
async function load(model, threads) {
  const ort = require("onnxruntime-web");
  ort.env.wasm.numThreads = threads || 1;
  ort.env.logLevel = "error";
  modelFile = model;  // each model is read the first time it is needed (faces don't need the object detector)
  return ort;
}

let ort = null;
const faceModels = {};
async function faceSession(name, file) {
  if (!faceModels[name]) faceModels[name] = await ort.InferenceSession.create(fs.readFileSync(file));
  return faceModels[name];
}

process.on("message", async (msg) => {
  try {
    if (msg.cmd === "plates") {
      // number plates: text boxes in the car (PP-OCRv5 det), the plate-shaped ones read (fast-plate-ocr) - texts back, nothing kept
      const pl = require("./plates");
      if (!ort) { ort = require("onnxruntime-web"); ort.env.wasm.numThreads = msg.threads || 1; ort.env.logLevel = "error"; }
      const t0 = Date.now();
      const rgb = Buffer.from(msg.rgb, "base64");
      const det = await faceSession("platedet", msg.det);
      const prob = (await det.run({ x: new ort.Tensor("float32", pl.detInput(rgb), [1, 3, pl.DET_H, pl.DET_W]) })).fetch_name_0.data;
      const boxes = pl.textBoxes(prob, pl.DET_W, pl.DET_H).filter(pl.plateLike).slice(0, 4);
      const reads = [];
      if (boxes.length) {
        const ocr = await faceSession("plateocr", msg.ocr);
        const batch = new Uint8Array(boxes.length * 64 * 128 * 3);
        boxes.forEach((b, i) => batch.set(pl.plateInput(rgb, pl.DET_W, pl.DET_H, b), i * 64 * 128 * 3));
        const out = (await ocr.run({ input: new ort.Tensor("uint8", batch, [boxes.length, 64, 128, 3]) })).plate.data;
        boxes.forEach((b, i) => reads.push({ ...pl.decodePlate(out.subarray(i * 370, (i + 1) * 370)), box: b }));
      }
      process.send({ id: msg.id, ok: true, reads, boxes: boxes.length, ms: Date.now() - t0 });
      return;
    }
    if (msg.cmd === "faceprint") {
      // built-in faces: YuNet finds the face and its points, SFace makes its print - only numbers go back
      const fp = require("./faceprint");
      if (!ort) { ort = require("onnxruntime-web"); ort.env.wasm.numThreads = msg.threads || 1; ort.env.logLevel = "error"; }
      const t0 = Date.now();
      const rgb = Buffer.from(msg.rgb, "base64");
      const yunet = await faceSession("yunet", msg.yunet);
      const out = await yunet.run({ input: new ort.Tensor("float32", fp.yunetInput(rgb), [1, 3, fp.SIZE, fp.SIZE]) });
      const faces = fp.decodeYunet(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.data])), msg.minScore || 0.7);
      if (!faces.length) { process.send({ id: msg.id, ok: true, faces: 0, ms: Date.now() - t0 }); return; }
      const face = faces.sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])[0];  // the largest face
      const sface = await faceSession("sface", msg.sface);
      const emb = await sface.run({ data: new ort.Tensor("float32", fp.alignToSface(rgb, fp.SIZE, fp.SIZE, face.points), [1, 3, 112, 112]) });
      process.send({ id: msg.id, ok: true, faces: faces.length, score: face.score, size: Math.round(face.box[2]), box: face.box.map((n) => Math.round(n)),
                     print: fp.normalize(emb.fc1.data),
                     ms: Date.now() - t0 });
      return;
    }
    if (msg.cmd === "faces") {
      // every face in a picture (an uploaded photo): YuNet finds them, SFace prints each - the largest first, at most 5
      const fp = require("./faceprint");
      if (!ort) { ort = require("onnxruntime-web"); ort.env.wasm.numThreads = msg.threads || 1; ort.env.logLevel = "error"; }
      const rgb = Buffer.from(msg.rgb, "base64");
      const yunet = await faceSession("yunet", msg.yunet);
      const out = await yunet.run({ input: new ort.Tensor("float32", fp.yunetInput(rgb), [1, 3, fp.SIZE, fp.SIZE]) });
      const faces = fp.decodeYunet(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.data])), msg.minScore || 0.7)
        .sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3]).slice(0, 5);
      const sface = faces.length ? await faceSession("sface", msg.sface) : null;
      const res = [];
      for (const face of faces) {
        const emb = await sface.run({ data: new ort.Tensor("float32", fp.alignToSface(rgb, fp.SIZE, fp.SIZE, face.points), [1, 3, 112, 112]) });
        res.push({ score: face.score, size: Math.round(face.box[2]), box: face.box.map((n) => Math.round(n)), print: fp.normalize(emb.fc1.data) });
      }
      process.send({ id: msg.id, ok: true, faces: res });
      return;
    }
    if (msg.cmd === "animalprint") {
      // the household's animals: the animal's crop (224x224 RGB) -> DINOv2-small's picture print (its CLS token, 384 numbers)
      if (!ort) { ort = require("onnxruntime-web"); ort.env.wasm.numThreads = msg.threads || 1; ort.env.logLevel = "error"; }
      const t0 = Date.now();
      const rgb = Buffer.from(msg.rgb, "base64"), S = 224, px = S * S;
      const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
      const x = new Float32Array(3 * px);
      for (let i = 0; i < px; i++) for (let c = 0; c < 3; c++) x[c * px + i] = (rgb[i * 3 + c] / 255 - mean[c]) / std[c];
      const dino = await faceSession("dino", msg.model);
      const out = (await dino.run({ pixel_values: new ort.Tensor("float32", x, [1, 3, S, S]) })).last_hidden_state.data;
      const cls = Array.from(out.subarray(0, 384));
      const n = Math.hypot(...cls) || 1;
      process.send({ id: msg.id, ok: true, print: cls.map((v) => v / n), ms: Date.now() - t0 });
      return;
    }
    if (msg.cmd === "reid") {
      // body and clothes: up to 8 persons' crops (128x256 RGB) -> ViT-Tiny Re-ID's 512-number print each (unit length)
      if (!ort) { ort = require("onnxruntime-web"); ort.env.wasm.numThreads = msg.threads || 1; ort.env.logLevel = "error"; }
      const t0 = Date.now();
      const rgb = Buffer.from(msg.rgb, "base64"), W = 128, H = 256, px = W * H, B = 8;
      const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
      const x = new Float32Array(B * 3 * px);  // (the model takes a batch of 8: the rest stays zero)
      for (let k = 0; k < Math.min(B, msg.n); k++) {
        for (let i = 0; i < px; i++) for (let c = 0; c < 3; c++) x[k * 3 * px + c * px + i] = (rgb[(k * px + i) * 3 + c] / 255 - mean[c]) / std[c];
      }
      const net = await faceSession("reid", msg.model);
      const out = (await net.run({ images: new ort.Tensor("float32", x, [B, 3, H, W]) })).embeddings.data;
      const prints = [];
      for (let k = 0; k < Math.min(B, msg.n); k++) {
        const v = Array.from(out.subarray(k * 512, (k + 1) * 512));
        const n = Math.hypot(...v) || 1;
        prints.push(v.map((a) => Math.round((a / n) * 1000) / 1000));
      }
      process.send({ id: msg.id, ok: true, prints, ms: Date.now() - t0 });
      return;
    }
    if (msg.cmd === "pose") {
      // gait and body: one person's crop (192x192 RGB) -> MoveNet's 17 body points [y, x, score] (0..1 of the crop)
      if (!ort) { ort = require("onnxruntime-web"); ort.env.wasm.numThreads = msg.threads || 1; ort.env.logLevel = "error"; }
      const t0 = Date.now();
      const rgb = Buffer.from(msg.rgb, "base64");
      const net = await faceSession("movenet", msg.model);
      const out = [];
      for (let k = 0; k < msg.n; k++) {
        const x = Int32Array.from(rgb.subarray(k * 192 * 192 * 3, (k + 1) * 192 * 192 * 3));
        const kp = (await net.run({ input: new ort.Tensor("int32", x, [1, 192, 192, 3]) })).output_0.data;
        out.push(Array.from({ length: 17 }, (_v, j) => [kp[j * 3], kp[j * 3 + 1], kp[j * 3 + 2]]));
      }
      process.send({ id: msg.id, ok: true, poses: out, ms: Date.now() - t0 });
      return;
    }
    if (msg.cmd === "load") {
      ort = await load(msg.model, msg.threads);
      process.send({ id: msg.id, ok: true });
      return;
    }
    if (msg.cmd === "run") {
      if (!session) session = await ort.InferenceSession.create(fs.readFileSync(modelFile));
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
