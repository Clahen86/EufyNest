"use strict";
/**
 * The add-on's own use, measured for real: its CPU share (all its processes - the model's too, from /proc), memory,
 * the disk of its folder, the clips' share - and the last problems, kept in plain words for the page.
 */
const fs = require("node:fs");
const os = require("node:os");

function procTimes() {
  // all of this container's processes (the add-on, its model worker, ffmpeg, MediaMTX): /proc/<pid>/stat utime+stime
  let ticks = 0;
  try {
    for (const p of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(p)) continue;
      try {
        const f = fs.readFileSync(`/proc/${p}/stat`, "utf8");
        const parts = f.slice(f.lastIndexOf(")") + 2).split(" ");
        ticks += Number(parts[11]) + Number(parts[12]);
      } catch (_e) { /* gone */ }
    }
  } catch (_e) {
    const u = process.cpuUsage();
    return (u.user + u.system) / 1e4;  // (µs -> ticks of 10 ms)
  }
  return ticks;
}

function memory() {
  let rss = 0;
  try {
    for (const p of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(p)) continue;
      try {
        const m = /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${p}/status`, "utf8"));
        if (m) rss += Number(m[1]) * 1024;
      } catch (_e) { /* gone */ }
    }
  } catch (_e) { rss = process.memoryUsage().rss; }
  return rss || process.memoryUsage().rss;
}

class Status {
  constructor({ dir = "/data", store = null, now = Date.now } = {}) {
    this.dir = dir;
    this.store = store;
    this.now = now;
    this.problems = [];  // [{at, key, sn?}] - the page words them
    this._last = { t: now(), ticks: procTimes() };
    this.cpu = 0;
    setInterval(() => this.sample(), 15e3).unref?.();
  }

  sample() {
    const t = this.now(), ticks = procTimes();
    const dt = (t - this._last.t) / 1000;
    if (dt > 0) this.cpu = Math.max(0, Math.round(((ticks - this._last.ticks) / 100 / dt / os.cpus().length) * 1000) / 10);
    this._last = { t, ticks };
  }

  problem(key, extra = {}) {
    this.problems.unshift({ at: this.now(), key, ...extra });
    this.problems.length = Math.min(this.problems.length, 15);
  }

  get() {
    let disk = null;
    try {
      const s = fs.statfsSync(this.dir);
      disk = { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
    } catch (_e) { disk = null; }
    return { cpu: this.cpu, ram: memory(), ram_total: os.totalmem(), disk, clips: this.store ? this.store.bytes() : 0,
             clips_max: this.store ? this.store.maxBytes : 0, problems: this.problems.slice(0, 10) };
  }
}

module.exports = { Status, procTimes, memory };
