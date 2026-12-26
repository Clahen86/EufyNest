"use strict";
/**
 * Live video only while someone watches. A battery camera streaming is a battery emptied in days, so:
 *  - it starts when Home Assistant (or the card) opens /live/<sn>.ts, never by itself
 *  - it stops when nobody has read from it for `idleMs`, and after `maxSeconds` whatever happens
 * Eufy's raw stream (H.264/H.265 + AAC) is wrapped as MPEG-TS by ffmpeg - copied, not re-encoded, so it costs little.
 */
const { spawn } = require("node:child_process");

// After a stop, Home Assistant's stream keeps trying the address for up to 5 minutes - it would wake the camera again.
// So a stopped camera stays paused this long, unless the card (or a person) asks for live again (allow()).
const PAUSE_MS = 360e3;

class Live {
  constructor(bridge, { maxSeconds = 60, idleMs = 10e3, startMs = 25e3, pauseMs = PAUSE_MS, ffmpeg = "ffmpeg", spawnFn = spawn,
                        now = Date.now } = {}) {
    this.bridge = bridge;
    this.maxSeconds = maxSeconds;
    this.idleMs = idleMs;
    this.startMs = startMs;
    this.ffmpeg = ffmpeg;
    this.spawn = spawnFn;
    this.pauseMs = pauseMs;
    this.now = now;
    this.paused = new Map();  // sn -> until (ms)
    this.runs = new Map();  // sn -> {readers:Set, proc, started, waiting:[], idle, max}
    bridge.on("live_start", (sn, meta, video, audio) => this._began(sn, meta, video, audio));
    bridge.on("live_stop", (sn) => this._ended(sn));
  }

  running() { return [...this.runs.keys()]; }

  /** A reader wants the stream: resolves with the run once video flows, rejects if the camera doesn't start. */
  async open(sn, res) {
    let run = this.runs.get(sn);
    if (!run && (this.paused.get(sn) || 0) > this.now()) throw new Error("paused");
    if (!run) {
      run = { readers: new Set(), proc: null, started: null, waiting: [], idle: null, max: null };
      this.runs.set(sn, run);
      try {
        await this.bridge.startLive(sn);
      } catch (e) {
        this.runs.delete(sn);
        throw e;
      }
      run.max = setTimeout(() => this.stop(sn, "max"), this.maxSeconds * 1000);
    }
    if (run.idle) { clearTimeout(run.idle); run.idle = null; }
    run.readers.add(res);
    if (!run.proc) {
      await new Promise((ok, fail) => {
        const t = setTimeout(() => fail(new Error("the camera didn't start")), this.startMs);
        run.waiting.push(() => { clearTimeout(t); ok(); });
      }).catch((e) => { this.stop(sn, "no_start"); throw e; });
    }
    res.on("close", () => this._left(sn, res));
    return run;
  }

  _left(sn, res) {
    const run = this.runs.get(sn);
    if (!run) return;
    run.readers.delete(res);
    if (!run.readers.size && !run.idle) run.idle = setTimeout(() => this.stop(sn, "idle"), this.idleMs);
  }

  _began(sn, meta, video, audio) {
    const run = this.runs.get(sn);
    if (!run) { this.bridge.stopLive(sn); return; }  // nobody asked (any more): straight off again
    const vfmt = meta && meta.videoCodec === 1 ? "hevc" : "h264";
    const withAudio = audio && meta && meta.audioCodec > 0;
    const args = ["-hide_banner", "-loglevel", "error", "-fflags", "+genpts", "-f", vfmt, "-r", String((meta && meta.videoFPS) || 15),
      "-i", "pipe:3"];
    if (withAudio) args.push("-f", "aac", "-i", "pipe:4");
    args.push("-map", "0:v", ...(withAudio ? ["-map", "1:a"] : []), "-c", "copy", "-f", "mpegts", "pipe:1");
    const proc = this.spawn(this.ffmpeg, args, { stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"] });
    run.proc = proc;
    run.started = Date.now();
    video.pipe(proc.stdio[3]).on("error", () => {});
    if (withAudio) audio.pipe(proc.stdio[4]).on("error", () => {});
    proc.stdout.on("data", (chunk) => { for (const r of run.readers) r.write(chunk); });
    proc.on("exit", () => this.stop(sn, "ffmpeg"));
    for (const w of run.waiting.splice(0)) w();
  }

  _ended(sn) { this.stop(sn, "camera"); }

  /** Live asked for on purpose (the card's Live button): a pause after the last stop doesn't hold it back. */
  allow(sn) { this.paused.delete(sn); }

  stop(sn, _why) {
    const run = this.runs.get(sn);
    if (!run) return;
    this.runs.delete(sn);
    this.paused.set(sn, this.now() + this.pauseMs);
    for (const t of [run.idle, run.max]) if (t) clearTimeout(t);
    try { run.proc && run.proc.kill("SIGTERM"); } catch (_e) { /* gone */ }
    for (const r of run.readers) { try { r.end(); } catch (_e) { /* gone */ } }
    this.bridge.stopLive(sn);
  }

  stopAll() { for (const sn of this.running()) this.stop(sn, "shutdown"); }
}

module.exports = { Live, PAUSE_MS };
