"use strict";
/**
 * From events to visits and clips: each camera's event starts or extends a visit; once the event has ended its clip is
 * queued (only with clips turned on); the visit keeps a copy of its best picture, so a notification shows the picture of
 * the visit, not whatever the camera saw later.
 */
const fs = require("node:fs");

const MAX_EVENT_MS = 60e3;  // an event whose end Eufy never tells is taken as ended after this

class Pipeline {
  constructor({ bridge, visits, queue = null, store = null, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now }) {
    this.bridge = bridge;
    this.visits = visits;
    this.queue = queue;  // null: clips off (basic mode)
    this.store = store;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.now = now;
    this.active = new Map();  // sn -> {start, visit, timer}
    bridge.on("event", (e) => this._event(e));
    bridge.on("snapshot", (sn) => { this.visits.picture(sn); this._keepPicture(); });
    visits.on("visit", (v) => { if (v.open) this._keepPicture(v); });
    if (queue) queue.on("clip", (c) => { if (c.visit) visits.clip(c.visit, { id: c.id, sn: c.sn, seconds: c.seconds, bytes: c.bytes }); });
  }

  _event(e) {
    if (!e || !e.sn) return;
    if (e.state) {
      const v = this.visits.event(e);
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

  /** The visit's best picture, copied next to its clips (and gone with them). */
  _keepPicture(view) {
    const v = view || (this.visits.open ? this.visits.view(this.visits.open) : null);
    if (!v || !v.picture || !this.store) return;
    const src = this.bridge.snapshotFile(v.picture);
    const dst = this.store.file(v.id, "jpg");
    if (!src || !dst) return;
    try { fs.copyFileSync(src, `${dst}.tmp`); fs.renameSync(`${dst}.tmp`, dst); } catch (_e) { /* the next picture */ }
  }

  stop() { for (const r of this.active.values()) this.clearTimer(r.timer); }
}

module.exports = { Pipeline, MAX_EVENT_MS };
