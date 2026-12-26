"use strict";
/**
 * For Frigate (off unless turned on): a small RTSP server in the add-on - MediaMTX (MIT) - on port 8554, never open: a
 * reader login (made once, kept in /data) for Frigate, and a publisher login that only the add-on itself (127.0.0.1) has.
 *
 *  - a mains camera with "Always live" and "Keep the stream ready": its path is its live stream, always - straight from
 *    the camera's own RTSP when it has one, else EufyNest's P2P stream pushed in
 *  - a battery or solar camera: never live for Frigate. After a visit's clip is fetched, that clip is played into its
 *    path once, in real time - Frigate sees the whole event from its start, a few seconds late. Between events the path
 *    is empty.
 */
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = 8554;

/** A camera's path: its name made safe ("Fordør" -> "fordor"), unique among the cameras. */
function slugs(cameras) {
  const out = {}, used = new Set();
  const fold = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/æ/gi, "ae").replace(/ø/gi, "o").replace(/å/gi, "aa")
    .toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "camera";
  for (const c of cameras) {
    let s = fold(c.name), n = 2;
    while (used.has(s)) s = `${fold(c.name)}_${n++}`;
    used.add(s);
    out[c.sn] = s;
  }
  return out;
}

/** The logins: made once, kept in /data (0600). */
function credentials(dir) {
  const file = path.join(dir, "rtsp_auth.json");
  try {
    const c = JSON.parse(fs.readFileSync(file, "utf8"));
    if (c.read && c.read.user && c.read.pass && c.publish && c.publish.pass) return { ...c, fresh: false };
  } catch (_e) { /* first time */ }
  const pw = () => crypto.randomBytes(18).toString("base64url");
  const c = { read: { user: "frigate", pass: pw() }, publish: { user: "eufynest", pass: pw() } };
  fs.writeFileSync(file, JSON.stringify(c), { mode: 0o600 });
  return { ...c, fresh: true };
}

/**
 * MediaMTX's configuration: RTSP only (no HLS, WebRTC, RTMP, SRT, API, metrics, playback), logins required.
 * pulls: {path: rtspUrl} for mains cameras with their own RTSP (pulled and kept ready).
 */
function config(creds, pulls = {}, port = PORT) {
  const q = (s) => JSON.stringify(String(s));  // YAML accepts JSON strings
  const lines = [
    "# Made by EufyNest - changed on every start. RTSP only, never without a login.",
    "logLevel: warn",
    `rtspAddress: :${port}`,
    "rtspTransports: [tcp]",
    "rtmp: no", "hls: no", "webrtc: no", "srt: no", "moq: no", "api: no", "metrics: no", "pprof: no", "playback: no",
    "authMethod: internal",
    "authInternalUsers:",
    `  - user: ${q(creds.read.user)}`,
    `    pass: ${q(creds.read.pass)}`,
    "    ips: []",
    "    permissions:",
    "      - action: read",
    `  - user: ${q(creds.publish.user)}`,
    `    pass: ${q(creds.publish.pass)}`,
    "    ips: ['127.0.0.1', '::1']",
    "    permissions:",
    "      - action: publish",
    "paths:",
  ];
  for (const [p, url] of Object.entries(pulls)) {
    lines.push(`  ${p}:`, `    source: ${q(url)}`, "    sourceOnDemand: no", "    rtspTransport: tcp");
  }
  lines.push("  all_others:");
  return `${lines.join("\n")}\n`;
}

class Rtsp {
  /**
   * @param {object} opts  dir (/data), binary, ffmpeg, spawnFn (tests), port, host (shown in URLs)
   */
  constructor({ dir, binary = "/app/bin/mediamtx", ffmpeg = "ffmpeg", spawnFn = spawn, port = PORT, host = "homeassistant.local" } = {}) {
    Object.assign(this, { dir, binary, ffmpeg, port, host });
    this.spawn = spawnFn;
    this.creds = credentials(dir);
    this.proc = null;
    this.paths = {};      // sn -> slug
    this.pulls = {};      // slug -> camera RTSP (mains with their own RTSP)
    this.replaying = new Map();  // sn -> ffmpeg (a clip being played in)
    this.pushes = new Map();     // sn -> ffmpeg (a mains camera's P2P stream pushed in)
  }

  /** The password was shown in the log: kept in the file, so it never is again (not after a restart or a toggle either). */
  markShown() {
    if (this.creds.shown) return;
    this.creds.shown = true;
    const { fresh, ...keep } = this.creds;
    try { fs.writeFileSync(path.join(this.dir, "rtsp_auth.json"), JSON.stringify(keep), { mode: 0o600 }); } catch (_e) { /* memory */ }
  }

  /** The cameras and which mains ones pull their own RTSP. -> the paths. */
  setCameras(cameras) {
    this.paths = slugs(cameras);
    this.pulls = {};
    for (const c of cameras) if (c.pull) this.pulls[this.paths[c.sn]] = c.pull;
    return this.paths;
  }

  url(sn, withLogin = true) {
    const p = this.paths[sn];
    if (!p) return null;
    const login = withLogin ? `${encodeURIComponent(this.creds.read.user)}:${encodeURIComponent(this.creds.read.pass)}@` : "";
    return `rtsp://${login}${this.host}:${this.port}/${p}`;
  }

  _publishUrl(sn) {
    return `rtsp://${this.creds.publish.user}:${encodeURIComponent(this.creds.publish.pass)}@127.0.0.1:${this.port}/${this.paths[sn]}`;
  }

  /** (Re)start MediaMTX with the current paths. */
  start() {
    const file = path.join(this.dir, "mediamtx.yml");
    fs.writeFileSync(file, config(this.creds, this.pulls, this.port), { mode: 0o600 });
    if (this.proc) { try { this.proc.kill("SIGTERM"); } catch (_e) { /* gone */ } }
    // (run in /data: anything MediaMTX writes stays in the add-on's own folder)
    this.proc = this.spawn(this.binary, [file], { stdio: ["ignore", "inherit", "inherit"], cwd: this.dir });
    this.proc.on("exit", () => { this.proc = null; });
    return file;
  }

  /**
   * A battery/solar camera's clip, played into its path once, in real time (-re): Frigate sees the event from its start.
   * One at a time per camera (a newer clip waits for the one playing).
   */
  replay(sn, clipFile) {
    if (!this.paths[sn] || !fs.existsSync(clipFile)) return null;
    const run = () => {
      const p = this.spawn(this.ffmpeg, ["-hide_banner", "-loglevel", "error", "-re", "-i", clipFile, "-c", "copy",
        "-f", "rtsp", "-rtsp_transport", "tcp", this._publishUrl(sn)], { stdio: "ignore" });
      try { os.setPriority(p.pid, 10); } catch (_e) { /* fine */ }
      this.replaying.set(sn, p);
      p.on("exit", () => {
        if (this.replaying.get(sn) === p) this.replaying.delete(sn);
        const next = (this._waiting || {})[sn];
        if (next) { delete this._waiting[sn]; next(); }
      });
      return p;
    };
    if (this.replaying.has(sn)) {
      this._waiting = this._waiting || {};
      this._waiting[sn] = run;  // (only the newest waits)
      return "queued";
    }
    return run();
  }

  /** A mains camera without its own RTSP: EufyNest's kept-ready P2P stream (MPEG-TS) pushed into its path. -> a writable sink. */
  pushSink(sn) {
    if (!this.paths[sn]) return null;
    const p = this.spawn(this.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "mpegts", "-i", "pipe:0", "-c", "copy",
      "-f", "rtsp", "-rtsp_transport", "tcp", this._publishUrl(sn)], { stdio: ["pipe", "ignore", "ignore"] });
    this.pushes.set(sn, p);
    p.on("exit", () => { if (this.pushes.get(sn) === p) this.pushes.delete(sn); });
    return { write: (b) => { try { p.stdin.write(b); } catch (_e) { /* gone */ } }, end: () => { try { p.stdin.end(); } catch (_e) { /* gone */ } }, on() {} };
  }

  stop() {
    for (const p of [...this.replaying.values(), ...this.pushes.values()]) { try { p.kill("SIGTERM"); } catch (_e) { /* gone */ } }
    if (this.proc) { try { this.proc.kill("SIGTERM"); } catch (_e) { /* gone */ } }
  }
}

module.exports = { Rtsp, slugs, credentials, config, PORT };
