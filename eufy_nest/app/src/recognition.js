"use strict";
/**
 * Recognition in three levels - Let, Normal, Høj - so a Raspberry Pi and a strong mini PC each get what they can carry.
 * A level only sets its parts; "Avanceret" can turn each on or off ("custom": the level then reads Tilpasset).
 *  - reid:      body and clothes as a whole-person print (OSNet-AIN re-ID, 9 MB, ~0.2 s a crop): "sandsynligvis" only, and
 *               the people of a visit counted across cameras - on every level
 *  - bodyplus:  the stronger body print (SigLIP2 person re-ID, int8, 107 MB, ~1.1 s a crop, +0.3 GB while loaded) - only
 *               for a person without a recognised face, and on at most 2 sure visits a person a day to learn; may give a
 *               sure name when its household layer is clear (hints.js body()). Never on Let.
 *  - allframes: more frames of a clip searched for a face, the clearest one kept
 * "auto" (the default) picks the level the machine can carry - the first time and after a move to other hardware.
 */
const os = require("node:os");

const PARTS = ["reid", "bodyplus", "allframes"];  // (gait went in 0.24: it hardly told anyone apart at a door)
const LEVELS = {
  low: { reid: true, bodyplus: false, allframes: false },
  normal: { reid: true, bodyplus: true, allframes: false },
  high: { reid: true, bodyplus: true, allframes: true },
};

/** The level this machine can carry: cores and memory (an ARM board one step lower - its cores are slower; an x64 core is fast enough for Normal from 2 cores). */
function machineLevel({ cores = os.cpus().length, mem = os.totalmem(), arch = process.arch } = {}) {
  const gb = mem / 1024 ** 3;
  const arm = /arm/.test(arch);
  if (!arm && cores >= 4 && gb >= 7) return "high";
  if (arm ? cores >= 4 && gb >= 7 : cores >= 2 && gb >= 3.5) return "normal";
  return "low";
}

/** The level in use ("auto" resolved) and its parts. -> {level, chosen, recommended, parts: {reid, bodyplus, allframes}} */
function effective(s, machine = machineLevel()) {
  const chosen = s.recognition || "auto";
  if (chosen === "custom") {
    return { level: "custom", chosen, recommended: machine, parts: Object.fromEntries(PARTS.map((k) => [k, !!s[k]])) };
  }
  const level = chosen === "auto" ? machine : (LEVELS[chosen] ? chosen : machine);
  return { level, chosen, recommended: machine, parts: { ...LEVELS[level] } };
}

/** Where a clip is searched for a face: a frame a second (6), or three a second (up to 30) with "alle billeder". */
function faceFrames(parts) { return parts.allframes ? { fps: 3, frames: 30 } : { fps: 1, frames: 6 }; }

/**
 * How much of a clip the person detection reads after its first 3 s (detect.js scanStep): Let spreads its 17 frames over the
 * whole clip (no more work), Normal and Høj read 2 a second - at most 40 / 60 frames (~2 / ~3 s a clip on a 4-core x64).
 */
function clipScan(r) {
  const level = r.level === "custom" ? (r.parts.allframes ? "high" : r.parts.bodyplus ? "normal" : "low") : r.level;
  if (level === "high") return { step: 0.5, max: 60 };
  if (level === "normal") return { step: 0.5, max: 40 };
  return { spread: true, max: 17 };
}

/** How many frames of each person are tried for their clearest face (bestface.js) - each ~0.1-0.2 s. */
function faceTries(r) { const s = clipScan(r); return s.spread ? 3 : s.max >= 60 ? 8 : 5; }

module.exports = { LEVELS, PARTS, machineLevel, effective, faceFrames, faceTries, clipScan };
