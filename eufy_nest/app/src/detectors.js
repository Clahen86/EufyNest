"use strict";
/**
 * The object detectors, each with what labels.js and detect.js need of it: its input/output (preprocess/decode, both
 * COCO's 80 classes) and its own thresholds - a score from one model doesn't mean the same from another.
 *
 *  - nanodet: NanoDet-Plus-m 416 - Let, every ARM board, and wherever native onnxruntime isn't there (WebAssembly)
 *  - yolox:   YOLOX-tiny 416 fp32 - Normal and Høj on x64 with native onnxruntime (detect-worker.js picks it there only)
 *
 * The bands (detect.js): `person` the full threshold, `personLow` the low persons kept only when followed (tracks.js
 * lowPersons), `animalLow`/`animalPet` an animal read lower (two frames / Eufy said "pet"), `animalWeak` a cat or dog only
 * a candidate for the household's own animals. YOLOX's were measured on the same 51 clips as NanoDet's (2026-12-30): its
 * first false person frame at 0.40, none at 0.45; at 0.30 as much noise as NanoDet's 0.35 - which the following clears.
 */
const { THRESHOLDS } = require("./labels");

const PROFILES = {
  nanodet: {
    name: "nanodet", title: "NanoDet-Plus-m 416", file: "/app/model/nanodet-plus-m_416.onnx",
    lib: () => require("./nanodet"),
    thresholds: THRESHOLDS, personLow: 0.35, animalLow: 0.5, animalPet: 0.45, animalWeak: 0.3,
  },
  yolox: {
    name: "yolox", title: "YOLOX-tiny 416", file: "/app/model/yolox_tiny.onnx", nativeOnly: true,
    lib: () => require("./yolox"),
    thresholds: { person: 0.45, car: 0.55, bicycle: 0.55, motorcycle: 0.55, animal: 0.55 },
    personLow: 0.3, animalLow: 0.45, animalPet: 0.4, animalWeak: 0.3,
  },
};

/** A profile by name (anything else: NanoDet, the one every machine can run). */
const profile = (name) => PROFILES[name] || PROFILES.nanodet;

/**
 * The detector a recognition level wants (recognition.effective's result): YOLOX on Normal/Høj on x64, NanoDet otherwise.
 * EUFY_NEST_DETECTOR=nanodet|yolox overrides. (Only a wish: without native onnxruntime the worker still runs NanoDet.)
 */
function wanted(r, { arch = process.arch, env = process.env } = {}) {
  const forced = String(env.EUFY_NEST_DETECTOR || "").toLowerCase();
  if (PROFILES[forced]) return forced;
  const parts = (r && r.parts) || {};
  const level = r && r.level !== "custom" ? r.level : parts.allframes ? "high" : parts.bodyplus ? "normal" : "low";
  return arch === "x64" && (level === "normal" || level === "high") ? "yolox" : "nanodet";
}

/** Native intra-op threads for a level: one on Let (as before), two on Normal/Høj. */
function threadsFor(r) {
  const parts = (r && r.parts) || {};
  const level = r && r.level !== "custom" ? r.level : parts.bodyplus ? "normal" : "low";
  return level === "normal" || level === "high" ? 2 : 1;
}

module.exports = { PROFILES, profile, wanted, threadsFor };
