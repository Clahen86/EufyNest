"use strict";
/**
 * Fetching one event's clip from the HomeBase and keeping it as an mp4: the camera's video and sound copied (no
 * re-encoding, so it costs next to nothing), written to a .tmp first so a half clip is never served.
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { debug } = require("./log");

function pick(rows, from, to) {
  const hits = (rows || []).filter((r) => (r.storage_path || r.cloud_path) && toMs(r.end_time) >= from && toMs(r.start_time) <= to);
  if (!hits.length) return null;
  const mid = (from + to) / 2;
  return hits.sort((a, b) => Math.abs(toMs(a.start_time) - mid) - Math.abs(toMs(b.start_time) - mid))[0];
}

/** Why nothing matched: how many rows, and the closest one's distance from the event (for the debug log). */
function nearest(rows, from, to) {
  const mid = (from + to) / 2;
  const withPath = (rows || []).filter((r) => r.storage_path || r.cloud_path);
  if (!withPath.length) return { rows: (rows || []).length, closest: null };
  const best = withPath.reduce((a, b) => (Math.abs(toMs(a.start_time) - mid) <= Math.abs(toMs(b.start_time) - mid) ? a : b));
  const s = toMs(best.start_time), e = toMs(best.end_time);
  const off = e < from ? e - from : s > to ? s - to : 0;  // (ms outside the window: minus = before it)
  return { rows: (rows || []).length, closest: { start: new Date(s).toISOString(), end: new Date(e).toISOString(), off_s: Math.round(off / 1000) } };
}

function toMs(v) {
  if (v instanceof Date) return v.getTime();
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : Number(v) || 0;
}

/**
 * Which way finds a station's clips, learnt per station and kept in /data: "database" (HomeBase 3 and other stations with
 * one) or "events" (Eufy's event list - HomeBase 1/2 and cameras that are their own station). The one that worked is tried
 * first; when it finds nothing, the other is tried too; "none" when neither ever did.
 */
const METHODS = ["database", "events"];

class ClipMethods {
  constructor(dir) {
    this.file = dir ? path.join(dir, "clipmethods.json") : null;
    this.by = {};
    try { this.by = this.file ? JSON.parse(fs.readFileSync(this.file, "utf8")) : {}; } catch (_e) { this.by = {}; }
  }

  order(station) {
    const known = this.by[station];
    return known && METHODS.includes(known) ? [known, ...METHODS.filter((m) => m !== known)] : [...METHODS];
  }

  worked(station, method) {
    if (!station || this.by[station] === method) return;
    this.by[station] = method;
    if (this.file) {
      try { fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.by)); fs.renameSync(`${this.file}.tmp`, this.file); } catch (_e) { /* memory */ }
    }
  }

  of(station) { return this.by[station] || "none"; }
}

class ClipFetcher {
  constructor(bridge, live, { ffmpeg = "ffmpeg", spawnFn = spawn, downloadMs = 120e3, methods = null } = {}) {
    this.bridge = bridge;
    this.live = live;
    this.ffmpeg = ffmpeg;
    this.spawn = spawnFn;
    this.downloadMs = downloadMs;
    this.methods = methods || new ClipMethods(null);
  }

  /** A live stream on the camera: the download waits (the HomeBase sends one stream per camera). */
  busy(sn) { return !!(this.live && this.live.running().includes(sn)); }

  /** The event's clip: the one overlapping [from, to], the closest start first - by the station's way, then the other. */
  async find(sn, from, to) {
    const station = (this.bridge.stationOf && this.bridge.stationOf(sn)) || sn;
    for (const method of this.methods.order(station)) {
      if (method === "database" && this.bridge.hasDatabase && !this.bridge.hasDatabase(sn)) continue;  // (a standalone camera)
      const rows = method === "database" ? await this.bridge.queryClips(sn, from, to)
        : (this.bridge.eventClips ? await this.bridge.eventClips(sn, from, to) : []);
      const hit = pick(rows, from, to);
      if (!hit) {
        const n = nearest(rows, from, to);
        debug(`no clip matched via ${method} for a camera ending ${String(sn).slice(-4)}: window ${new Date(from).toISOString()} - ${new Date(to).toISOString()}, `
          + `${n.rows} rows${n.closest ? `, closest ${n.closest.start} - ${n.closest.end} (${n.closest.off_s} s outside)` : ""}${rows && rows.why ? ` [${rows.why}]` : ""}`);
      }
      if (hit) {
        if (hit.ai_faces && hit.ai_faces.length && this.onAiFaces) { try { this.onAiFaces(sn, hit); } catch (_e) { /* best effort */ } }
        this.methods.worked(station, method);
        console.log(`clip found for a camera ending ${String(sn).slice(-4)} via ${method === "database" ? "the station's database" : "Eufy's event list"}`);
        return hit;
      }
    }
    return null;
  }

  /** A clip only in Eufy's cloud: downloaded over HTTPS, then copied into an mp4 like the HomeBase's (no re-encoding). */
  async _saveCloud(sn, row, file) {
    const buf = await this.bridge.cloudDownload(sn, row.cloud_path);
    debug(`clip for a camera ending ${String(sn).slice(-4)}: ${Math.round(buf.length / 1024)} kB from Eufy's cloud`);
    const raw = `${file}.cloud`, tmp = `${file}.tmp`;
    fs.writeFileSync(raw, buf);
    try {
      const code = await new Promise((ok) => {
        const p = this.spawn(this.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", raw, "-c", "copy", "-movflags", "+faststart", "-f", "mp4", tmp],
          { stdio: ["ignore", "ignore", "ignore"] });
        p.on("exit", (c) => ok(c));
        p.on("error", () => ok(-1));
      });
      if (code !== 0 || !fs.existsSync(tmp)) throw new Error("the cloud clip couldn't be read");
      fs.renameSync(tmp, file);
    } finally {
      try { fs.unlinkSync(raw); } catch (_e) { /* gone */ }
      try { fs.unlinkSync(tmp); } catch (_e) { /* gone */ }
    }
    return { bytes: fs.statSync(file).size, seconds: Math.round((toMs(row.end_time) - toMs(row.start_time)) / 1000), cloud: true };
  }

  async save(sn, row, file) {
    if (!row.storage_path && row.cloud_path) return this._saveCloud(sn, row, file);
    const dl = await this.bridge.download(sn, row.storage_path, row.cipher_id);
    const meta = dl.meta || {};
    const vfmt = meta.videoCodec === 1 ? "hevc" : "h264";
    const withAudio = !!dl.audio && meta.audioCodec > 0;
    const tmp = `${file}.tmp`;
    const args = ["-hide_banner", "-loglevel", "error", "-y", "-fflags", "+genpts", "-f", vfmt, "-r", String(meta.videoFPS || 15), "-i", "pipe:3"];
    if (withAudio) args.push("-f", "aac", "-i", "pipe:4");
    args.push("-map", "0:v", ...(withAudio ? ["-map", "1:a", "-bsf:a", "aac_adtstoasc"] : []), "-c", "copy",
      "-movflags", "+faststart", "-f", "mp4", tmp);
    const proc = this.spawn(this.ffmpeg, args, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
    dl.video.pipe(proc.stdio[3]).on("error", () => {});
    if (withAudio) dl.audio.pipe(proc.stdio[4]).on("error", () => {});
    else if (proc.stdio[4]) proc.stdio[4].end();
    let err = "";
    if (proc.stderr) proc.stderr.on("data", (d) => { err = (err + d).slice(-500); });
    const exited = new Promise((ok) => proc.on("exit", (code) => ok(code)));
    const timeout = new Promise((ok) => setTimeout(() => ok("timeout"), this.downloadMs).unref?.());
    const end = await Promise.race([dl.finished.then(() => "done"), timeout]);
    if (end === "timeout") {
      await this.bridge.cancelDownload(sn);
      try { proc.kill("SIGTERM"); } catch (_e) { /* gone */ }
      try { fs.unlinkSync(tmp); } catch (_e) { /* none */ }
      throw new Error("the clip didn't finish");
    }
    try { dl.video.unpipe(); proc.stdio[3].end(); } catch (_e) { /* closed */ }
    try { if (withAudio) { dl.audio.unpipe(); proc.stdio[4].end(); } } catch (_e) { /* closed */ }
    const code = await exited;
    if (code !== 0 || !fs.existsSync(tmp)) {
      try { fs.unlinkSync(tmp); } catch (_e) { /* none */ }
      throw new Error(`ffmpeg: ${err.trim() || code}`);
    }
    fs.renameSync(tmp, file);
    return { bytes: fs.statSync(file).size, seconds: Math.round((toMs(row.end_time) - toMs(row.start_time)) / 1000) };
  }
}

module.exports = { ClipFetcher, ClipMethods, toMs, nearest, pick, METHODS };
