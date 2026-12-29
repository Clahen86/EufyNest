"use strict";
/**
 * Live video only while someone watches. A battery camera streaming is a battery emptied in days, so:
 *  - it starts when Home Assistant (or the card) opens /live/<sn>.ts, never by itself
 *  - it stops when nobody has read from it for `idleMs`, and after `maxSeconds` whatever happens
 * Eufy's raw stream (H.264/H.265 + AAC) is wrapped as MPEG-TS by ffmpeg - copied, not re-encoded, so it costs little.
 *
 * "Always live" (a switch per camera in Home Assistant: on by itself for mains cameras): no time limit and no pause after a
 * stop - it still stops when nobody watches. Only with "keep the stream ready" (an add-on option, off by default) is a
 * mains camera's stream kept running for others (Frigate later), restarted by itself. Never a battery or solar camera's.
 */
const { spawn } = require("node:child_process");
const { debug } = require("./log");

// After a stop, Home Assistant's stream keeps trying the address for up to 5 minutes - it would wake the camera again.
// So a stopped camera stays paused this long, unless the card (or a person) asks for live again (allow()).
const PAUSE_MS = 360e3;
const KEEP_BACKOFF_MS = [10e3, 30e3, 60e3, 300e3];  // a kept-ready stream that stopped is started again after these

class Live {
  constructor(bridge, { maxSeconds = 60, idleMs = 10e3, startMs = 25e3, pauseMs = PAUSE_MS, ffmpeg = "ffmpeg", spawnFn = spawn,
                        now = Date.now, keepReady = false, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    this.bridge = bridge;
    this.maxSeconds = maxSeconds;
    this.idleMs = idleMs;
    this.startMs = startMs;
    this.ffmpeg = ffmpeg;
    this.spawn = spawnFn;
    this.pauseMs = pauseMs;
    this.now = now;
    this.paused = new Map();  // sn -> until (ms)
    this.always = new Set();  // cameras with "always live" on (from Home Assistant's switch)
    this.keepReady = keepReady;
    this.kept = new Map();    // sn -> {tries, timer} for kept-ready streams
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.runs = new Map();  // sn -> {readers:Set, proc, started, waiting:[], idle, max}
    bridge.on("live_start", (sn, meta, video, audio) => this._began(sn, meta, video, audio));
    bridge.on("live_stop", (sn) => this._ended(sn));
  }

  running() { return [...this.runs.keys()]; }

  power(sn) { const d = this.bridge.device ? this.bridge.device(sn) : null; return (d && d.power) || "battery"; }

  /** Home Assistant's "always live" switch for one camera. */
  setAlways(sn, on) {
    if (on) { this.always.add(sn); this.paused.delete(sn); } else this.always.delete(sn);
    if (on && this.runs.get(sn) && this.runs.get(sn).max) { clearTimeout(this.runs.get(sn).max); this.runs.get(sn).max = null; }
    this.keepUpdate();
  }

  /** Which streams are kept ready: mains + always live + the add-on's "keep ready" option. Nothing else, ever. */
  shouldKeep(sn) { return this.keepReady && this.always.has(sn) && this.power(sn) === "mains"; }

  keepUpdate() {
    for (const sn of [...this.kept.keys()]) if (!this.shouldKeep(sn)) this._unkeep(sn);
    for (const sn of this.always) if (this.shouldKeep(sn) && !this.kept.has(sn)) this._keep(sn);
  }

  _keep(sn) {
    const k = this.kept.get(sn) || { tries: 0, timer: null, sink: null };
    this.kept.set(sn, k);
    if (this.runs.has(sn)) return;
    // a reader that is always there - so "nobody watches" never stops it (with Frigate on: it pushes into the RTSP server)
    const sink = (this.keepSink && this.keepSink(sn)) || { write() {}, end() {}, on() {} };
    k.sink = sink;
    this.open(sn, sink).then(() => { k.tries = 0; }).catch(() => this._again(sn));
  }

  _again(sn) {
    const k = this.kept.get(sn);
    if (!k || !this.shouldKeep(sn) || k.timer) return;
    const wait = KEEP_BACKOFF_MS[Math.min(k.tries, KEEP_BACKOFF_MS.length - 1)];
    k.tries += 1;
    k.timer = this.setTimer(() => { k.timer = null; if (this.shouldKeep(sn)) this._keep(sn); }, wait);
  }

  _unkeep(sn) {
    const k = this.kept.get(sn);
    this.kept.delete(sn);
    if (k && k.timer) this.clearTimer(k.timer);
    const run = this.runs.get(sn);
    if (run && k && k.sink) { run.readers.delete(k.sink); if (!run.readers.size) this.stop(sn, "unkept"); }
  }

  /** A reader wants the stream: resolves with the run once video flows, rejects if the camera doesn't start. */
  async open(sn, res) {
    let run = this.runs.get(sn);
    if (!run && !this.always.has(sn) && (this.paused.get(sn) || 0) > this.now()) {
      debug(`live ${sn.slice(-4)}: refused - paused after the last stop (until "Live" is asked for again)`);
      throw new Error("paused");
    }
    if (!run) {
      run = { readers: new Set(), proc: null, started: null, waiting: [], idle: null, max: null };
      this.runs.set(sn, run);
      run.asked = this.now();
      debug(`live ${sn.slice(-4)}: P2P start asked`);
      try {
        await this.bridge.startLive(sn);
      } catch (e) {
        this.runs.delete(sn);
        debug(`live ${sn.slice(-4)}: P2P start failed: ${(e && e.message) || e}`);
        throw e;
      }
      // always live: no time limit (it still stops when nobody watches)
      run.max = this.always.has(sn) ? null : setTimeout(() => this.stop(sn, "max"), this.maxSeconds * 1000);
    }
    if (run.idle) { clearTimeout(run.idle); run.idle = null; }
    run.readers.add(res);
    debug(`live ${sn.slice(-4)}: ${run.readers.size} reader(s) on one camera stream`);
    if (!run.proc) {
      await new Promise((ok, fail) => {
        const t = setTimeout(() => fail(new Error("the camera didn't start")), this.startMs);
        run.waiting.push(() => { clearTimeout(t); ok(); });
      }).catch((e) => { this.stop(sn, "no_start"); throw e; });
    }
    if (res.on) res.on("close", () => this._left(sn, res));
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
    debug(`live ${sn.slice(-4)}: the camera's stream began after ${run.asked ? ((this.now() - run.asked) / 1000).toFixed(1) : "?"} s (${meta && meta.videoCodec === 1 ? "H.265" : "H.264"})`);
    const vfmt = meta && meta.videoCodec === 1 ? "hevc" : "h264";
    const withAudio = audio && meta && meta.audioCodec > 0;
    // a short look at each input (0.5 s, not ffmpeg's 5 s): its first bytes went out ~2.8 s after the camera's and
    // Home Assistant's player (go2rtc) gives up after ~5 s - with the camera's wake that was too late ("didn't answer")
    const quick = ["-probesize", "32768", "-analyzeduration", "500000"];
    const args = ["-hide_banner", "-loglevel", "error", "-fflags", "+genpts", ...quick, "-f", vfmt, "-r", String((meta && meta.videoFPS) || 15),
      "-i", "pipe:3"];
    if (withAudio) args.push(...quick, "-f", "aac", "-i", "pipe:4");
    args.push("-map", "0:v", ...(withAudio ? ["-map", "1:a"] : []), "-c", "copy", "-flush_packets", "1", "-muxdelay", "0", "-f", "mpegts", "pipe:1");
    const proc = this.spawn(this.ffmpeg, args, { stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"] });
    run.proc = proc;
    run.started = Date.now();
    video.pipe(proc.stdio[3]).on("error", () => {});
    if (withAudio) audio.pipe(proc.stdio[4]).on("error", () => {});
    proc.stdout.on("data", (chunk) => { for (const r of run.readers) r.write(chunk); });
    if (proc.stderr) proc.stderr.on("data", (d) => debug(`live ${sn.slice(-4)}: ffmpeg: ${String(d).trim().slice(0, 200)}`));
    proc.on("exit", (code) => { debug(`live ${sn.slice(-4)}: ffmpeg ended (${code})`); this.stop(sn, "ffmpeg"); });
    for (const w of run.waiting.splice(0)) w();
  }

  _ended(sn) { this.stop(sn, "camera"); }

  /** Live asked for on purpose (the card's Live button): a pause after the last stop doesn't hold it back. */
  allow(sn) { this.paused.delete(sn); }

  stop(sn, why) {
    const run = this.runs.get(sn);
    if (!run) return;
    debug(`live ${sn.slice(-4)}: P2P stop (${why}), ${run.readers.size} reader(s) let go`);
    this.runs.delete(sn);
    if (!this.always.has(sn)) this.paused.set(sn, this.now() + this.pauseMs);
    for (const t of [run.idle, run.max]) if (t) clearTimeout(t);
    try { run.proc && run.proc.kill("SIGTERM"); } catch (_e) { /* gone */ }
    for (const r of run.readers) { try { r.end(); } catch (_e) { /* gone */ } }
    this.bridge.stopLive(sn);
    // a kept-ready stream that stopped by itself (the camera, ffmpeg, the network) comes back - not when it was let go
    if (this.kept.has(sn) && !["unkept", "shutdown", "asked"].includes(why)) this._again(sn);
  }

  stopAll() {
    for (const sn of [...this.kept.keys()]) { const k = this.kept.get(sn); if (k.timer) this.clearTimer(k.timer); }
    this.kept.clear();
    for (const sn of this.running()) this.stop(sn, "shutdown");
  }
}

module.exports = { Live, PAUSE_MS, KEEP_BACKOFF_MS };
