"use strict";
/**
 * The models, in a process of their own at the lowest priority (nice 19): it never takes the CPU from Home Assistant.
 * Loaded once, then it answers {id, cmd, ...} - a frame's boxes, a face's print, a plate's text.
 * Every session comes from ort.js: native onnxruntime (Alpine's library under onnxruntime-node) with the threads asked for,
 * or onnxruntime-web (WebAssembly, one thread) when native won't load.
 */
const fs = require("node:fs");
const { runtime } = require("./ort");
const { profile } = require("./detectors");

const logs = [];  // (ort.js's and this file's lines: sent back with the next answer, detect.js logs them)
const rt = runtime({ log: (line) => logs.push(line) });
const reply = (o) => process.send(logs.length ? { ...o, logs: logs.splice(0) } : o);
let files = { nanodet: profile("nanodet").file, yolox: profile("yolox").file };
let yoloxOff = null;  // why YOLOX isn't used in this process (null: it may be)

/** A model of this process: opened the first time it is needed, with the threads asked for. */
const faceSession = (name, file, threads) => rt.session(name, file, { threads });

/**
 * The object detector to run: YOLOX when it was asked for, native onnxruntime is there and YOLOX opened on it; NanoDet
 * otherwise (YOLOX on WebAssembly is ~3x slower than NanoDet - never). -> {p: profile, m: Model}
 */
async function detector(want, threads) {
  if (want === "yolox" && !yoloxOff) {
    if (!rt.native()) yoloxOff = "no native onnxruntime";
    else if (!fs.existsSync(files.yolox)) yoloxOff = `no model file ${files.yolox}`;
    else {
      const m = await rt.session("yolox", files.yolox, { threads });
      if (m.runtime === "native") return { p: profile("yolox"), m };
      yoloxOff = "it won't open on native onnxruntime";
      m.release(); rt.cache.delete("yolox");
    }
    logs.push(`YOLOX-tiny not used (${yoloxOff}) - NanoDet instead`);
  }
  return { p: profile("nanodet"), m: await rt.session("nanodet", files.nanodet, { threads }) };
}

process.on("message", async (msg) => {
  try {
    if (msg.cmd === "plates") {
      // number plates: the plates in the car (YOLOv9-t plate detector), each read (fast-plate-ocr) - texts back, nothing kept
      const pl = require("./plates");
      const t0 = Date.now();
      const rgb = Buffer.from(msg.rgb, "base64");
      const det = await faceSession("platedet", msg.det, msg.threads);
      const { input, k } = pl.yoloInput(rgb, pl.DET_W, pl.DET_H);
      const o = (await det.run({ images: det.tensor("float32", input, [1, 3, pl.YOLO, pl.YOLO]) })).output0;
      const boxes = pl.yoloBoxes(o.data, o.dims[0], o.dims[1], k, pl.DET_W, pl.DET_H).slice(0, 4);
      const reads = [];
      if (boxes.length) {
        const ocr = await faceSession("plateocr", msg.ocr, msg.threads);
        const batch = new Uint8Array(boxes.length * 64 * 128 * 3);
        boxes.forEach((b, i) => batch.set(pl.plateInput(rgb, pl.DET_W, pl.DET_H, b), i * 64 * 128 * 3));
        const out = (await ocr.run({ input: ocr.tensor("uint8", batch, [boxes.length, 64, 128, 3]) })).plate.data;
        boxes.forEach((b, i) => reads.push({ ...pl.decodePlate(out.subarray(i * 370, (i + 1) * 370)), box: b }));
      }
      reply({ id: msg.id, ok: true, reads, boxes: boxes.length, ms: Date.now() - t0 });
      return;
    }
    if (msg.cmd === "faceprint") {
      // built-in faces: YuNet finds the face and its points, SFace makes its print - only numbers go back
      const fp = require("./faceprint");
      const t0 = Date.now();
      const rgb = Buffer.from(msg.rgb, "base64");
      const yunet = await faceSession("yunet", msg.yunet, msg.threads);
      const out = await yunet.run({ input: yunet.tensor("float32", fp.yunetInput(rgb), [1, 3, fp.SIZE, fp.SIZE]) });
      const faces = fp.decodeYunet(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.data])), msg.minScore || 0.7);
      if (!faces.length) { reply({ id: msg.id, ok: true, faces: 0, ms: Date.now() - t0 }); return; }
      const face = faces.sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])[0];  // the largest face
      const sface = await faceSession("sface", msg.sface, msg.threads);
      const emb = await sface.run({ data: sface.tensor("float32", fp.alignToSface(rgb, fp.SIZE, fp.SIZE, face.points), [1, 3, 112, 112]) });
      // (lm: whether its 5 points look like a face - the quality gate, faceprint.plausible)
      reply({ id: msg.id, ok: true, faces: faces.length, score: face.score, size: Math.round(face.box[2]), box: face.box.map((n) => Math.round(n)),
                     print: fp.normalize(emb.fc1.data), norm: fp.rawNorm(emb.fc1.data), lm: fp.plausible(face.points, face.box),  // (the raw length: the quality gate)
                     ms: Date.now() - t0 });
      return;
    }
    if (msg.cmd === "faces") {
      // every face in a picture (an uploaded photo): YuNet finds them, SFace prints each - the largest first, at most 5
      const fp = require("./faceprint");
      const rgb = Buffer.from(msg.rgb, "base64");
      const yunet = await faceSession("yunet", msg.yunet, msg.threads);
      const out = await yunet.run({ input: yunet.tensor("float32", fp.yunetInput(rgb), [1, 3, fp.SIZE, fp.SIZE]) });
      const faces = fp.decodeYunet(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.data])), msg.minScore || 0.7)
        .sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3]).slice(0, 5);
      const sface = faces.length ? await faceSession("sface", msg.sface, msg.threads) : null;
      const res = [];
      for (const face of faces) {
        const emb = await sface.run({ data: sface.tensor("float32", fp.alignToSface(rgb, fp.SIZE, fp.SIZE, face.points), [1, 3, 112, 112]) });
        res.push({ score: face.score, size: Math.round(face.box[2]), box: face.box.map((n) => Math.round(n)), print: fp.normalize(emb.fc1.data), norm: fp.rawNorm(emb.fc1.data), lm: fp.plausible(face.points, face.box) });
      }
      reply({ id: msg.id, ok: true, faces: res });
      return;
    }
    if (msg.cmd === "animalprint") {
      // the household's animals: the animal's crop (168x168 RGB; 224 before 0.24) -> DINOv2-small's picture print (its CLS token, 384 numbers)
      const t0 = Date.now();
      const rgb = Buffer.from(msg.rgb, "base64"), S = msg.size || 224, px = S * S;
      const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
      const x = new Float32Array(3 * px);
      for (let i = 0; i < px; i++) for (let c = 0; c < 3; c++) x[c * px + i] = (rgb[i * 3 + c] / 255 - mean[c]) / std[c];
      const dino = await faceSession("dino", msg.model, msg.threads);
      const out = (await dino.run({ pixel_values: dino.tensor("float32", x, [1, 3, S, S]) })).last_hidden_state.data;
      const cls = Array.from(out.subarray(0, 384));
      const n = Math.hypot(...cls) || 1;
      reply({ id: msg.id, ok: true, print: cls.map((v) => v / n), ms: Date.now() - t0 });
      return;
    }
    if (msg.cmd === "reid") {
      // body and clothes: the persons' crops (128x256 RGB) -> OSNet-AIN's 512-number print each (unit length), one batch
      const t0 = Date.now();
      const rgb = Buffer.from(msg.rgb, "base64"), W = 128, H = 256, px = W * H, B = Math.max(1, msg.n | 0);
      const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
      const x = new Float32Array(B * 3 * px);  // (any batch size: exactly the persons asked for)
      for (let k = 0; k < B; k++) {
        for (let i = 0; i < px; i++) for (let c = 0; c < 3; c++) x[k * 3 * px + c * px + i] = (rgb[(k * px + i) * 3 + c] / 255 - mean[c]) / std[c];
      }
      const net = await faceSession("reid", msg.model, msg.threads);
      const out = (await net.run({ crops: net.tensor("float32", x, [B, 3, H, W]) })).embeddings.data;
      const prints = [];
      for (let k = 0; k < B; k++) {
        const v = Array.from(out.subarray(k * 512, (k + 1) * 512));
        const n = Math.hypot(...v) || 1;
        prints.push(v.map((a) => Math.round((a / n) * 1000) / 1000));
      }
      reply({ id: msg.id, ok: true, prints, ms: Date.now() - t0 });
      return;
    }
    if (msg.cmd === "siglip") {
      // the stronger body print: SigLIP2 person re-ID (int8) - each person's crop at its own size and aspect -> 512 numbers
      // (unit length in the model). Run in a process of its own (detect.js), so its ~0.3 GB go when it is let go.
      const sg = require("./siglip");
      const t0 = Date.now();
      const net = await faceSession("siglip", msg.model, msg.threads);
      const crops = msg.crops.map((c) => ({ rgb: Buffer.from(c.rgb, "base64"), w: c.w, h: c.h }));
      const prints = [];
      for (const c of crops) {  // (one at a time: a batch of 256 patches each only adds memory)
        const out = (await net.run(sg.inputs(net.ort, [c]))).embedding.data;
        prints.push(Array.from(out, (a) => Math.round(a * 1000) / 1000));
      }
      reply({ id: msg.id, ok: true, prints, ms: Date.now() - t0 });
      return;
    }
    if (msg.cmd === "voice") {
      // "Stemme" (voice.js): a doorbell clip's sound (16 kHz mono float, in memory only) -> its speech and voice prints;
      // the speaker model only opened (and run) when there is 2 s of speech or more
      const voice = require("./voice");
      const b = Buffer.from(msg.pcm, "base64");
      const pcm = new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4));
      const vad = await faceSession("vad", msg.vad, 1);
      let spk = null;
      // (its tensors made by its own runtime: the two models may run on different ones)
      const lazy = { tensor: (type, data, dims) => ({ type, data, dims }),
                     run: async (feeds) => {
                       spk = spk || await faceSession("speaker", msg.spk, msg.threads);
                       return spk.run(Object.fromEntries(Object.entries(feeds).map(([k, t]) => [k, spk.tensor(t.type, t.data, t.dims)])));
                     } };
      const r = await voice.analyse(pcm, vad, lazy);
      reply({ id: msg.id, ok: true, ...r, voices: r.voices.map((v) => ({ ...v, e: Array.from(v.e) })) });
      return;
    }
    if (msg.cmd === "load") {
      // (each model is read the first time it is needed - faces don't need the object detector)
      files = { nanodet: msg.model || files.nanodet, yolox: msg.yolox || files.yolox };
      rt.native();
      reply({ id: msg.id, ok: true, runtime: rt.kind, why: rt.why, version: rt.version });
      return;
    }
    if (msg.cmd === "run") {
      // the object detector (detectors.js: NanoDet-Plus or YOLOX-tiny): a frame in, its boxes out - labels.js reads them
      const { p, m } = await detector(msg.detector, msg.threads);
      const lib = p.lib();
      const buf = Buffer.from(msg.rgb, "base64");
      const t0 = Date.now();
      const x = lib.preprocess(buf, msg.w, msg.h);
      const out = await m.run({ [m.inputNames[0]]: m.tensor("float32", x, [1, 3, lib.S, lib.S]) });
      const r = lib.decode(out[m.outputNames[0]].data, msg.w, msg.h);
      reply({ id: msg.id, ok: true, ms: Date.now() - t0, model: p.name, runtime: m.runtime, ...r });
    }
  } catch (e) {
    reply({ id: msg.id, ok: false, error: String((e && e.message) || e).slice(0, 300) });
  }
});
