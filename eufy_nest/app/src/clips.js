"use strict";
/**
 * Clips after an event - fetched from the HomeBase, where the camera already recorded it. No camera is woken and no live
 * stream is started for it: the HomeBase sends what it has.
 *
 *  - ClipQueue: one download at a time, low priority. A clip is asked for once its event has ended (the HomeBase writes it
 *    then), and asked again a few times with a short wait when it isn't there yet.
 *  - ClipStore: the clips on disk (mp4, the camera's own video and sound copied, never re-encoded) - and their end: gone
 *    after `hours` (0: right after it was fetched once, and within an hour anyway) and never more than `maxMb` (the oldest
 *    go first).
 */
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { toMs } = require("./fetch");

const RETRY_MS = [15e3, 30e3, 60e3, 120e3, 300e3, 600e3, 900e3];  // not found yet: asked again after these (over ~34 min - a HomeBase busy or dropping out answers later)
const SETTLE_MS = 10e3;  // after the event ended, before the first ask
const MAX_QUEUE = 20;    // a storm of events never piles up downloads: the oldest are dropped
const ID = /^[A-Za-z0-9-]{4,64}$/;

class ClipStore {
  constructor(dir, { hours = 24, maxMb = 500, now = Date.now } = {}) {
    this.dir = dir;
    this.hours = hours;
    this.maxBytes = maxMb * 1024 * 1024;
    this.now = now;
    fs.mkdirSync(dir, { recursive: true });
  }

  file(id, ext = "mp4") { return ID.test(String(id)) ? path.join(this.dir, `${id}.${ext}`) : null; }

  /** All files kept (clips and visit pictures), oldest first. */
  files() {
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch (_e) { return []; }
    return names.filter((n) => !n.endsWith(".tmp")).map((n) => {
      const p = path.join(this.dir, n);
      try { const s = fs.statSync(p); return { name: n, path: p, size: s.size, at: s.mtimeMs }; } catch (_e) { return null; }
    }).filter(Boolean).sort((a, b) => a.at - b.at);
  }

  bytes() { return this.files().reduce((s, f) => s + f.size, 0); }

  /** A clip and everything made from it (its best frames, the face crops) - they go together. */
  removeClip(id) {
    const f = this.file(id);
    if (f) this._rm(f);
    for (const x of this.files()) if (x.name.startsWith(`${id}-`) && x.name.endsWith(".jpg")) this._rm(x.path);
  }

  /** A visit's clips and its picture, with everything made from them. -> bytes freed. (Face prints live elsewhere: kept.) */
  removeVisit(visitId, clipIds = []) {
    const before = this.bytes();
    for (const id of clipIds) this.removeClip(id);
    const pic = this.file(visitId, "jpg");
    if (pic) this._rm(pic);
    // its pictures, and the whole visit's joined clip (<visit>-all.mp4)
    for (const x of this.files()) if (x.name.startsWith(`${visitId}-`) && (x.name.endsWith(".jpg") || x.name === `${visitId}-all.mp4`)) this._rm(x.path);
    return Math.max(0, before - this.bytes());
  }

  /** Every clip and picture kept. -> bytes freed. */
  removeAll() {
    const before = this.bytes();
    for (const f of this.files()) this._rm(f.path);
    return before;
  }

  /** Frames and face crops whose clip is gone. */
  _orphans() {
    const names = new Set(this.files().map((f) => f.name));
    const gone = [];
    for (const f of this.files()) {
      const m = /^(.+?)-(person|car|animal)(-face)?\.jpg$/.exec(f.name);
      if (m && !names.has(`${m[1]}.mp4`)) { this._rm(f.path); gone.push(f.name); }
    }
    return gone;
  }

  /** Too old, or over the size cap (oldest first). Run after every new clip and every hour. */
  prune() {
    const life = (this.hours > 0 ? this.hours : 1) * 3600e3;
    let files = this.files();
    const gone = [];
    for (const f of files) if (this.now() - f.at > life) { this._rm(f.path); gone.push(f.name); }
    files = files.filter((f) => !gone.includes(f.name));
    let total = files.reduce((s, f) => s + f.size, 0);
    for (const f of files) {
      if (total <= this.maxBytes) break;
      this._rm(f.path);
      gone.push(f.name);
      total -= f.size;
    }
    return gone.concat(this._orphans());  // a clip's frames and face crops go with it
  }

  /** hours = 0: a clip is deleted once it has been fetched. */
  used(id) {
    if (this.hours > 0) return;
    if (this.file(id)) setTimeout(() => this.removeClip(id), 60e3).unref?.();  // (a minute: a phone that asks for it in parts gets all of it)
  }

  _rm(p) { try { fs.unlinkSync(p); } catch (_e) { /* already gone */ } }
}

class ClipQueue extends EventEmitter {
  /**
   * @param {object} fetcher  find(sn, from, to) -> Promise<row|null>; save(sn, row, file) -> Promise<{bytes, seconds}>;
   *                          busy(sn) -> bool (a live stream on it: wait)
   */
  constructor(fetcher, store, { retryMs = RETRY_MS, settleMs = SETTLE_MS, maxQueue = MAX_QUEUE, setTimer = setTimeout, now = Date.now,
                                afterSave = null } = {}) {
    super();
    this.fetcher = fetcher;
    this.store = store;
    this.retryMs = retryMs;
    this.settleMs = settleMs;
    this.maxQueue = maxQueue;
    this.setTimer = setTimer;
    this.now = now;
    this.afterSave = afterSave;  // (clip, file) -> Promise: the detection, in the same queue - one clip at a time
    this.jobs = [];
    this.running = false;
    this.stopped = false;
  }

  /** An event that ended: {sn, start, end, visit}. Its clip is fetched after `settleMs`. */
  add(job) {
    if (this.stopped || this.enabled === false) return;  // (clips switched off in Home Assistant's settings)
    if (this.jobs.some((j) => j.sn === job.sn && Math.abs(j.start - job.start) < 5e3)) return;  // the same event twice
    this.jobs.push({ ...job, tries: 0, due: this.now() + this.settleMs });
    while (this.jobs.length > this.maxQueue) this.emit("dropped", this.jobs.shift());
    this._kick(this.settleMs);
  }

  _kick(wait) {
    if (this.running || this.stopped || this._timer) return;
    this._timer = this.setTimer(() => { this._timer = null; this._run(); }, Math.max(0, wait));
  }

  async _run() {
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      for (;;) {
        const ready = this.jobs.filter((j) => j.due <= this.now()).sort((a, b) => a.due - b.due);
        const job = ready.find((j) => !this.fetcher.busy(j.sn));
        if (!job) break;
        this.jobs.splice(this.jobs.indexOf(job), 1);
        this.current = job;  // (being fetched: its visit isn't complete yet - pipeline._split waits)
        try { await this._one(job); } finally { this.current = null; }
      }
    } finally {
      this.running = false;
    }
    if (this.jobs.length) {
      const next = Math.min(...this.jobs.map((j) => j.due)) - this.now();
      this._kick(Math.max(next, 2e3));
    }
  }

  async _one(job) {
    let row = null;
    try { row = await this.fetcher.find(job.sn, job.start - 30e3, job.end + 30e3); } catch (_e) { row = null; }
    if (!row) {
      if (job.tries < this.retryMs.length) {
        job.due = this.now() + this.retryMs[job.tries];
        job.tries += 1;
        this.jobs.push(job);
      } else {
        this.emit("missing", job);
      }
      return;
    }
    const id = `${job.visit || "clip"}-${job.sn.slice(-4)}-${Math.round(job.start / 1000) % 100000}`.replace(/[^A-Za-z0-9-]/g, "");
    const file = this.store.file(id);
    try {
      const got = await this.fetcher.save(job.sn, row, file);
      this.store.prune();
      // rec_start: when the HomeBase's recording began (the row's own time) - a battery camera's event comes seconds late,
      // so who was seen first on which camera is told by this (presence), not by the event's time
      const rs = toMs(row.start_time);
      const clip = { id, sn: job.sn, visit: job.visit, start: job.start, end: job.end, bytes: got.bytes, seconds: got.seconds,
                     rec_start: rs && Math.abs(rs - job.start) < 120e3 ? rs : job.start };
      this.emit("clip", clip);
      if (this.afterSave) {
        try { await this.afterSave(clip, file); } catch (e) { this.emit("after_failed", clip, e); }
      }
    } catch (e) {
      if (job.tries < this.retryMs.length) {
        job.due = this.now() + this.retryMs[job.tries];
        job.tries += 1;
        this.jobs.push(job);
      } else {
        this.emit("failed", job, e);
      }
    }
  }

  stop() { this.stopped = true; }
}

module.exports = { ClipQueue, ClipStore, RETRY_MS, SETTLE_MS };
