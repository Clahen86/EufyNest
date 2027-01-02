"use strict";
/**
 * EufyNest's own detection: person, car, animal - on a fetched clip, after the event. Never on live video, never wakes a
 * camera.
 *
 * Per clip: 4 frames a second for its first 3 seconds (people are often only in the picture at the start, or at its edge),
 * then 1 a second - at most `maxFrames`, scaled down (416x234), read by ffmpeg at the lowest priority; the model runs
 * in its own process at nice 19 with one thread. Skipped when the CPU is already busy, stopped after
 * `limitMs`. Its own time is kept, so it can be shown in Home Assistant.
 */
const { fork, spawn, execFile } = require("node:child_process");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const detectors = require("./detectors");
const { frameHits, best, THRESHOLDS, personOrAnimal, largeAnimals, reflections } = require("./labels");
const { personTracks, followed, viewsOf, carTracks, lowPersons, iou: iouOf } = require("./tracks");
const { frameQuality, airy } = require("./bestface");
const { brighten, cropFit, unfit, padTo, frameChange, isIR, movingBoxes, meanColour } = require("./image");
// (NanoDet's bands - detectors.js keeps each detector's; YOLOX has its own)
const { animalLow: ANIMAL_LOW, animalPet: ANIMAL_PET } = detectors.profile("nanodet");
// persons are read from PERSON_LOW: a box under the usual threshold stays only as part of a person followed through the
// clip who moves (tracks.lowPersons) - a person far off or in the dark scored 0.35-0.5 and was never counted
const PERSON_LOW = detectors.profile("nanodet").personLow;
// a cat or dog read this low (or found at the feet without Eufy's "pet") is never an animal by itself - only a candidate
// for the second look at the household's own animals (_ownSecondLook)
const ANIMAL_WEAK = detectors.profile("nanodet").animalWeak;
// the second look: at most this many crops (weak boxes first, then something moving where no box was) printed by DINOv2
const SECOND_LOOKS = 3;
const MOVE_MIN = 0.003, MOVE_MAX = 0.12, MOVE_CELLS = 2;  // a moving region this share of the picture: an animal's size (not a leaf, not a car)
// Eufy said "pet" and our first look found no animal: a small dog walks at people's feet and is a few pixels at 416 -
// the lower part of up to PET_LOOKS persons (widened, the dog walks beside) is cut out, upscaled and read again
const PET_LOOKS = 3;
// a low animal beside a person (no "pet" from Eufy): this many of its largest boxes printed to see if it is the household's
// (it must match one as animals.js names it - "maybe" 0.6 or more. A lower bar didn't hold on real clips 2026-12-30: a
// person read as a "dog" reached 0.33 against a taught picture with the owner's legs in it, the household's dog on a
// camera none of its pictures came from 0.37-0.42 - too close. A sure sighting is learnt once a day: more camera views)
const LOW_LOOKS = 3;
const LOW_ANIMAL_MAX_AREA = 0.35;  // an animal under its usual threshold this big is a person close up, not a dog  // an animal read lower than its usual 0.65: two frames, or Eufy said "pet"
const COLOURS = ["red", "blue", "yellow", "lime"];  // the frames round each person on a picture with several (markFrame)

// A still picture (Eufy's event picture): ffmpeg's fps filter gives NO frame for it - so it's read as its one frame.
/** The average of some RGB pixels -> a plain colour name (as Eufy/the lookups name them: white, black, grey …). */
function colourName(rgb) {
  let r = 0, g = 0, b = 0;
  const n = Math.floor(rgb.length / 3);
  for (let i = 0; i < n; i++) { r += rgb[3 * i]; g += rgb[3 * i + 1]; b += rgb[3 * i + 2]; }
  r /= n; g /= n; b /= n;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, sat = max - min;
  if (sat < 28) return l > 175 ? "white" : l < 60 ? "black" : "grey";
  const h = (max === r ? ((g - b) / sat) % 6 : max === g ? (b - r) / sat + 2 : (r - g) / sat + 4) * 60;
  const hue = (h + 360) % 360;
  if (hue < 20 || hue >= 340) return l < 90 ? "brown" : "red";
  if (hue < 45) return l < 110 ? "brown" : "orange";
  if (hue < 70) return "yellow";
  if (hue < 170) return "green";
  if (hue < 260) return "blue";
  return "red";
}

/** A moving region where a dog walks with its people: beside the person (a person's width to each side), in the lower half
 * of them down to a bit below the feet, and smaller than them. */
function atFeet(r, p) {
  const ph = p[2] - p[0], pw = p[3] - p[1];
  const my = (r[0] + r[2]) / 2, mx = (r[1] + r[3]) / 2;
  return my >= p[0] + 0.5 * ph && r[2] <= p[2] + 0.15 * ph && mx >= p[1] - pw && mx <= p[3] + pw && r[2] - r[0] <= 0.8 * ph;
}
const overlapArea = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const isImage = (f) => /\.(jpe?g|png|webp)$/i.test(String(f || ""));

const W = 416, H = 234;  // (NanoDet's 416, 16:9 like the cameras)
const DENSE_FPS = 4;     // frames a second at the start of a clip, for `dense` seconds (then 1 a second)

/** The second in the clip of frame i, read `dense` seconds at 4 a second and then one every `step` seconds (1 before 0.25.3). */
function frameTime(i, dense, step = 1) {
  const n = dense * DENSE_FPS;
  return i < n ? i / DENSE_FPS : dense + (i - n) * step;
}

/**
 * How a clip is read after its first seconds (recognition.js scan): {step, max} - a frame every `step` seconds, at most
 * `max` frames; {spread: true, max}: the same frames spread over the whole clip (Let - no more work than before). A second
 * person walking in behind the first at 12 s was never read when it stopped at 8 s (17 frames, 1 a second).
 */
function scanStep(scan, dense, seconds) {
  if (!scan || !scan.spread) return Math.max(0.25, Number(scan && scan.step) || 1);
  const left = Math.max(1, (Number(scan.max) || 17) - dense * DENSE_FPS);
  return seconds > dense ? Math.max(1, Math.ceil((seconds - dense) / left)) : 1;
}

/** The CPU is busy: the 1-minute load over this share of its cores. */
function cpuBusy(share = 0.8) {
  const cores = Math.max(1, os.cpus().length);
  return os.loadavg()[0] / cores > share;
}

const ANIMAL_SIZE = 168;  // the animal crop's side for DINOv2 (a multiple of its 14 px patches)
const STRONG_IDLE_MS = 10 * 60e3;  // SigLIP2's own process is let go after 10 minutes without use (its ~0.3 GB with it)
const EDGE = 0.01;                 // a box this close to the picture's edge is cut off by it

/**
 * The person's best crop for the stronger body print: the largest box that doesn't touch the picture's edge - unless it
 * is much smaller than the largest (a doorbell's close-up always touches the bottom). -> {at, box, area} | null
 */
function bodyCrop(hits, at) {
  let big = null, free = null;
  hits.forEach((h, i) => {
    for (const x of h) {
      if (x.label !== "person" || !x.box) continue;
      const [y0, x0, y1, x1] = x.box;
      const c = { at: at[i], box: x.box, area: x.area != null ? x.area : (y1 - y0) * (x1 - x0) };
      if (!big || c.area > big.area) big = c;
      if (y0 > EDGE && x0 > EDGE && y1 < 1 - EDGE && x1 < 1 - EDGE && (!free || c.area > free.area)) free = c;
    }
  });
  return free && big && free.area >= big.area * 0.5 ? free : big;
}

class Detector {
  /**
   * @param {object} opts  model, ffmpeg, threads, maxFrames, limitMs, thresholds, busy() -> bool, infer (tests: async (rgb, w, h) -> {classes, scores, boxes, num, ms})
   */
  constructor({ model = "/app/model/nanodet-plus-m_416.onnx", ffmpeg = "ffmpeg", threads = 1, maxFrames = 17, dense = 3, limitMs = 20e3,
                thresholds = THRESHOLDS, busy = cpuBusy, infer = null, frames = null,
                yunet = "/app/model/face_detection_yunet_2023mar.onnx", sface = "/app/model/face_recognition_sface_2021dec.onnx",
                plateDet = "/app/model/yolo_v9_t_384_plates.onnx", plateOcr = "/app/model/cct_s_v2_global.onnx",
                animalModel = "/app/model/dinov2_small_q.onnx",
                reidModel = "/app/model/osnet_ain_x1_0.onnx", strongModel = "/app/model/siglip2_reid_int8.onnx", strongIdleMs = STRONG_IDLE_MS,
                personLow = PERSON_LOW, yoloxModel = detectors.profile("yolox").file, want = "nanodet",
                vadModel = "/app/model/silero_vad.onnx", voiceModel = "/app/model/campplus_en_voxceleb.onnx",
                log = (line) => console.log(line) } = {}) {
    // (want: the object detector asked for - detectors.wanted() by the recognition level, runtime.js; threads: native
    // onnxruntime's threads, 1 on Let and 2 on Normal/Høj - WebAssembly always runs on one)
    Object.assign(this, { model, ffmpeg, threads, maxFrames, dense, limitMs, thresholds, busy, yunet, sface, plateDet, plateOcr, animalModel, reidModel,
                          strongModel, strongIdleMs, personLow, yoloxModel, want, vadModel, voiceModel, log });
    this.wasmOnly = false;  // native onnxruntime crashed a worker once: WebAssembly from then on (until a restart)
    this.strong = null;  // SigLIP2's own process: started on first need, let go when idle (_strongAsk)
    this.strongWait = new Map();
    this.faceFrames = { fps: 1, frames: 6 };  // where a clip is searched for a face ("alle billeder": more, recognition.js)
    this.faceTries = 5;  // how many of a person's frames are tried for their clearest face (recognition.js faceTries)
    this.scan = { step: 1, max: maxFrames };  // how the rest of a clip is read (recognition.js clipScan)
    this._infer = infer;
    this._frames = frames;  // (tests: async (file) -> [Buffer rgb])
    this.child = null;
    this.ids = 0;
    this.wait = new Map();
    this.stats = { clips: 0, frames: 0, last_ms: null, avg_ms: null, per_frame_ms: null, skipped: 0, last_skip: null, runtime: null, model: null };
  }

  /** A worker process (the detector's or SigLIP2's): nice 19, WebAssembly-only once native has crashed one. */
  _fork(onMessage, onExit) {
    const env = this.wasmOnly ? { ...process.env, EUFY_NEST_ORT: "wasm" } : process.env;
    const child = fork(path.join(__dirname, "detect-worker.js"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], env });
    try { os.setPriority(child.pid, 19); } catch (_e) { /* not allowed: it still runs */ }
    child.on("message", (m) => { if (m && m.logs) for (const l of m.logs) this.log(`detection: ${l}`); onMessage(m); });
    child.on("exit", (code, signal) => {
      // (killed by a crash - not by stop(): native onnxruntime is the likely cause, so the next worker runs WebAssembly)
      if (signal && !["SIGTERM", "SIGKILL", "SIGINT"].includes(signal) && !this.wasmOnly && this.stats.runtime !== "wasm") {
        this.wasmOnly = true;
        this.log(`detection: the model process crashed (${signal}) - using onnxruntime-web (WebAssembly) from now on; see docs/maintenance.md`);
      }
      onExit(code, signal);
    });
    return child;
  }

  /** The bands of the detector that read a frame (detectors.js): NanoDet's as set here, YOLOX's own. */
  _bands(model) {
    if (model === "yolox") return detectors.profile("yolox");
    return { thresholds: this.thresholds, personLow: this.personLow, animalLow: ANIMAL_LOW, animalPet: ANIMAL_PET, animalWeak: ANIMAL_WEAK };
  }

  async _start() {
    if (this.child) return;
    const child = this._fork((m) => { const w = this.wait.get(m.id); if (w) { this.wait.delete(m.id); w(m); } },
      () => { if (this.child === child) this.child = null; for (const w of this.wait.values()) w({ ok: false, error: "the model stopped" }); this.wait.clear(); });
    this.child = child;
    const r = await this._ask({ cmd: "load", model: this.model, yolox: this.yoloxModel, threads: this.threads }, 120e3);
    if (!r.ok) { this.stop(); throw new Error(r.error || "the model didn't load"); }
    // (WebAssembly: the worker's own line already said why)
    if (r.runtime === "native" && this.stats.runtime !== "native") this.log(`detection: native onnxruntime${r.version ? ` ${r.version}` : ""}`);
    this.stats.runtime = r.runtime || null;
  }

  _ask(msg, ms) {
    return new Promise((ok) => {
      const id = ++this.ids;
      const t = setTimeout(() => { this.wait.delete(id); ok({ ok: false, error: "timeout" }); }, ms);
      this.wait.set(id, (m) => { clearTimeout(t); ok(m); });
      this.child.send({ ...msg, id });
    });
  }

  async _infer1(rgb) {
    if (this._infer) return this._infer(rgb, W, H);
    await this._start();
    const r = await this._ask({ cmd: "run", rgb: rgb.toString("base64"), w: W, h: H, detector: this.want, threads: this.threads }, 15e3);
    if (!r.ok) throw new Error(r.error);
    if (r.model && r.model !== this.stats.model) {
      const n = r.runtime === "native" ? this.threads : 1;
      this.log(`detection: object detector ${detectors.profile(r.model).title} (${r.runtime === "native" ? "native" : "WebAssembly"}, ${n} thread${n > 1 ? "s" : ""})`);
    }
    this.stats.model = r.model || this.stats.model;
    return r;
  }

  /**
   * The clip's frames, small: 4 a second for its first `dense` seconds, then 1 a second (frameTime), at most maxFrames,
   * decoded by ffmpeg at the lowest priority.
   */
  frames(file, step = 1) {
    if (this._frames) return this._frames(file);
    const n = this.dense * DENSE_FPS, k = Math.max(1, Math.round(step * DENSE_FPS));  // (every k-th of 4 a second)
    const vf = isImage(file) ? `scale=${W}:${H}`
      : n ? `fps=${DENSE_FPS},select=lt(n\\,${n})+not(mod(n-${n}\\,${k})),scale=${W}:${H}` : `fps=${DENSE_FPS},select=not(mod(n\\,${k})),scale=${W}:${H}`;
    return new Promise((ok, fail) => {
      const p = execFile(this.ffmpeg, ["-v", "error", "-i", file, "-vf", vf, "-fps_mode", "passthrough",
        "-frames:v", String(isImage(file) ? 1 : this._max()),
        "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { encoding: "buffer", maxBuffer: W * H * 3 * (this._max() + 1) }, (err, out) => {
        if (err) { fail(err); return; }
        const n = Math.floor(out.length / (W * H * 3));
        ok(Array.from({ length: n }, (_v, i) => out.subarray(i * W * H * 3, (i + 1) * W * H * 3)));
      });
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
    });
  }

  _max() { return Math.max(1, Number(this.scan && this.scan.max) || this.maxFrames); }

  /** The clip's length in seconds (ffprobe beside ffmpeg) - only for Let's spread; null when it can't tell. */
  duration(file) {
    if (this._duration) return this._duration(file);
    const probe = this.ffmpeg.replace(/ffmpeg$/, "ffprobe");
    return new Promise((ok) => {
      execFile(probe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { timeout: 5e3 }, (err, out) => {
        const d = Number(String(out || "").trim());
        ok(err || !(d > 0) ? null : d);
      });
    });
  }

  /**
   * Several frames of a clip as pictures, in one reading: `times` (seconds, on the 4-a-second raster frames() reads) and
   * `fileOf(t)` where each goes. -> the times written
   */
  async frameShots(file, times, fileOf) {
    const ns = [...new Set(times.map((t) => Math.round(t * DENSE_FPS)))].sort((a, b) => a - b);
    if (!ns.length) return [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shots-"));
    try {
      await new Promise((ok) => {
        const p = spawn(this.ffmpeg, ["-v", "error", "-y", "-i", file, "-vf", `fps=${DENSE_FPS},select='${ns.map((n) => `eq(n,${n})`).join("+")}'`,
          "-fps_mode", "passthrough", "-frames:v", String(ns.length), "-q:v", "3", path.join(dir, "%d.jpg")], { stdio: "ignore" });
        try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
        p.on("exit", ok);
        p.on("error", ok);
      });
      const out = [];
      for (const [i, n] of ns.entries()) {
        const src = path.join(dir, `${i + 1}.jpg`), t = times.find((x) => Math.round(x * DENSE_FPS) === n), dst = fileOf(t);
        if (dst && fs.existsSync(src)) { fs.copyFileSync(src, dst); out.push(t); }
      }
      return out;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  /** One frame of the clip as a picture (the best one for a label) - full size, from the clip itself. */
  saveFrame(file, second, out) {
    return new Promise((ok) => {
      const p = spawn(this.ffmpeg, ["-v", "error", "-y", "-ss", String(second), "-i", file, "-frames:v", "1", "-q:v", "3", out], { stdio: "ignore" });
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
      p.on("exit", (code) => ok(code === 0));
      p.on("error", () => ok(false));
    });
  }

  /**
   * Detect on one clip. -> {labels: {person: {score, frame, area, box}}, frames, ms, skipped?: "busy"|"error", timeout?}
   * Nothing found on any frame: labels {} (the visit may be "ingen" - nothing).
   */
  async detect(file, { pet = false, align = null, mask = null } = {}) {
    if (this.busy()) {
      this.stats.skipped += 1;
      this.stats.last_skip = "busy";
      return { labels: {}, frames: 0, ms: 0, skipped: "busy" };
    }
    const t0 = Date.now();
    let frames, step = 1, seconds = null, lastAt = null;
    try {
      // (the clip's length: for Let's spread, and to know whether the frames read reached its end)
      if (!isImage(file) && ((this.scan && this.scan.spread) || !this._frames || this._duration)) seconds = await this.duration(file);
      if (!isImage(file)) step = scanStep(this.scan, this.dense, this.scan && this.scan.spread ? seconds : 0);
      frames = (await this.frames(file, step)).slice(0, this._max());
      // the clip's last frame too, when the frames read stopped before its end: someone at the door at the very end (or
      // the car gone by then) was never seen
      if (!isImage(file)) {
        const last = await this._lastFrame(file, frames.length, step, seconds).catch(() => null);
        if (last) { frames.push(last.rgb); lastAt = last.at; }
      }
    } catch (_e) { return { labels: {}, frames: 0, ms: Date.now() - t0, skipped: "error" }; }
    const hits = [], weak = [];
    // the bands of the detector that read the clip (detectors.js: NanoDet's or YOLOX's own - one model a clip)
    let B = null, personFull = 0.5, animalFrom = pet ? ANIMAL_PET : ANIMAL_LOW;
    const bandsOf = (model) => {
      B = this._bands(model);
      personFull = (B.thresholds || {}).person ?? 0.5;
      animalFrom = pet ? B.animalPet : B.animalLow;
    };
    let timeout = false, inferMs = 0;
    for (const rgb of frames) {
      if (Date.now() - t0 > this.limitMs) { timeout = true; break; }
      let r;
      try { r = await this._infer1(rgb); } catch (_e) { return { labels: {}, frames: hits.length, ms: Date.now() - t0, skipped: "error" }; }
      if (!B) bandsOf(r.model);
      inferMs += r.ms || 0;
      const h = frameHits(r.classes, r.scores, r.boxes, r.num, { ...B.thresholds, person: Math.min(B.personLow, personFull), personFull,
                                                                 animal: Math.min(B.animalWeak, animalFrom) });
      // (a cat or dog under the animal threshold: only a candidate for the household's own animals, never an animal yet)
      weak.push(h.filter((x) => x.label === "animal" && x.score < animalFrom && ["cat", "dog"].includes(x.species) && x.area <= LOW_ANIMAL_MAX_AREA));
      hits.push(h.filter((x) => !(x.label === "animal" && x.score < animalFrom)));
    }
    if (!B) bandsOf(null);  // (no frame read)
    // "Ignorer områder" (masks.js): a detection in one of the camera's masks is no detection at all - gone before anything
    // is made of it. A fixed camera's here; a turning camera's below, once each frame's shift is known.
    const masked = { n: 0, labels: new Set() };
    const unmask = (list, off) => list.filter((x) => {
      if (!mask.test(x.box, x.label, off)) return true;
      masked.n += 1; masked.labels.add(x.label);
      return false;
    });
    if (mask && !mask.ptz) for (let i = 0; i < hits.length; i++) { hits[i] = unmask(hits[i], null); weak[i] = unmask(weak[i], null); }
    const ir = frames.slice(0, hits.length).map((f) => isIR(f) === true);  // (night pictures: no colour, and prints never compared with day ones)
    // the picture's change frame to frame (the camera switching its view), and the low persons kept only when followed
    const changes = hits.map((_h, i) => (i ? frameChange(frames[i - 1], frames[i]) : 0));
    if (hits.length > 1) lowPersons(hits, viewsOf(changes, hits.map((h) => h.filter((x) => !(x.label === "person" && x.score < personFull)).map((x) => x.box))), personFull);
    else for (const h of hits) for (let i = h.length - 1; i >= 0; i--) if (h[i].label === "person" && h[i].score < personFull) h.splice(i, 1);
    // Eufy saw a pet and we didn't: a second, closer look at the persons' feet - also without Eufy's "pet" when the house
    // has taught an animal (what is found then is only a candidate for the second look below, never an animal by itself)
    const houseKnows = this._houseKnows();
    if ((pet || houseKnows) && !timeout && hits.some((h) => h.some((x) => x.label === "person")) && !hits.some((h) => h.some((x) => x.label === "animal"))) {
      const t = await this._petsAtFeet(frames, hits, t0, pet ? null : weak, B);
      inferMs += t.ms; timeout = t.timeout;
    }
    // A dog far off or in the dark scores low (it was missed at 0.65). Read lower, but trusted only when Eufy itself
    // said "pet", or when it is in two frames - a crouching person read as a dog once at 0.61 stays out
    const full = (B.thresholds || {}).animal ?? 0.65;
    // read lower only as a cat or a dog, and never as a box over most of the picture: NanoDet reads a person right at the
    // door as a "bird" filling the frame at 0.5-0.55, frame after frame (a real doorbell clip)
    for (const h of hits) for (let i = h.length - 1; i >= 0; i--) {
      const x = h[i];
      if (x.label === "animal" && x.score < full && (!["cat", "dog"].includes(x.species) || x.area > LOW_ANIMAL_MAX_AREA)) h.splice(i, 1);
    }
    if (!pet && hits.filter((h) => h.some((x) => x.label === "animal")).length < 2) {
      for (const [k, h] of hits.entries()) for (let i = h.length - 1; i >= 0; i--) {
        if (h[i].label !== "animal" || h[i].score >= full) continue;
        if (["cat", "dog"].includes(h[i].species)) weak[k].push(h[i]);  // (one frame only: still a candidate for the second look)
        h.splice(i, 1);
      }
    }
    // each frame's second in the clip; the extra frames of the first seconds count for the labels and the crowd, while the
    // tracks below stay 1 a second (coming/going, the car that left read them so)
    const dense = isImage(file) ? 0 : this.dense;
    const at = hits.map((_h, i) => (lastAt != null && i === frames.length - 1 ? lastAt : frameTime(i, dense, step)));
    // a person in the clip and Eufy said no "pet": a low dog or cat (under the full threshold, even in several frames) is
    // kept only when it is one of the household's own animals (its picture print) - a family member at the door was a
    // "dog" at 0.6 in several frames. A sure animal, or Eufy's "pet", as before; nothing learnt: such a low animal goes
    let lowAnimal = null;
    if (!pet && hits.some((h) => h.some((x) => x.label === "person")) && hits.some((h) => h.some((x) => x.label === "animal" && x.score < full))) {
      lowAnimal = await this._ownLowAnimal(file, hits, at, full, t0);
      if (!lowAnimal.keep) for (const h of hits) for (let i = h.length - 1; i >= 0; i--) if (h[i].label === "animal" && h[i].score < full) h.splice(i, 1);
    }
    // a person in the clip and no animal counts: a second look for the household's own animal - the weak cat/dog boxes and
    // what moved where no box was, printed (DINOv2) and kept only on a match with a taught animal (0.6, as animals.js)
    let secondLook = null;
    if (houseKnows && !timeout && hits.some((h) => h.some((x) => x.label === "person")) && !hits.some((h) => h.some((x) => x.label === "animal"))) {
      const looked = lowAnimal ? lowAnimal.looked || 0 : 0;
      if (looked < LOW_LOOKS) secondLook = await this._ownSecondLook(file, frames, hits, weak, at, changes, t0);
    }
    // a horse, cow or sheep on a person, or beside one and not sure: the person read wrong (before personOrAnimal, so such
    // an "animal" never takes the person with it)
    largeAnimals(hits);
    // the household's dog read as a person AND a dog on the same spot: only the surer one (after the weak animals went, so
    // a doubtful dog never takes a real person with it)
    for (let i = 0; i < hits.length; i++) hits[i] = personOrAnimal(hits[i]);
    // the camera's views (a switch from close to wide after 2-3 s) and every car followed within its own view - not only
    // the largest: a parked car beside the camera, seen from the side, was the largest and its plate is never visible
    // (the low persons kept left out, as before them: the views - and so the cars' tracks - stay as they were)
    const views = viewsOf(changes, hits.map((h) => h.filter((x) => !(x.label === "person" && x.score < personFull)).map((x) => x.box)));
    // a camera with a boundary line (boundary.js): each frame's shift against the picture the line was drawn on (a camera
    // that turns), only frames with a person or a car - the feet are then placed on that picture, and the cars' boxes too:
    // a parked car the turning camera slides across its picture stands still there
    let offs = null;
    if (typeof align === "function") {
      // (with masks on a turning camera: an animal's frame is placed too - it may be masked)
      const want = (x) => x.label === "person" || x.label === "car" || (mask && mask.ptz && x.label === "animal");
      try { offs = align(frames.slice(0, hits.length), ir, views, W, H, hits.map((h) => h.some(want))); } catch (_e) { offs = null; }
    }
    // a turning camera's masks: moved with each frame's shift (unknown shift: that frame isn't masked - never the wrong place)
    if (mask && mask.ptz) for (let i = 0; i < hits.length; i++) hits[i] = unmask(hits[i], Array.isArray(offs) && Array.isArray(offs[i]) ? offs[i] : null);
    // the small (far-off) detections left, each with its frame's shift: where a mask may be suggested (masks.js record)
    const small = [];
    for (let i = 0; i < hits.length && small.length < 60; i++) {
      for (const x of hits[i]) if (x.area <= 0.03 && small.length < 60) small.push({ box: x.box, label: x.label, ...(Array.isArray(offs) ? { off: offs[i] ?? null } : {}) });
    }
    // (each car's colour in the small frame: the pieces of one parked car joined only at the same colour)
    const colour = (i, box) => meanColour(frames[i], W, H, box);
    const cars = carTracks(hits.map((h) => h.filter((x) => x.label === "car")), at, views, ir, { offs, colour });
    // a person in a parked car's window (a passer-by's reflection): not a person - every car box of a car that stood still
    // the whole clip (each frame's own box of it: the same spot as its largest)
    const still = cars.filter((c) => c.motion === "parked");
    if (still.length) {
      reflections(hits, hits.map((h, i) => h.filter((x) => x.label === "car" && still.some((c) => c.view === (views[i] || 0) && iouOf(c.box, x.box) > 0.7)).map((x) => x.box)));
    }
    const ms = Date.now() - t0;
    const whole = hits.filter((_h, i) => Number.isInteger(at[i]));
    // the person's size frame by frame (the largest box, null without one): growing = coming towards the camera
    const track = whole.map((h) => { const a = h.filter((x) => x.label === "person").map((x) => x.area); return a.length ? Math.round(Math.max(...a) * 10000) / 10000 : null; });
    const s = this.stats;
    s.clips += 1;
    s.frames += hits.length;
    s.last_ms = ms;
    s.avg_ms = Math.round(s.avg_ms == null ? ms : s.avg_ms * 0.8 + ms * 0.2);
    s.per_frame_ms = hits.length ? Math.round(inferMs / hits.length) : s.per_frame_ms;
    // every person in the frame where most people are (several at the door: each one's box - not only the largest); as many
    // persons: the frame with more animals beside them (a coloured frame round the dog too), then the larger persons
    // Only persons followed in at least two frames count (a coloured frame, the group, the crowd): NanoDet's second box on
    // one walker close to the doorbell, in one frame only, gave two frames on one person (a real visit). A clip of one
    // frame (or a still picture) as before; nobody followed at all: the largest person of the fullest frame, alone
    const sure = hits.length > 1 ? followed(hits.map((h) => h.filter((x) => x.label === "person").map((x) => x.box))) : null;
    const anyone = !sure || sure.size > 0;
    let crowdFrame = -1, crowd = [], pets = [];
    hits.forEach((h, frame) => {
      let ps = h.filter((x) => x.label === "person" && (!sure || sure.has(x.box)));
      if (!anyone) ps = h.filter((x) => x.label === "person").sort((a, b) => b.area - a.area).slice(0, 1);
      const as = h.filter((x) => x.label === "animal");
      const area = ps.reduce((a, x) => a + x.area, 0);
      if (ps.length > crowd.length || (ps.length === crowd.length && ps.length && (as.length > pets.length ||
          (as.length === pets.length && area > crowd.reduce((a, x) => a + x.area, 0))))) { crowd = ps; pets = as; crowdFrame = frame; }
    });
    // several in one frame: of the frames that have them all, the one showing them best (whole, apart - bestface.js) - the
    // largest was often somebody's back, cut off by the border. The best few go along: a face seen there may decide
    let crowdFrames = [];
    if (crowd.length + pets.length >= 2) {
      crowdFrames = hits.map((h, frame) => ({ frame: at[frame], i: frame, persons: h.filter((x) => x.label === "person" && (!sure || sure.has(x.box))),
                                              animals: h.filter((x) => x.label === "animal") }))
        .filter((f) => f.persons.length === crowd.length && f.animals.length === pets.length)
        .map((f) => ({ ...f, q: frameQuality(f.persons.map((p) => p.box)) })).sort((a, b) => b.q - a.q).slice(0, 6);
      if (crowdFrames.length) { crowd = crowdFrames[0].persons; pets = crowdFrames[0].animals; crowdFrame = crowdFrames[0].i; }
      const order = (l, frame) => l.sort((a, b) => b.area - a.area).map((x) => ({ ...x, frame }));
      crowdFrames = crowdFrames.map((f) => ({ frame: f.frame, persons: order(f.persons, f.frame), animals: order(f.animals, f.frame) }));
    }
    const persons = crowd.sort((a, b) => b.area - a.area).map((x) => ({ ...x, frame: at[crowdFrame] }));
    // the animals in that same frame (for their own coloured frames: "the red one is Rex, not a person")
    const crowdAnimals = pets.sort((a, b) => b.area - a.area).map((x) => ({ ...x, frame: at[crowdFrame] }));
    // every person box per frame (1 a second): linked into one track per person (tracks.js)
    const personFrames = whole.map((h) => h.filter((x) => x.label === "person").map((x) => x.box));
    // the largest car per frame (null: none) - did a car leave or arrive during the clip ("who drove the car")
    const carFrames = whole.map((h) => { const c = h.filter((x) => x.label === "car").sort((a, b) => b.area - a.area)[0]; return c ? c.box : null; });
    const labels = best(hits);
    for (const l of Object.values(labels)) l.frame = at[l.frame];  // (the second, for its picture)
    // each person followed through every frame read (4 a second at first): people coming out one after another each get a
    // track of their own, with the second and box where they are largest (tracks.js)
    // (each track marked ir when its largest box is in a night picture: its print is never held against a day one)
    const people = personTracks(hits.map((h) => h.filter((x) => x.label === "person").map((x) => x.box)), at, ir, offs);
    return { labels, frames: hits.length, ms, timeout, track, persons, crowdAnimals, ...(crowdFrames.length > 1 ? { crowdFrames } : {}), personFrames, carFrames, people, body: bodyCrop(hits, at),
             cars, views: views.some(Boolean) ? views : undefined, ...(lowAnimal ? { lowAnimal } : {}), ...(secondLook ? { secondLook } : {}),
             ...(ir.some(Boolean) ? { ir } : {}), ...(masked.n ? { masked: { n: masked.n, labels: [...masked.labels] } } : {}),
             ...(small.length ? { small } : {}) };
  }

  /** The house has taught at least one animal (animals.js known()). */
  _houseKnows() {
    const house = this.household;
    return !!(house && typeof house.match === "function" && (typeof house.known === "function" ? house.known() : 0));
  }

  /**
   * The clip's last frame (small, as frames()), when the frames read stopped before the clip's end: `n` frames read, the
   * clip `seconds` long (null: unknown). -> {rgb, at} | null (the frames reached the end already: fewer than the most read)
   */
  async _lastFrame(file, n, step, seconds) {
    if (this._last) return this._last(file, n, step, seconds);
    if (this._frames || n < this._max()) return null;  // (tests' own frames; or ffmpeg ran to the end of the clip)
    const readTo = n ? frameTime(n - 1, this.dense, step) : 0;
    if (seconds != null && seconds - readTo < step + 0.25) return null;  // (the end is read already)
    const rgb = await new Promise((ok) => {
      const p = execFile(this.ffmpeg, ["-v", "error", "-sseof", "-0.5", "-i", file, "-frames:v", "1", "-vf", `scale=${W}:${H}`,
        "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { encoding: "buffer", maxBuffer: W * H * 3 + 1024 }, (err, out) => ok(err || !out || out.length < W * H * 3 ? null : out.subarray(0, W * H * 3)));
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
    });
    if (!rgb) return null;
    const at = Math.round(Math.max(readTo + step, seconds != null ? seconds - 0.5 : 0) * 4) / 4;
    return { rgb, at };
  }

  /**
   * The second look for the household's own animal (a person in the clip, no animal counted): candidates are the weak
   * cat/dog boxes (`weak` per frame: 0.3-0.5, or found at the feet), the largest first, then regions that moved between
   * two frames where NanoDet gave no box (image.movingBoxes) beside a person - at most SECOND_LOOKS crops, each printed
   * (DINOv2) and held against the taught animals; the first match joins its frame as an animal. A person read as a dog
   * is never kept this way (0.26.3): only a match with a taught animal counts. -> {keep, looked, name?, score?}
   */
  async _ownSecondLook(file, frames, hits, weak, at, changes, t0 = Date.now()) {
    const house = this.household;
    const cands = [];
    (weak || []).forEach((list, i) => { for (const x of list || []) cands.push({ i, box: x.box, area: x.area, species: x.species, score: x.score, from: "weak" }); });
    cands.sort((a, b) => b.area - a.area);
    // what moved between frames i-1 and i (only beside a person, the light and view unchanged) - kept when something moved
    // on the same spot between i and i+1 too (a dog walking on; one frame's flicker or compression noise isn't)
    const regions = hits.map((_h, i) => {
      if (!i || (changes[i] || 0) >= 0.4) return [];  // (the light or the view changed: everything moved)
      const two = [...hits[i], ...hits[i - 1]];
      const persons = two.filter((x) => x.label === "person").map((x) => x.box);
      if (!persons.length) return [];
      return movingBoxes(frames[i - 1], frames[i], W, H).filter((m) => {
        const [y0, x0, y1, x1] = m.box;
        if (m.area < MOVE_MIN || m.area > MOVE_MAX || x1 - x0 < MOVE_CELLS / 32 || y1 - y0 < MOVE_CELLS / 18) return false;
        if ((x0 <= 0.01 || x1 >= 0.99) && x1 - x0 < 0.1) return false;  // (a strip at the side: the picture's edge flickering)
        if (two.some((x) => overlapArea(x.box, m.box) >= 0.5 * m.area)) return false;  // (a person or car that moved: its own box)
        return persons.some((p) => atFeet(m.box, p));  // (beside a person's legs, smaller than them - as a dog walks)
      });
    });
    const moving = [];
    regions.forEach((list, i) => {
      for (const m of list) {
        if (!(regions[i + 1] || []).some((o) => overlapArea(o.box, m.box) > 0)) continue;
        moving.push({ i, box: m.box, area: m.area, species: null, score: ANIMAL_WEAK, from: "moving" });
      }
    });
    moving.sort((a, b) => b.area - a.area);
    const picks = [];
    for (const c of [...cands, ...moving]) {
      if (picks.length >= SECOND_LOOKS) break;
      if (picks.some((p) => p.i === c.i && iouOf(p.box, c.box) > 0.5)) continue;
      picks.push(c);
    }
    let looked = 0;
    for (const c of picks) {
      if (Date.now() - t0 > this.limitMs * 1.5) break;
      const tmp = path.join(os.tmpdir(), `eufynest-second-${process.pid}-${++this.ids}.jpg`);
      const r = await Promise.resolve(this.animalPrint(file, c.box, tmp, { at: at[c.i], force: true })).catch(() => null);
      try { fs.unlinkSync(tmp); } catch (_e) { /* never made */ }
      if (!r || !r.print) continue;
      looked += 1;
      const m = house.match(r.print, c.species);
      if (!m) continue;
      const kind = c.species || ((house.bank || {})[m.name] || {}).kind;
      // (its score stays low: on a person's own spot the person stays - personOrAnimal keeps the surer one)
      hits[c.i].push({ label: "animal", score: c.score, area: c.area, box: c.box, species: ["cat", "dog"].includes(kind) ? kind : c.species || "dog", own: m.name });
      return { keep: true, looked, name: m.name, score: m.score, from: c.from };
    }
    return { keep: false, looked, why: picks.length ? (looked ? "not_own" : "no_print") : "nothing" };
  }

  /**
   * A low dog or cat beside a person, without Eufy's "pet": is it the household's own animal? Its largest boxes (up to
   * LOW_LOOKS) cut from the clip at full size and printed (DINOv2, as animals.js does), held against the animals the house
   * has taught (`household`: animals.js - match()). -> {keep, looked, name?, score?} - kept on a match (MAYBE or better); no
   * animal taught, no print (busy, no model, the time limit): not kept.
   */
  async _ownLowAnimal(file, hits, at, full, t0 = Date.now()) {
    const house = this.household;
    if (!house || typeof house.match !== "function" || !(typeof house.known === "function" ? house.known() : 0)) return { keep: false, looked: 0, why: "none_learnt" };
    const lows = [];
    hits.forEach((h, i) => { for (const x of h) if (x.label === "animal" && x.score < full) lows.push({ i, x }); });
    lows.sort((a, b) => b.x.area - a.x.area);
    let looked = 0;
    for (const { i, x } of lows.slice(0, LOW_LOOKS)) {
      if (Date.now() - t0 > this.limitMs * 1.5) break;
      const tmp = path.join(os.tmpdir(), `eufynest-low-${process.pid}-${++this.ids}.jpg`);
      const r = await Promise.resolve(this.animalPrint(file, x.box, tmp, { at: at[i], force: true })).catch(() => null);
      try { fs.unlinkSync(tmp); } catch (_e) { /* never made */ }
      if (!r || !r.print) continue;
      looked += 1;
      const m = house.match(r.print, x.species);
      if (m) return { keep: true, looked, name: m.name, score: m.score };
    }
    return { keep: false, looked, why: looked ? "not_own" : "no_print" };
  }

  /**
   * A pet Eufy saw at people's feet: the lower part of the largest persons (from 60 % down to a bit below the feet, a
   * person's width to each side) cut from the frame, fitted (upscaled) into the model's picture and read again - the
   * animals found join that frame's hits at the pet threshold (the same rules for low animals follow). -> {ms, timeout}
   */
  async _petsAtFeet(frames, hits, t0, sink = null, bands = null) {
    let ms = 0;
    const picks = [];
    hits.forEach((h, i) => { for (const x of h) if (x.label === "person") picks.push({ i, x }); });
    picks.sort((a, b) => b.x.area - a.x.area);
    for (const { i, x } of picks.slice(0, PET_LOOKS)) {
      if (Date.now() - t0 > this.limitMs) return { ms, timeout: true };
      const rgb = frames[i];
      if (!rgb || rgb.length !== W * H * 3) continue;
      const [y0, x0, y1, x1] = x.box, ph = y1 - y0, pw = x1 - x0;
      const feet = [y0 + ph * 0.6, Math.max(0, x0 - pw), Math.min(1, y1 + ph * 0.15), Math.min(1, x1 + pw)];
      const fit = cropFit(rgb, W, H, feet, W, H, 0);  // (black padding: left out when the crop's light is measured)
      if (fit.k <= 1.05) continue;  // (nothing to gain: the crop isn't any larger than in the frame)
      let r;
      try { r = await this._infer1(brighten(fit.rgb)); } catch (_e) { continue; }
      ms += r.ms || 0;
      const b = bands || this._bands(r.model);
      for (const a of frameHits(r.classes, r.scores, r.boxes, r.num, { ...b.thresholds, animal: b.animalPet })) {
        if (a.label !== "animal") continue;
        const box = unfit(a.box, fit, W, H, W, H);
        if (!box) continue;
        const area = Math.max(0, box[2] - box[0]) * Math.max(0, box[3] - box[1]);
        // (the same dog found again round a second person's feet: once)
        const into = sink ? sink[i] : hits[i];
        if (into.some((o) => o.label === "animal" && iouOf(o.box, box) > 0.3)) continue;
        // (without Eufy's "pet": only a candidate for the household's own animal - `sink`, the frame's weak boxes)
        if (sink && !["cat", "dog"].includes(a.species)) continue;
        into.push({ ...a, box, area });
      }
    }
    return { ms, timeout: false };
  }

  /**
   * Built-in faces: a person crop (a JPEG) -> {print (128 numbers), score, size, norm, box, ms} of its largest face, or null
   * when no face is found (box: in the 640x640 picture the crop was fitted into; norm: SFace's raw print length). Same low
   * priority, same skip-when-busy and time limit as the detection. learn: a face about to be learnt (its full-resolution
   * crop) - asked for on purpose, not skipped when busy, YuNet's 0.6 so a poor face comes back with its score (the gate).
   */
  async faceprint(cropFile, { strict = false, learn = false } = {}) {
    if (!strict && !learn && this.busy()) return null;
    const rgb = await new Promise((ok) => {
      const p = execFile(this.ffmpeg, ["-v", "error", "-i", cropFile, "-vf", "scale=640:640:force_original_aspect_ratio=decrease,pad=640:640",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { encoding: "buffer", maxBuffer: 640 * 640 * 3 + 1024 }, (err, out) => ok(err || out.length !== 640 * 640 * 3 ? null : out));
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
    });
    if (!rgb) return null;
    await this._start();
    // (a dark crop - night, IR - brightened first: YuNet misses a face in it; a bright one goes in untouched)
    const lit = brighten(rgb);
    // (strict: a learnt face's small picture - it was a clear face once: YuNet's 0.6 like the clip's frames)
    const r = await this._ask({ cmd: "faceprint", rgb: lit.toString("base64"), yunet: this.yunet, sface: this.sface, threads: this.threads,
                                ...(strict || learn ? { minScore: 0.6 } : {}) }, this.limitMs);
    // strict (prints made again): the engine failing is an error, not "no face" - so nothing learnt is let go by mistake
    if (strict && !r.ok) throw new Error(r.error || "face engine failed");
    if (!r.ok || !r.faces) return null;
    return { print: r.print, score: r.score, size: r.size, norm: r.norm, lm: r.lm, box: r.box, ms: r.ms };
  }

  /**
   * A face found in the 640x640 picture (`box`) cut out of its source at full resolution, with a margin: `src` a picture,
   * or a clip with the frame's index after the fps filter (`fps`, `index`) - the same frame the face was found in. The
   * print a face is learnt from is made from this crop, not from the small picture. -> whether `out` was written
   */
  cropFull(src, box, out, { margin = 0.4, fps = null, index = 0 } = {}) {
    const { fullCrop } = require("./faceprint");
    const pick = fps ? `fps=${fps},select='eq(n,${Math.max(0, Math.round(index))})',` : "";
    return new Promise((ok) => {
      const p = spawn(this.ffmpeg, ["-v", "error", "-y", "-i", src, "-vf", `${pick}${fullCrop(box, margin)}`, "-frames:v", "1", "-q:v", "2", out], { stdio: "ignore" });
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
      p.on("exit", (code) => ok(code === 0 && fs.existsSync(out) && fs.statSync(out).size > 0));
      p.on("error", () => ok(false));
    });
  }

  /**
   * A face straight from the clip's whole frames - when the person detection found no person (dark, at night) or no face in
   * its crop. The first seconds, 1 a second, each searched for faces; the largest one wins, and a crop of it is written to
   * `out` (for CompreFace and the page). Asked for on purpose (teaching) or once after a visit: not skipped when busy.
   * -> {print, size, score, sec} | null
   */
  async faceFromClip(clipFile, out, { frames = this.faceFrames.frames, fps = this.faceFrames.fps } = {}) {
    const S = 640, one = S * S * 3;
    const raw = await new Promise((ok) => {
      // (a still picture: its one frame - the fps filter gave none, so a face in the event picture was never searched)
      const still = isImage(clipFile);
      const p = execFile(this.ffmpeg, ["-v", "error", "-i", clipFile,
        "-vf", `${still ? "" : `fps=${fps},`}scale=${S}:${S}:force_original_aspect_ratio=decrease,pad=${S}:${S}`,
        "-frames:v", String(still ? 1 : frames), "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { encoding: "buffer", maxBuffer: one * frames + 1024 },
      (err, buf) => ok(err || !buf || buf.length < one ? null : buf));
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
    });
    if (!raw) return null;
    await this._start();
    let best = null;
    for (let i = 0; i + one <= raw.length; i += one) {
      const rgb = brighten(raw.subarray(i, i + one));  // (a dark frame brightened first; a bright one untouched)
      const r = await this._ask({ cmd: "faceprint", rgb: Buffer.from(rgb).toString("base64"), yunet: this.yunet, sface: this.sface, threads: this.threads,
                                  minScore: 0.6 }, this.limitMs);
      if (r.ok && r.faces && (!best || r.size > best.size)) best = { print: r.print, score: r.score, size: r.size, norm: r.norm, lm: r.lm, box: r.box, sec: i / one, rgb };
    }
    if (!best) return null;
    // the face and a margin round it, from that frame at the clip's full resolution (the print it is learnt from); the
    // small frame's crop only when that fails
    const full = out && best.box ? await this.cropFull(clipFile, best.box, out, { margin: 0.4, ...(isImage(clipFile) ? {} : { fps, index: best.sec }) }) : false;
    if (out && best.box && !full) {
      // the face and a margin round it, from that frame
      const [x, y, w, h] = best.box, m = 0.4;
      const cx = Math.max(0, Math.round(x - w * m)), cy = Math.max(0, Math.round(y - h * m));
      const cw = Math.min(S - cx, Math.round(w * (1 + 2 * m))), ch = Math.min(S - cy, Math.round(h * (1 + 2 * m)));
      await new Promise((ok) => {
        const p = spawn(this.ffmpeg, ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${S}x${S}`, "-i", "pipe:0",
          "-vf", `crop=${cw}:${ch}:${cx}:${cy}`, "-frames:v", "1", "-q:v", "3", out], { stdio: ["pipe", "ignore", "ignore"] });
        p.on("exit", () => ok());
        p.on("error", () => ok());
        p.stdin.on("error", () => {});
        p.stdin.end(Buffer.from(best.rgb));
      });
    }
    return { print: best.print, score: best.score, size: best.size, norm: best.norm, lm: best.lm, sec: best.sec, full };
  }

  /**
   * Number plates on a car: its best frame and the ones next to it, full size, cropped to the car's box. -> [{text, conf}]
   * (the texts in memory only). Same low priority, skip-when-busy and time limit. `from`/`to`: the seconds of the car's
   * own view (the camera switched from close to wide: the box means another spot in the other view - never mixed).
   */
  async readPlates(clipFile, frame, box, { from = 0, to = Infinity } = {}) {
    if (this.busy()) return [];
    const t0 = Date.now();
    const [y0, x0, y1, x1] = box;
    const pl = require("./plates");
    const reads = [];
    // (a still picture: its one frame - there is nothing half a second later)
    // (more frames than before: each read votes letter by letter - a still picture has only its one frame)
    const secs = isImage(clipFile) ? [0] : [frame, frame - 0.5, frame + 0.5, frame - 1, frame + 1, frame + 1.5, frame - 1.5]
      .filter((x) => x >= 0 && x >= from - 1e-6 && x <= to + 1e-6);
    for (const sec of secs) {
      if (Date.now() - t0 > this.limitMs) break;
      const pic = await this._plateCrop(clipFile, isImage(clipFile) ? null : sec, box);
      if (!pic) continue;
      // the car at its own shape at the top left, grey round it (it was stretched to 640x384 - a car seen from the front
      // came out twice as wide, its plate's letters too); a dark crop brightened first
      const rgb = padTo(brighten(pic.rgb), pic.w, pic.h, pl.DET_W, pl.DET_H);
      // a plate box (pixels of the DET_W x DET_H picture; the car fills pic.w x pic.h of it) -> 0..1 of the frame [x0, y0, x1, y1]
      const frameBox = (b) => [x0 + (b[0] / pic.w) * (x1 - x0), y0 + (b[1] / pic.h) * (y1 - y0),
                               x0 + ((b[0] + b[2]) / pic.w) * (x1 - x0), y0 + ((b[1] + b[3]) / pic.h) * (y1 - y0)];
      await this._start();
      const r = await this._ask({ cmd: "plates", rgb: rgb.toString("base64"), det: this.plateDet, ocr: this.plateOcr, threads: this.threads }, this.limitMs);
      // (Eufy's watermark and time stamp: a box in the frame's top corners, or a read like "SECURITY" - never a plate)
      if (r.ok) reads.push(...r.reads.filter((x) => !pl.watermark(x.text) && !(x.box && pl.inStampCorner(frameBox(x.box)))).map((x) => ({ text: x.text, conf: x.conf })));
    }
    return reads;
  }

  /** The models for "Stemme" are in the image (voice.js). */
  voiceReady() { return fs.existsSync(this.vadModel) && fs.existsSync(this.voiceModel); }

  /**
   * "Stemme" (voice.js): a clip's sound read by ffmpeg at the lowest priority as 16 kHz mono float - in memory only, never
   * written anywhere - and sent to the model process: its speech and voice prints. -> {speech_s, voices, vad_ms, spk_ms, ms} | null
   */
  async voicePrints(clipFile) {
    if (!this.voiceReady()) return null;
    const t0 = Date.now();
    const pcm = await new Promise((ok) => {
      const p = execFile(this.ffmpeg, ["-v", "error", "-i", clipFile, "-vn", "-ac", "1", "-ar", "16000", "-t", "90", "-f", "f32le", "pipe:1"],
                         { encoding: "buffer", maxBuffer: 90 * 16000 * 4 + 4096, timeout: 20e3 }, (err, out) => ok(err || !out || out.length < 16000 * 4 ? null : out));
      try { os.setPriority(p.pid, 19); } catch (_e) { /* still runs */ }
    });
    if (!pcm) return null;
    await this._start();
    const r = await this._ask({ cmd: "voice", pcm: pcm.toString("base64"), vad: this.vadModel, spk: this.voiceModel, threads: this.threads }, 60e3);
    if (!r.ok) return null;
    return { speech_s: r.speech_s, longest_s: r.longest_s, voices: (r.voices || []).map((v) => ({ ...v, e: Float32Array.from(v.e) })),
             vad_ms: r.vad_ms, spk_ms: r.spk_ms, ms: Date.now() - t0 };
  }

  /**
   * The car's box of one frame (second `sec`; null: a still picture) at full size, scaled to fit inside 640x384 at its own
   * shape. -> {rgb, w, h} | null (a PPM from ffmpeg: it tells the size the crop came out at)
   */
  _plateCrop(clipFile, sec, [y0, x0, y1, x1]) {
    const { parsePpm } = require("./siglip");
    const pl = require("./plates");
    const f = (n) => Math.max(0, Math.min(1, n)).toFixed(4);
    return new Promise((ok) => {
      const p = execFile(this.ffmpeg, ["-v", "error", ...(sec == null ? [] : ["-ss", String(sec)]), "-i", clipFile, "-frames:v", "1",
        "-vf", `crop=iw*${f(x1 - x0)}:ih*${f(y1 - y0)}:iw*${f(x0)}:ih*${f(y0)},scale=${pl.DET_W}:${pl.DET_H}:force_original_aspect_ratio=decrease`,
        "-f", "image2pipe", "-c:v", "ppm", "pipe:1"],
      { encoding: "buffer", maxBuffer: pl.DET_W * pl.DET_H * 3 + 1024 }, (err, out) => {
        const pic = err ? null : parsePpm(out);
        ok(pic && pic.w <= pl.DET_W && pic.h <= pl.DET_H ? pic : null);
      });
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
    });
  }

  /**
   * Every face in a still picture (an uploaded photo), largest first, at most 5: {print, size, crop} each - the crop is a
   * small square picture of that face (written to `cropPath(i)`). Asked for on purpose: not skipped when busy.
   */
  async facesInImage(file, cropPath) {
    const S = 640, one = S * S * 3;
    const rgb = await new Promise((ok) => {
      const p = execFile(this.ffmpeg, ["-v", "error", "-i", file, "-vf", `scale=${S}:${S}:force_original_aspect_ratio=decrease,pad=${S}:${S}`,
        "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { encoding: "buffer", maxBuffer: one + 1024 },
      (err, buf) => ok(err || !buf || buf.length < one ? null : buf.subarray(0, one)));
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
    });
    if (!rgb) return null;  // (not a picture ffmpeg can read)
    await this._start();
    const r = await this._ask({ cmd: "faces", rgb: Buffer.from(brighten(rgb)).toString("base64"), yunet: this.yunet, sface: this.sface, threads: this.threads, minScore: 0.6 }, this.limitMs);
    if (!r.ok) return null;
    const out = [];
    for (const [i, f] of (r.faces || []).entries()) {
      const [x, y, w, h] = f.box, m = 0.35;
      const cx = Math.max(0, Math.round(x - w * m)), cy = Math.max(0, Math.round(y - h * m));
      const cw = Math.min(S - cx, Math.round(w * (1 + 2 * m))), ch = Math.min(S - cy, Math.round(h * (1 + 2 * m)));
      const crop = cropPath(i);
      // (from the picture at its full resolution - the print a face is learnt from; the small picture's crop if that fails)
      if (await this.cropFull(file, f.box, crop, { margin: m })) { out.push({ print: f.print, size: f.size, score: f.score, norm: f.norm, lm: f.lm, crop, full: true }); continue; }
      await new Promise((ok) => {
        const p = spawn(this.ffmpeg, ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${S}x${S}`, "-i", "pipe:0",
          "-vf", `crop=${cw}:${ch}:${cx}:${cy}`, "-frames:v", "1", "-q:v", "3", crop], { stdio: ["pipe", "ignore", "ignore"] });
        p.on("exit", () => ok()); p.on("error", () => ok()); p.stdin.on("error", () => {});
        p.stdin.end(Buffer.from(rgb));
      });
      out.push({ print: f.print, size: f.size, score: f.score, norm: f.norm, lm: f.lm, crop });
    }
    return out;
  }

  /**
   * The household's animals: the animal's box in a saved frame -> its crop kept as `cropOut` (a JPEG, for teaching and the
   * page) and its picture print (DINOv2-small, 384 numbers). null when busy or it can't be read.
   */
  async animalPrint(frameFile, box, cropOut, { at = null, force = false } = {}) {
    if (!force && this.busy()) return null;
    const [y0, x0, y1, x1] = box;
    const m = 0.08, f = (n) => Math.max(0, Math.min(1, n)).toFixed(4);
    const cy0 = Math.max(0, y0 - m * (y1 - y0)), cx0 = Math.max(0, x0 - m * (x1 - x0));
    const ch = Math.min(1, y1 + m * (y1 - y0)) - cy0, cw = Math.min(1, x1 + m * (x1 - x0)) - cx0;
    const run = (args, opts) => new Promise((ok) => {
      const p = execFile(this.ffmpeg, args, opts || {}, (err, out) => ok(err ? null : out || true));
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
    });
    // (`at`: a second of a clip - the frame the box was found in; a saved frame or a picture has none)
    const made = await run(["-v", "error", "-y", ...(at != null && !isImage(frameFile) ? ["-ss", String(at)] : []), "-i", frameFile, "-frames:v", "1", "-vf",
      `crop=iw*${f(cw)}:ih*${f(ch)}:iw*${f(cx0)}:ih*${f(cy0)},scale=240:240:force_original_aspect_ratio=decrease`, "-q:v", "3", cropOut]);
    if (!made) return null;
    // 168 px (12 x 12 patches): half the time of 224 and as good on the household's dog; a print made at 224 before 0.24
    // still compares (the same crop at both sizes: 0.93 alike on average)
    const S = ANIMAL_SIZE;
    const rgb = await run(["-v", "error", "-i", cropOut, "-vf", `scale=${S}:${S}:force_original_aspect_ratio=decrease,pad=${S}:${S}:(ow-iw)/2:(oh-ih)/2`,
      "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { encoding: "buffer", maxBuffer: S * S * 3 + 64 });
    if (!rgb || rgb.length < S * S * 3) return null;
    // (a dark crop - the dog at night - brightened first; the padding stays black, a bright crop is untouched)
    const lit = brighten(rgb.subarray(0, S * S * 3));
    if (this._animalInfer) return this._animalInfer(lit);
    await this._start();
    const r = await this._ask({ cmd: "animalprint", rgb: lit.toString("base64"), size: S, model: this.animalModel, threads: this.threads }, 60e3);
    return r.ok ? { print: r.print, ms: r.ms } : null;
  }

  /** The person's body (shoulders to knees) as a small picture -> its colour histogram (for "the same clothes today"). */
  /**
   * Body and clothes: each person's whole box on a frame -> a 512-number print (OSNet-AIN re-ID), alike for the same person
   * in the same clothes, also from behind. -> [print|null] per box, or null (busy, no model). At most 8 at a time.
   */
  async reidPrints(frameFile, boxes) {
    if (this.busy() || !boxes || !boxes.length || !fs.existsSync(this.reidModel)) return null;
    const W = 128, H = 256, f = (n) => Math.max(0, Math.min(1, n)).toFixed(4);
    const crops = [];
    for (const [y0, x0, y1, x1] of boxes.slice(0, 8)) {
      const rgb = await new Promise((ok) => {
        const p = execFile(this.ffmpeg, ["-v", "error", "-i", frameFile, "-frames:v", "1", "-vf",
          `crop=iw*${f(x1 - x0)}:ih*${f(y1 - y0)}:iw*${f(x0)}:ih*${f(y0)},scale=${W}:${H}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
        { encoding: "buffer", maxBuffer: W * H * 3 + 64 }, (err, out) => ok(err || !out || out.length < W * H * 3 ? null : out));
        try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
      });
      if (!rgb) return null;
      crops.push(rgb);
    }
    if (this._reidInfer) return this._reidInfer(crops);
    await this._start();
    const r = await this._ask({ cmd: "reid", rgb: Buffer.concat(crops).toString("base64"), n: crops.length, model: this.reidModel, threads: this.threads }, 60e3);
    if (!r.ok) return null;
    this.reidMs = r.ms;
    return r.prints;
  }

  /**
   * Body and clothes of persons at different moments of one clip: [{at (second), box}] -> a print each (or null: busy, no
   * model, a crop failed). Up to 6, cut from the clip itself and read by the model at once.
   */
  async reidAt(clipFile, items) {
    if (this.busy() || !items || !items.length || !fs.existsSync(this.reidModel)) return null;
    const W = 128, H = 256, f = (n) => Math.max(0, Math.min(1, n)).toFixed(4);
    const crops = [];
    for (const { at, box: [y0, x0, y1, x1] } of items.slice(0, 6)) {
      const rgb = await new Promise((ok) => {
        const p = execFile(this.ffmpeg, ["-v", "error", ...(isImage(clipFile) ? [] : ["-ss", String(at || 0)]), "-i", clipFile, "-frames:v", "1", "-vf",
          `crop=iw*${f(x1 - x0)}:ih*${f(y1 - y0)}:iw*${f(x0)}:ih*${f(y0)},scale=${W}:${H}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
        { encoding: "buffer", maxBuffer: W * H * 3 + 64 }, (err, out) => ok(err || !out || out.length < W * H * 3 ? null : out));
        try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
      });
      if (!rgb) return null;
      crops.push(rgb);
    }
    if (this._reidInfer) return this._reidInfer(crops);
    await this._start();
    const r = await this._ask({ cmd: "reid", rgb: Buffer.concat(crops).toString("base64"), n: crops.length, model: this.reidModel, threads: this.threads }, 60e3);
    if (!r.ok) return null;
    this.reidMs = r.ms;
    return r.prints;
  }

  /**
   * The stronger body print (SigLIP2 person re-ID, int8): one person's crop {at (second), box} cut from the clip at full
   * size, at its own aspect ratio -> 512 numbers, or null (busy, no model, the crop failed). About 1 s on one thread, in a
   * process of its own at the lowest priority; never asked for on Let (pipeline).
   */
  async strongPrint(clipFile, { at = 0, box } = {}) {
    if (this.busy() || !box || !fs.existsSync(this.strongModel)) return null;
    const { parsePpm } = require("./siglip");
    const f = (n) => Math.max(0, Math.min(1, n)).toFixed(4);
    const [y0, x0, y1, x1] = box;
    const crop = await new Promise((ok) => {
      // (at most 768 high: the model reads 256 patches of 16 px - a bigger crop is only scaled down again)
      const p = execFile(this.ffmpeg, ["-v", "error", ...(isImage(clipFile) ? [] : ["-ss", String(at || 0)]), "-i", clipFile, "-frames:v", "1", "-vf",
        `crop=iw*${f(x1 - x0)}:ih*${f(y1 - y0)}:iw*${f(x0)}:ih*${f(y0)},scale=-2:'min(768,ih)'`, "-f", "image2pipe", "-c:v", "ppm", "pipe:1"],
      { encoding: "buffer", maxBuffer: 8 * 1024 * 1024 }, (err, out) => ok(err ? null : parsePpm(out)));
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
    });
    if (!crop) return null;
    if (this._strongInfer) return this._strongInfer(crop);
    const r = await this._strongAsk({ cmd: "siglip", crops: [{ rgb: Buffer.from(crop.rgb).toString("base64"), w: crop.w, h: crop.h }], model: this.strongModel, threads: this.threads }, 60e3);
    if (!r.ok) return null;
    this.strongMs = r.ms;
    return r.prints[0] || null;
  }

  /** SigLIP2's process: started when needed, let go after strongIdleMs without a question (so its memory goes too). */
  _strongAsk(msg, ms) {
    if (!this.strong) {
      const child = this._fork((m) => { const w = this.strongWait.get(m.id); if (w) { this.strongWait.delete(m.id); w(m); } }, () => {
        if (this.strong === child) this.strong = null;
        for (const w of this.strongWait.values()) w({ ok: false, error: "the model stopped" });
        this.strongWait.clear();
      });
      this.strong = child;
    }
    clearTimeout(this._strongIdle);
    return new Promise((ok) => {
      const id = ++this.ids;
      const t = setTimeout(() => { this.strongWait.delete(id); this._strongStop(); ok({ ok: false, error: "timeout" }); }, ms);  // (stuck: let go)
      this.strongWait.set(id, (m) => {
        clearTimeout(t);
        clearTimeout(this._strongIdle);
        this._strongIdle = setTimeout(() => this._strongStop(), this.strongIdleMs);
        if (this._strongIdle.unref) this._strongIdle.unref();
        ok(m);
      });
      this.strong.send({ ...msg, id });
    });
  }

  _strongStop() { clearTimeout(this._strongIdle); if (this.strong) { try { this.strong.kill(); } catch (_e) { /* gone */ } this.strong = null; } }

  /** A copy of a frame with a coloured frame round each person and animal (red, blue, yellow, green) - "Hvem er i den røde ramme?". */
  markFrame(file, boxes, out) {
    const f = (n) => Math.max(0, Math.min(1, n)).toFixed(4);
    const draw = boxes.slice(0, COLOURS.length).map(airy).map(([y0, x0, y1, x1], i) =>
      `drawbox=x=iw*${f(x0)}:y=ih*${f(y0)}:w=iw*${f(x1 - x0)}:h=ih*${f(y1 - y0)}:color=${COLOURS[i]}@1:t=8`).join(",");
    return new Promise((ok) => {
      const p = spawn(this.ffmpeg, ["-v", "error", "-y", "-i", file, "-vf", draw || "null", "-frames:v", "1", "-q:v", "3", out], { stdio: "ignore" });
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
      p.on("exit", (code) => ok(code === 0));
      p.on("error", () => ok(false));
    });
  }

  personHist(file, box) {
    const { histogram } = require("./hints");
    const [y0, x0, y1, x1] = box;
    const f = (n) => Math.max(0, Math.min(1, n)).toFixed(4);
    const by0 = y0 + (y1 - y0) * 0.2, bh = (y1 - y0) * 0.5, bx0 = x0 + (x1 - x0) * 0.15, bw = (x1 - x0) * 0.7;
    return new Promise((ok) => {
      const p = execFile(this.ffmpeg, ["-v", "error", "-i", file, "-frames:v", "1", "-vf", `crop=iw*${f(bw)}:ih*${f(bh)}:iw*${f(bx0)}:ih*${f(by0)},scale=8:16`,
        "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { encoding: "buffer", maxBuffer: 8 * 16 * 3 + 64 }, (err, out) => ok(err || !out || out.length < 384 ? null : histogram(out)));
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
    });
  }

  /** The car's colour, from the middle of its box (white, black, grey, red, blue, green, yellow, brown) - for "a car, plate unknown". */
  colourOf(file, sec, box) {
    const [y0, x0, y1, x1] = box;
    const f = (n) => Math.max(0, Math.min(1, n)).toFixed(4);
    // the body: the middle of the box, away from windows, wheels and the road
    const cx0 = x0 + (x1 - x0) * 0.2, cw = (x1 - x0) * 0.6, cy0 = y0 + (y1 - y0) * 0.45, ch = (y1 - y0) * 0.3;
    return new Promise((ok) => {
      const args = ["-v", "error", ...(isImage(file) ? [] : ["-ss", String(Math.max(0, sec))]), "-i", file, "-frames:v", "1",
        "-vf", `crop=iw*${f(cw)}:ih*${f(ch)}:iw*${f(cx0)}:ih*${f(cy0)},scale=8:4`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"];
      const p = execFile(this.ffmpeg, args, { encoding: "buffer", maxBuffer: 8 * 4 * 3 + 64 }, (err, out) => ok(err || !out || out.length < 96 ? null : colourName(out)));
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
    });
  }

  stop() { if (this.child) { try { this.child.kill(); } catch (_e) { /* gone */ } this.child = null; } this._strongStop(); }
}

module.exports = { Detector, cpuBusy, W, H, frameTime, scanStep, isImage, colourName, COLOURS, bodyCrop };
