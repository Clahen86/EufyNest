"use strict";
const fs = require("node:fs");
const { debug } = require("./log");
/**
 * Everything after the login, built once - and changed at once when Home Assistant's EufyNest integration sends new
 * settings (apply), without a restart: clips and detection are switched on and off, limits changed, the RTSP server for
 * Frigate started or stopped.
 */
const path = require("node:path");
const { Watchdog } = require("./watchdog");
const { Live } = require("./live");
const { Visits } = require("./visits");
const { ClipQueue, ClipStore } = require("./clips");
const { ClipFetcher, ClipMethods } = require("./fetch");
const { Pipeline } = require("./pipeline");
const { Detector } = require("./detect");
const { Faces } = require("./faces");
const { FaceBank } = require("./facebank");
const { Rtsp } = require("./rtsp");

class Runtime {
  /**
   * @param {object} bridge  the Eufy bridge
   * @param {object} opts    dataDir, settings (Settings), makeDetector / makeRtsp (tests), log
   */
  constructor(bridge, { dataDir, settings, makeDetector = null, makeRtsp = null, log = console.log } = {}) {
    this.bridge = bridge;
    this.dataDir = dataDir;
    this.settings = settings;
    this.log = log;
    this.makeRtsp = makeRtsp || ((dir) => new Rtsp({ dir }));
    const s = settings.get();
    this.s = s;
    this.watchdog = new Watchdog(bridge, { probeMs: s.check_minutes * 60e3 }).attach(bridge);
    this.live = new Live(bridge, { maxSeconds: s.live_max_seconds, keepReady: s.keep_ready });
    bridge.on("device", () => this.live.keepUpdate());
    this.visits = new Visits({ gapMs: s.visit_gap_seconds * 1000, info: (sn) => bridge.device(sn),
                               file: dataDir ? require("node:path").join(dataDir, "visits.json") : null });
    this.store = new ClipStore(path.join(dataDir, "clips"), { hours: s.clip_hours, maxMb: s.clip_max_mb });
    this.methods = new ClipMethods(dataDir);
    // the queue and the detector always exist - switched on and off (no rewiring when a setting changes)
    this.queue = new ClipQueue(new ClipFetcher(bridge, this.live, { methods: this.methods }), this.store);
    this.queue.enabled = s.clips;
    this.queue.on("clip", (c) => log(`clip ${c.id}: ${Math.round(c.bytes / 1024)} kB, ${c.seconds} s`));
    this.queue.on("missing", (j) => log(`no clip on the HomeBase for a camera ending ${j.sn.slice(-4)}`));
    this.queue.on("failed", (j, e) => log(`clip ${j.sn.slice(-4)} failed: ${e && e.message}`));
    this.detector = makeDetector ? makeDetector() : new Detector({ model: process.env.MODEL || "/app/model/nanodet-plus-m_416.onnx", log });
    this.faces = new Faces({ dataDir, store: this.store, printer: (f) => (this.detectOn ? this.detector.faceprint(f) : null), bank: new FaceBank(dataDir),
      clipFace: (clip, out) => (this.detectOn && this.detector.faceFromClip ? this.detector.faceFromClip(clip, out) : null),
      allFaces: (pic, cropPath) => (this.detectOn && this.detector.facesInImage ? this.detector.facesInImage(pic, cropPath) : null),
      // a face about to be learnt, printed again from its full-resolution crop (not skipped when busy)
      learnPrinter: (f) => (this.detectOn ? this.detector.faceprint(f, { learn: true }) : null) });
    // (the visits' faces kept in /data since 0.31.1: those of visits no longer in the list let go)
    if (this.faces.prune) this.faces.prune((this.visits.recent || []).map((v) => v.id));
    this.faces.visitIds = () => (this.visits.recent || []).map((v) => v.id);
    const { Animals } = require("./animals");
    this.animals = new Animals({ dataDir, store: this.store,
      printer: (frame, box, out) => (this.detectOn && this.detector.animalPrint ? this.detector.animalPrint(frame, box, out) : null) });
    // (a low dog beside a person, without Eufy's "pet": kept only when it is one of these - detect.js _ownLowAnimal)
    this.detector.household = this.animals;
    this.pipeline = new Pipeline({ bridge, visits: this.visits, queue: this.queue, store: this.store, detector: this.detector, faces: this.faces });
    this.pipeline.animals = this.animals;
    // a face learnt from Eufy's name (safe cases only): the integration's teaching counts follow
    this.pipeline.onAutoTeach = (name) => { if (this.onAutoTeach) this.onAutoTeach(name); };
    // the recognition level (recognition.js): Let / Normal / Høj, or each part by hand - looked up each time (no restart)
    const recog = require("./recognition");
    this.recognition = () => recog.effective(this.s);
    this.pipeline.reidOn = () => !!(this.detectOn && this.recognition().parts.reid);
    this.pipeline.strongOn = () => !!(this.detectOn && this.recognition().parts.bodyplus);  // (SigLIP2: Normal/Høj)
    // (Høj: SigLIP2 also for one clip's people and the walk back - its parts bodyplus and allframes both on)
    this.pipeline.highOn = () => { const p = this.recognition().parts; return !!(this.detectOn && p.bodyplus && p.allframes); };
    Object.defineProperty(this.detector, "faceFrames", { configurable: true, get: () => recog.faceFrames(this.recognition().parts) });
    Object.defineProperty(this.detector, "faceTries", { configurable: true, get: () => recog.faceTries(this.recognition()), set: () => {} });
    Object.defineProperty(this.detector, "scan", { configurable: true, get: () => recog.clipScan(this.recognition()), set: () => {} });
    // the object detector and native onnxruntime's threads by the level too (detectors.js): YOLOX-tiny on 2 threads on
    // Normal/Høj (x64), NanoDet on 1 on Let - each worker asks with every frame, so a changed level needs no restart
    const dets = require("./detectors");
    Object.defineProperty(this.detector, "want", { configurable: true, get: () => dets.wanted(this.recognition()), set: () => {} });
    Object.defineProperty(this.detector, "threads", { configurable: true, get: () => dets.threadsFor(this.recognition()), set: () => {} });
    this.visits.animalsOf = (id) => this.animals.of(id);
    this.pipeline.detectOn = () => this.detectOn;
    // the cameras' roles as the page shows them (a doorbell watches the door unless picked otherwise): where a visit splits
    this.pipeline.roles = () => require("./guide").guessRoles([...(bridge.devices ? bridge.devices.keys() : [])].map((sn) => bridge.device(sn))
      .filter((d) => d && d.camera), this.s.camera_roles || {});
    this.visits.faceNames = (id) => (this.faces.facesOf ? this.faces.facesOf(id).map((f) => f.name || null) : []);
    this.visits.faceSpots = (id) => (this.faces.spotsOf ? this.faces.spotsOf(id) : []);  // (names on the visit's tracks)
    this.faces.tracksOf = (id) => ((this.visits.raw && this.visits.raw(id)) || {}).ptracks || [];  // (a person's frames voted per track)
    // the boundary lines (Grænse, optional per camera): kept in /data, used on each clip and told with each visit
    const { Boundaries } = require("./boundary");
    this.boundaries = new Boundaries({ dataDir, model: (sn) => (bridge.device(sn) || {}).model, zone: () => bridge.timeZone || null,
                                       // (Eufy's own "follows people" switch: the camera turns - the pan-tilt guess)
                                       tracking: (sn) => { const d = bridge.device(sn) || {}; return !!(d.props && d.props.motionTracking === true); },
                                       roles: () => (this.pipeline.roles ? this.pipeline.roles() : {}),
                                       cams: () => [...(bridge.devices ? bridge.devices.keys() : [])].filter((sn) => (bridge.device(sn) || {}).camera) });
    this.visits.boundaries = this.boundaries;
    this.pipeline.boundaries = this.boundaries;
    // "Ignorer områder" (masks, optional per camera): kept in /data; drawn on the same picture as the lines (a turning
    // camera's masks move with its view the same way) - its picture stays while a mask is there
    const { Masks } = require("./masks");
    this.masks = new Masks({ dataDir, ptz: (sn) => this.boundaries.ptzOf(sn),
                             day: (ms) => require("./lines").dayOf(ms, bridge.timeZone || null) });
    this.boundaries.alsoUses = (sn) => this.masks.has(sn);
    this.pipeline.masks = this.masks;
    this.visits.hasMask = (sn) => this.detectOn && this.masks.enabledOf(sn).length > 0;
    // "Stemme" (off by default): doorbells' voices as a weak extra clue - prints only, kept in /data (voice.js)
    const { Voices } = require("./voice");
    this.voices = new Voices({ dataDir, now: () => this.pipeline.now(), day: (ms) => require("./lines").dayOf(ms, bridge.timeZone || null) });
    this.pipeline.voices = this.voices;
    this.pipeline.isBell = (sn) => !!(bridge.device(sn) || {}).doorbell;
    // where cars stand parked (kept in /data: a restart no longer forgets the household's parking places)
    const { Spots } = require("./spots");
    const { dayOf } = require("./lines");
    this.pipeline.spots = new Spots({ file: dataDir ? path.join(dataDir, "car_spots.json") : null, now: () => this.pipeline.now(),
                                      day: (ms) => dayOf(ms, bridge.timeZone || null) });
    // "Natpatrulje" (off by default): a turning camera's night rounds - kept in /data (patrol.js)
    this._patrolMake(dataDir);
    const { Hints } = require("./hints");
    this.pipeline.hints = new Hints({ file: dataDir ? require("node:path").join(dataDir, "hints.json") : null });
    // Eufy's own recognised faces on an event (its event list): known people teach the built-in engine (best effort)
    this.queue.fetcher.onAiFaces = (sn, row) => { this.learnEufyFaces(sn, row).catch(() => {}); };
    this.queue.afterSave = (clip, file) => (this.detectOn ? this.pipeline._detect(clip, file) : null);
    this.rtsp = null;
    this.queue.on("clip", (c) => {
      // Frigate: a battery/solar camera's clip, played once into its path - never a live stream for those
      if (!this.rtsp) return;
      const d = bridge.device(c.sn);
      if (d && !(d.power === "mains" && this.live.shouldKeep(c.sn))) this.rtsp.replay(c.sn, this.store.file(c.id));
    });
    bridge.on("device", () => this._rtspRefresh());
    this.apply(s, true);
  }

  get detectOn() { return !!(this.s.clips && this.s.detect); }

  /** Natpatrulje (patrol.js): the bridge's turns, pictures from the stream, the normal detection on each look. */
  _patrolMake(dataDir) {
    const { Patrol, StreamEyes } = require("./patrol");
    const bridge = this.bridge;
    const dir = dataDir ? path.join(dataDir, "patrol") : null;
    if (dir) { try { fs.mkdirSync(dir, { recursive: true }); } catch (_e) { /* tried at the first round */ } }
    this.everyoneHome = () => null;  // (main.js: from the integration's trackers)
    this.patrol = new Patrol({
      file: dataDir ? path.join(dataDir, "patrol.json") : null, zone: () => bridge.timeZone || null, log: this.log,
      cams: () => [...(bridge.devices ? bridge.devices.keys() : [])].map((sn) => bridge.device(sn)).filter((d) => d && d.camera)
        .map((d) => ({ sn: d.sn, name: d.name, battery: Number.isFinite(d.battery) ? d.battery : null, power: d.power || null,
                       ptz: bridge.ptz ? bridge.ptz(d.sn) : { pan: false, presets: false } }))
        .filter((c) => c.ptz.pan || c.ptz.presets),
      // never while a visit is open, the camera streams or records (an event running, its clip being fetched), without detection
      busy: (sn, { patrol = false } = {}) => {
        if (this.visits.open) return "visit";
        if (patrol) return null;  // (during a round: the stream is the round's own)
        if (!this.detectOn) return "detect_off";
        if (this.live.runs && this.live.runs.has(sn)) return "live";
        if ((this.pipeline.active && this.pipeline.active.has(sn)) || (this.queue.current && this.queue.current.sn === sn)) return "recording";
        return null;
      },
      home: () => this.everyoneHome(),
      household: () => this.s.household || [],
      move: { preset: (sn, n) => bridge.preset(sn, n), pan: (sn, d) => bridge.pan(sn, d) },
      eyes: new StreamEyes({ live: this.live, dir: dir || require("node:os").tmpdir() }),
      look: (sn, file, info) => this._patrolLook(sn, file, info),
      spots: (sn) => (this.pipeline.spots ? this.pipeline.spots.list(sn) : []),
      keep: (file, id) => {
        const dst = this.store.file(id, "jpg");
        try { fs.copyFileSync(file, dst); return id; } catch (_e) { return null; }
      },
    });
  }

  /** One look of a round: the detection (masks, the camera's shift from home), and a face read where a person is. */
  async _patrolLook(sn, file, { id, i }) {
    if (!this.detectOn) return { ok: false };
    const align = this.boundaries ? this.boundaries.aligner(sn) : null;
    const mask = this.masks ? this.masks.tester(sn) : null;
    const res = await this.detector.detect(file, { ...(align ? { align } : {}), ...(mask ? { mask } : {}) });
    if (!res || res.skipped) return { ok: false };
    const labels = res.labels || {};
    const persons = (Array.isArray(res.persons) && res.persons.length ? res.persons : labels.person ? [labels.person] : []).map((p) => ({ box: p.box }));
    if (persons.length && this.faces && this.faces.fromClip) {
      // (the faces found under this look's own key - never a visit's; the names given to the largest persons first)
      const key = `${id}-${i}`;
      try {
        await this.faces.fromClip(key, sn, file, key);
        const named = (this.faces.people(key) || []).filter((p) => p && p.name);
        named.slice(0, persons.length).forEach((p, k) => { persons[k].name = p.name; persons[k].maybe = !!p.maybe; });
      } catch (_e) { /* no face: a stranger until known */ }
    }
    const cars = (res.cars || []).map((c) => ({ box: c.box, place: c.place || null, space: c.space || `raw${c.view || 0}`,
                                           cut: require("./tracks").cutSides(c.box).some(Boolean) }));
    return { ok: true, persons, cars };
  }

  /** What the add-on can do now - for the integration (it offers only what works). */
  /**
   * After a start (an update): today's visits without a clip are asked for again - through the normal queue (one at a
   * time, never while a camera is live, from the HomeBase only: no camera is woken). One log line per visit's result.
   */
  recheckAfterStart({ maxAgeMs = 24 * 3600e3, max = 20 } = {}) {
    if (!this.queue.enabled) return 0;
    const now = Date.now();
    const todo = this.visits.recent.filter((v) => !(v.clips || []).length && !v.deleted && now - (v.start || 0) < maxAgeMs).slice(0, max);
    const waiting = new Map();  // "visit|sn" -> visit id
    const done = (key, line) => { if (waiting.has(key)) { waiting.delete(key); this.log(line); } };
    const onClip = (c) => done(`${c.visit}|${c.sn}`, `re-check after start: clip found for visit ${c.visit}`);
    const onMissing = (j) => done(`${j.visit}|${j.sn}`, `re-check after start: still no clip for visit ${j.visit} (the HomeBase lists none)`);
    const onFailed = (j, e) => done(`${j.visit}|${j.sn}`, `re-check after start: still no clip for visit ${j.visit} (${(e && e.message) || "failed"})`);
    this.queue.on("clip", onClip);
    this.queue.on("missing", onMissing);
    this.queue.on("failed", onFailed);
    for (const v of todo) {
      for (const sn of v.cameras || []) {
        waiting.set(`${v.id}|${sn}`, v.id);
        this.queue.add({ sn, start: v.start, end: v.end || v.start + 30e3, visit: v.id, recheck: true });
      }
    }
    if (todo.length) this.log(`re-check after start: ${todo.length} visit(s) of the last day without a clip`);
    return todo.length;
  }

  /**
   * Learnt faces from before 0.24 made again (SFace was given another input scale): each from its small picture, after a
   * start and then every hour while any wait - only with the detection on. One log line with the result.
   */
  async remakeFaces() {
    const bank = this.faces && this.faces.bank;
    if (!bank || !bank.waiting || !bank.waiting() || !this.detectOn || !this.detector.faceprint) return null;
    const r = await bank.remake((f) => this.detector.faceprint(f, { strict: true }));
    if (r) this.log(`learnt faces made again for the new face engine: ${r.made} made again, ${r.kept} kept as they were (no usable picture - not compared, teach that person again)${r.stopped ? " (stopped: the face engine failed - the rest waits)" : ""}`);
    return r;
  }

  /**
   * The learnt pictures that aren't clear enough (facebank.poor): read-only - each can be deleted with delete_print.
   * Older prints without their own numbers are checked from their learnt picture (with the detection on).
   */
  async poorFaces() {
    const bank = this.faces && this.faces.bank;
    if (!bank || !bank.poor) return { poor: [], checked: 0, unchecked: 0 };
    const printer = this.detectOn && this.detector.faceprint ? (f) => this.detector.faceprint(f, { strict: true }) : null;
    return bank.poor(printer);
  }

  /** After a start: the last day's visits with several people at once but no coloured frames get them (one at a time). */
  async groupsAfterStart({ maxAgeMs = 24 * 3600e3 } = {}) {
    if (!this.detectOn) return 0;
    const now = Date.now();
    let n = 0;
    for (const v of this.visits.recent.filter((x) => !x.deleted && now - (x.start || 0) < maxAgeMs)) {
      if (await this.pipeline.groupLater(v)) { n += 1; this.visits.touch(v.id); }
    }
    if (n) this.log(`coloured frames added to ${n} earlier visit(s)`);
    return n;
  }

  /** A known face Eufy recognised on an event, taught under the name Eufy gave that visit - its picture isn't kept. */
  async learnEufyFaces(sn, row) {
    if (!this.detectOn || !this.faces.cfg.enabled) return 0;
    const at = Date.parse(row.start_time) || 0;
    const v = this.visits.recent.find((x) => (x.cameras || []).includes(sn) && Math.abs((x.start || 0) - at) < 120e3);
    if (!v) return 0;
    const names = (v.people || []).filter((p) => p.name && !p.maybe && /eufy/.test(p.source || "")).map((p) => p.name);
    if (names.length !== 1) return 0;  // (one known name, or it isn't clear whose face is whose)
    let n = 0;
    for (const [i, f] of (row.ai_faces || []).filter((x) => x.is_stranger === 0).slice(0, 3).entries()) {
      const buf = await this.bridge.cloudImage(sn, f.face_url);
      if (!buf) continue;
      const file = this.store.file(`${v.id}-eufyface${i}`, "jpg");
      try {
        fs.writeFileSync(file, buf);
        if (await this.faces.learnFromEufy(names[0], file)) n += 1;
      } finally {
        try { fs.unlinkSync(file); } catch (_e) { /* gone */ }
      }
    }
    debug(`Eufy's faces on visit ${v.id}: ${n} taught to ${names[0]}`);
    return n;
  }

  capabilities() {
    return { clips: !!this.s.clips, detect: this.detectOn, face_builtin: this.detectOn, face_crops: this.detectOn,
             plates: this.detectOn, rtsp: !!this.rtsp };
  }

  /** New settings, applied at once. */
  apply(s, first = false) {
    require("./log").setLevel(s.log_level);
    const was = this.s;
    this.s = { ...s };
    this.queue.enabled = !!s.clips;
    this.store.hours = s.clip_hours;
    this.store.maxBytes = s.clip_max_mb * 1024 * 1024;
    this.visits.gapMs = s.visit_gap_seconds * 1000;
    this.live.maxSeconds = s.live_max_seconds;
    if (this.bridge.client && this.bridge.client.setCameraMaxLivestreamDuration) this.bridge.client.setCameraMaxLivestreamDuration(s.live_max_seconds);
    this.live.keepReady = !!s.keep_ready;
    this.live.keepUpdate();
    if (!first && was.check_minutes !== s.check_minutes) {
      this.watchdog.probeMs = s.check_minutes * 60e3;
      this.watchdog.stop();
      this.watchdog.start();
    }
    // number plates from the add-on's own (kept) settings - a late or missing integration never switches them off
    this.pipeline.plates = !!(this.detectOn && s.plates);
    if (!this.detectOn) {
      this.pipeline.plates = false;
      if (!first) this.detector.stop();  // its worker goes; started again the next time it's needed
    }
    if (s.frigate && !this.rtsp) this._rtspStart();
    if (!s.frigate && this.rtsp) this._rtspStop();
    if (!first) this.store.prune();
    // one line when what the app does changed - not for every name or phone changed on the page
    const line = `settings: clips ${s.clips ? "on" : "off"}, detection ${this.detectOn ? "on" : "off"}, Frigate ${s.frigate ? "on" : "off"}`;
    if (!first && line !== this._lastLine) this.log(line);
    this._lastLine = line;
  }

  _rtspStart() {
    this.rtsp = this.makeRtsp(this.dataDir);
    this.live.keepSink = (sn) => { const d = this.bridge.device(sn); return d && !d.rtsp_url && this.rtsp ? this.rtsp.pushSink(sn) : null; };
    this._rtspKey = "";
    this._rtspRefresh();
    // the password only the first time it's made (a toggle or restart later: never again - it's in eufy_nest.frigate_config)
    if (this.rtsp.creds && this.rtsp.creds.fresh && !this.rtsp.creds.shown && !this._rtspShown) {
      this.log(`Frigate: RTSP on port 8554, user ${this.rtsp.creds.read.user}, password ${this.rtsp.creds.read.pass} (shown once - also in Home Assistant: eufy_nest.frigate_config)`);
      this._rtspShown = true;
      if (this.rtsp.markShown) this.rtsp.markShown();
    } else if (this.rtsp.creds) {
      this.log("Frigate: RTSP on port 8554 (its login: eufy_nest.frigate_config in Home Assistant)");
    }
  }

  _rtspStop() {
    this.rtsp.stop();
    this.rtsp = null;
    this.live.keepSink = null;
  }

  _rtspRefresh() {
    if (!this.rtsp) return;
    const cams = [...this.bridge.devices.keys()].map((sn) => this.bridge.device(sn)).filter((d) => d && d.camera).map((d) => ({
      sn: d.sn, name: d.name, pull: d.power === "mains" && this.live.shouldKeep(d.sn) && d.rtsp_url ? d.rtsp_url : null }));
    const key = JSON.stringify(cams);
    if (key === this._rtspKey) return;
    this._rtspKey = key;
    this.rtsp.setCameras(cams);
    this.rtsp.start();
  }

  stop() {
    this.live.stopAll(); this.watchdog.stop(); this.pipeline.stop(); if (this.rtsp) this.rtsp.stop(); this.detector.stop();
    this.visits.stop(); this.queue.stop(); if (this.faces && this.faces.stop) this.faces.stop(); if (this.boundaries) this.boundaries.stop(); if (this.masks) this.masks.stop(); if (this.voices) this.voices.stop(); if (this.patrol) this.patrol.stop();
  }
}

module.exports = { Runtime };
