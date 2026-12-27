"use strict";
const { debug } = require("./log");
/**
 * From events to visits and clips: each camera's event starts or extends a visit; once the event has ended its clip is
 * queued (only with clips turned on); the visit keeps a copy of its best picture, so a notification shows the picture of
 * the visit, not whatever the camera saw later.
 */
const fs = require("node:fs");
const { aggregate } = require("./plates");

const MAX_EVENT_MS = 60e3;
const FRESH_SLACK_MS = 2e3;  // a snapshot this much before the visit's start still counts as its own (clocks, Eufy's timing)  // an event whose end Eufy never tells is taken as ended after this

class Pipeline {
  constructor({ bridge, visits, queue = null, store = null, detector = null, faces = null, setTimer = setTimeout, clearTimer = clearTimeout,
                now = Date.now }) {
    this.bridge = bridge;
    this.visits = visits;
    this.queue = queue;  // null: clips off (basic mode)
    this.store = store;
    this.detector = detector;  // null: no detection (off by default)
    this.faces = faces;        // null or off: no faces (off by default)
    this.plates = false;       // number plates: on only from Home Assistant (set_plates)
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.now = now;
    this.active = new Map();  // sn -> {start, visit, timer}
    bridge.on("event", (e) => this._event(e));
    bridge.on("person_name", (e) => this._personName(e));
    this._picFace = new Set();  // visits whose own picture was searched for a face
    this._picDetect = new Set();  // visits whose own picture went through the detection (cars, plates)
    this.detectOn = () => !!this.detector;  // (the runtime says when detection is on)
    bridge.on("snapshot", (sn) => { this.visits.picture(sn); this._keepPicture(); });
    visits.on("visit", (v) => { if (v.open) this._keepPicture(v); });
    if (queue) queue.on("clip", (c) => { if (c.visit) visits.clip(c.visit, { id: c.id, sn: c.sn, seconds: c.seconds, bytes: c.bytes }); });
    if (queue && detector) queue.afterSave = (clip, file) => this._detect(clip, file);
  }

  /**
   * Eufy's name came after the person event (HomeBase 3 often sends it a moment later): the camera's latest visit (if it
   * is recent) learns it too - the faces combine it with the built-in engine's answer.
   */
  _personName(e) {
    if (!e || !e.sn || !this.faces || !this.visits.recent) return;
    const v = this.visits.recent.find((x) => (x.cameras || []).includes(e.sn) && (e.at || this.now()) - (x.end || x.start || 0) < 180e3);
    if (!v) return;
    const people = this.faces.eufy(v.id, e.sn, e.person);
    if (people) this.visits.people(v.id, people);
  }

  _event(e) {
    if (!e || !e.sn) return;
    if (e.state) {
      const v = this.visits.event(e);
      // Eufy's own face recognition: a name on the person event (only with faces on for this camera)
      if (v && this.faces && e.kind === "person" && e.person !== undefined) this.visits.people(v.id, this.faces.eufy(v.id, e.sn, e.person));
      const was = this.active.get(e.sn);
      if (was) { this.clearTimer(was.timer); }
      const run = { start: was ? was.start : (e.at || this.now()), visit: v ? v.id : (was && was.visit), timer: null };
      run.timer = this.setTimer(() => this._ended(e.sn), MAX_EVENT_MS);
      this.active.set(e.sn, run);
    } else if (this.active.has(e.sn)) {
      this._ended(e.sn);
    }
  }

  _ended(sn) {
    const run = this.active.get(sn);
    if (!run) return;
    this.clearTimer(run.timer);
    this.active.delete(sn);
    if (this.queue) this.queue.add({ sn, start: run.start, end: this.now(), visit: run.visit });
  }

  /** After a clip is kept: what is on it. The best frame per label is kept as a picture (and goes with the clips). */
  async _detect(clip, file) {
    const res = await this.detector.detect(file);
    for (const [label, hit] of Object.entries(res.labels || {})) {
      const out = this.store && this.store.file(`${clip.id}-${label}`, "jpg");
      if (out && await this.detector.saveFrame(file, hit.frame, out)) hit.file = `${clip.id}-${label}`;
    }
    const v = clip.visit ? this.visits.detected(clip.visit, clip.sn, res) : null;
    if (v && this.plates && res.labels && res.labels.car) {
      // a car on the clip: its plate, read on its best frame and the ones next to it (memory only)
      const read = aggregate(await this.detector.readPlates(file, res.labels.car.frame, res.labels.car.box));
      if (read) this.visits.plate(v.id, clip.sn, read);
    }
    if (v && this.faces && res.labels && res.labels.person && res.labels.person.file) {
      const people = await this.faces.clip(v.id, clip.sn, [res.labels.person]);
      if (people) this.visits.people(v.id, people);
    }
    // no usable face yet, but someone was there (our detection or Eufy's own flag - at night ours often sees nobody):
    // the clip's whole frames searched for a face. Teach buttons only once there is one.
    const someone = v && ((res.labels && res.labels.person) || (v.kinds || []).includes("person") || v.rang);
    if (v && this.faces && someone && this.faces.fromClip) {
      if (!this.faces.teachable(v.id)) {
        await this.faces.fromClip(v.id, clip.sn, file, clip.id);
        const people = this.faces.people(v.id);
        if (people && people.length) this.visits.people(v.id, people);
      }
      this.visits.teachable(v.id, this.faces.teachable(v.id));
    }
    if (v && v.picture_frame) this._copy(this.store.file(v.picture_frame, "jpg"), this.store.file(v.id, "jpg"));
    this.bridge.emit("detected", { sn: clip.sn, visit: clip.visit, labels: Object.keys(res.labels || {}), ms: res.ms, skipped: res.skipped || null,
                                   at: this.now() });
    return res;
  }

  _copy(src, dst) {
    if (!src || !dst) return;
    try { fs.copyFileSync(src, `${dst}.tmp`); fs.renameSync(`${dst}.tmp`, dst); } catch (_e) { /* the next one */ }
  }

  /** The visit's best picture, copied next to its clips (and gone with them). */
  _keepPicture(view) {
    const v = view || (this.visits.open ? this.visits.view(this.visits.open) : null);
    if (!v || !v.picture || !this.store) return;
    const raw = this.visits.recent.find((x) => x.id === v.id);
    if (raw && raw.picture_frame) { v.picture_ready = true; return; }  // a detected frame is the visit's picture
    // Only this visit's own picture: the camera's snapshot is the PREVIOUS event's until Eufy fetches the new one (a
    // son's visit showed his father's picture from four minutes before). Older than the visit's start: not used.
    const d = this.bridge.device ? this.bridge.device(v.picture) : null;
    const at = (d && d.snapshot_at) || 0;
    if (at < (v.start || 0) - FRESH_SLACK_MS) return;
    const src = this.bridge.snapshotFile(v.picture);
    const dst = this.store.file(v.id, "jpg");
    if (!src || !dst) return;
    try {
      fs.copyFileSync(src, `${dst}.tmp`);
      fs.renameSync(`${dst}.tmp`, dst);
      if (raw) raw.picture_ready = true;
      v.picture_ready = true;  // (the same view the API sends on)
    } catch (_e) { return; /* the next picture */ }
    this._faceFromPicture(raw || v, v.picture, dst);
    this._detectPicture(raw || v, v.picture, dst);
  }

  /**
   * The detection on the visit's own picture too - a car and its plate in Eufy's event picture are found when the HomeBase
   * has no clip. Once per visit; nothing found changes nothing (it never makes a visit a false alarm).
   */
  async _detectPicture(v, sn, file) {
    if (!v || !this.detector || !this.detectOn() || this._picDetect.has(v.id)) return;
    this._picDetect.add(v.id);
    if (this._picDetect.size > 100) this._picDetect.delete(this._picDetect.values().next().value);
    let res;
    try { res = await this.detector.detect(file); } catch (_e) { return; }
    const labels = Object.keys((res && res.labels) || {});
    debug(`picture of visit ${v.id}: ${labels.length ? labels.join(", ") : "nothing found"}${res && res.skipped ? ` (skipped: ${res.skipped})` : ""}`);
    if (!labels.length) return;
    this.visits.detected(v.id, sn, { ...res, track: null });
    if (this.plates && res.labels.car) {
      const read = aggregate(await this.detector.readPlates(file, 0, res.labels.car.box));
      debug(`picture of visit ${v.id}: plate ${read ? "read" : "not readable"}`);
      if (read) this.visits.plate(v.id, sn, read);
    }
  }

  /**
   * A face from the visit's own picture: Eufy's event picture is sharp, the clip often isn't there at all ("no clip on
   * the HomeBase") - a visit with a clear face had no "Who is it?". Only for someone unknown, and only once per visit.
   */
  async _faceFromPicture(v, sn, file) {
    if (!v || !this.faces || !this.faces.fromClip || this._picFace.has(v.id)) return;
    const someone = (v.kinds || []).includes("person") || v.rang || (v.labels || []).includes("person");
    if (!someone) return;
    if (this.faces.teachable(v.id)) { debug(`face from picture of visit ${v.id}: skipped - it already has one`); return; }
    this._picFace.add(v.id);
    if (this._picFace.size > 100) this._picFace.delete(this._picFace.values().next().value);
    try {
      await this.faces.fromClip(v.id, sn, file, `${v.id}-pic`);
      const why = this.faces.lastFrom || {};
      debug(`face from picture of visit ${v.id}: ${why.result || "none"}${why.size ? ` (size ${why.size} px)` : ""}`);
      const people = this.faces.people(v.id);
      if (people && people.length) this.visits.people(v.id, people);
      this.visits.teachable(v.id, this.faces.teachable(v.id));
    } catch (e) { debug(`face from picture of visit ${v.id}: failed (${(e && e.message) || e})`); }
  }

  stop() { for (const r of this.active.values()) this.clearTimer(r.timer); }
}

module.exports = { Pipeline, MAX_EVENT_MS };
