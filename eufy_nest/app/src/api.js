"use strict";
const { debug } = require("./log");
// an empty MPEG-TS packet (the null PID 0x1FFF): readers skip it - it only says "still here" while a camera wakes
const TS_NULL = (() => { const b = Buffer.alloc(188, 0xff); b[0] = 0x47; b[1] = 0x1f; b[2] = 0xff; b[3] = 0x10; return b; })();
/**
 * The add-on's own small API for the Home Assistant integration - every call needs the token.
 *   GET  /health                 {ok, version} (no token: only that it runs)
 *   GET  /snapshot/<sn>.jpg      the camera's last picture
 *   GET  /live/<sn>.ts           live video while it is read (MPEG-TS)
 *   GET  /clip/<id>.mp4          a fetched clip (Range supported, for phones)
 *   GET  /visit/<id>.jpg         a visit's best picture
 *   GET  /group/<id>.jpg         a visit's persons, a coloured frame round each
 *   GET  /settings               the feature settings (and whether the integration has sent any yet)
 *   PUT  /settings               new settings from the integration - kept in /data and applied at once
 *   WS   /ws                     {id, cmd, ...} -> {id, ok, result|error}; events pushed as {event, ...}
 * Commands: state, login {code|captcha}, set_guard_mode {sn, mode}, set_always_live {sn, on}, live_start {sn}, live_stop {sn},
 *           set_faces {enabled, url, key, threshold, cameras, engines, builtin_threshold}, teach_face {visit, name},
 *           name_person {visit, index, name},
 *           forget_face {name}, set_plates {enabled}, frigate, health
 */
const http = require("node:http");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { WebSocketServer } = require("ws");
const { noteFix, priorGuess, addedGuess } = require("./corrections");

function same(a, b) {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function tokenOf(req) {
  const h = req.headers.authorization || "";
  if (h.startsWith("Bearer ")) return h.slice(7);
  try { return new URL(req.url, "http://x").searchParams.get("token"); } catch (_e) { return null; }
}

const SN = /^[A-Za-z0-9]{6,32}$/;

class Api {
  constructor({ bridge, live, watchdog, token, version = "dev", liveMax = 120, visits = null, store = null, queue = null, detector = null,
                faces = null, pipeline = null, methods = null, rtsp = null, runtime = null, settings = null, dataDir = null }) {
    this._rtsp = rtsp;
    this.runtime = runtime;    // (settings applied live, capabilities)
    this.mirror = {};          // from the integration: its phones, saved cars, teaching counts, Home Assistant's language/country
    // (kept in /data: the page shows the saved cars, phones and counts also before Home Assistant is back after an update)
    this.mirrorFile = dataDir ? require("node:path").join(dataDir, "mirror.json") : null;
    if (this.mirrorFile) { try { this.mirror = JSON.parse(require("node:fs").readFileSync(this.mirrorFile, "utf8")) || {}; } catch (_e) { this.mirror = {}; } }
    this._uiWait = new Map();  // page actions the integration carries out: id -> resolve
    this._uiIds = 0;
    this.settings = settings;  // (the integration's settings, kept in /data)
    this.pipeline = pipeline;
    this.methods = methods;
    this.detector = detector;
    this.faces = faces;
    this.bridge = bridge;
    this.visits = visits;
    this.store = store;
    this.queue = queue;  // null: clips are off
    this.live = live;
    this.watchdog = watchdog;
    this.token = token;
    this.version = version;
    this.liveMax = liveMax;  // the card stops live by itself at the same time
    this.server = http.createServer((req, res) => this._http(req, res));
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    this.server.on("upgrade", (req, sock, head) => {
      if (new URL(req.url, "http://x").pathname !== "/ws" || !same(tokenOf(req), this.token)) {
        sock.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        sock.destroy();
        return;
      }
      this.wss.handleUpgrade(req, sock, head, (ws) => this._client(ws));
    });
    const push = (event, data) => this.broadcast({ event, ...data });
    bridge.on("device", (d) => d && push("device", { device: d }));
    bridge.on("station", (s) => s && push("station", { station: s }));
    bridge.on("removed", (sn) => push("removed", { sn }));
    bridge.on("event", (e) => push("event", e));
    bridge.on("snapshot", (sn, at) => push("snapshot", { sn, at }));
    bridge.on("detected", (d) => push("detected", { ...d, stats: this.detector ? this.detector.stats : null }));
    bridge.on("auth", (a) => push("auth", { auth: a ? { type: a.type, image: a.image } : null }));
    bridge.on("connected", (c) => push("connected", { connected: c }));
    if (watchdog) watchdog.on("status", (sn, st) => push("health", { sn, health: st }));
    // Grænser: the lines (their settings, a count line's today) and the one-time suggestion - Home Assistant notifies
    const bd = runtime && runtime.boundaries;
    if (bd && bd.on) {
      bd.on("lines", (lines) => push("boundary_lines", { lines }));
      bd.on("suggest", (s) => push("boundary_suggest", { suggest: s }));
    }
    // Natpatrulje: something unusual on a night round - Home Assistant notifies (with "Forkert")
    if (runtime && runtime.patrol && runtime.patrol.on) runtime.patrol.on("alert", (a) => push("patrol_alert", { alert: a }));
    if (visits) visits.on("visit", (v) => push("visit", { visit: v }));
    if (visits) visits.on("gone", (id) => push("visit_gone", { id }));
    if (queue) queue.on("clip", (c) => push("clip", { clip: c,
      clip_methods: Object.fromEntries(this.bridge.stations().map((sn) => [sn, this.methods ? this.methods.of(sn) : "none"])) }));
  }

  get rtsp() { return this.runtime ? this.runtime.rtsp : this._rtsp; }

  _bd() { return this.runtime && this.runtime.boundaries ? this.runtime.boundaries : null; }

  /** A line made from the notification: the camera's snapshot kept as its picture (and read small for matching). */
  async _linePicture(sn) {
    const b = this._bd();
    const kept = b.refFile(sn, "day");
    if (!kept || fs.existsSync(kept)) return;
    b.keepPicture(sn, this.bridge.snapshotFile(sn), "day");
    if (this.detector && typeof this.detector.frames === "function") {
      try {
        const { W, H } = require("./detect");
        const { isIR } = require("./image");
        const [rgb] = await this.detector.frames(kept, 1);
        if (rgb) b.setRef(sn, isIR(rgb) ? "ir" : "day", rgb, W, H);
      } catch (_e) { /* matched once a picture can be read */ }
    }
  }

  /** A page action the integration carries out (teach, a car renamed …): sent to it, its answer awaited. */
  uiAction(action, args = {}, ms = 30e3) {
    const open = [...this.wss.clients].filter((c) => c.readyState === 1);
    if (!open.length) return Promise.reject(Object.assign(new Error("Home Assistant isn't connected"), { code: "no_ha" }));
    const ref = `ui${++this._uiIds}`;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this._uiWait.delete(ref); reject(Object.assign(new Error("no answer"), { code: "timeout" })); }, ms);
      this._uiWait.set(ref, (m) => { clearTimeout(t); m.ok ? resolve(m.result || {}) : reject(Object.assign(new Error(m.error || "failed"), { code: m.code })); });
      this.broadcast({ event: "ui_action", ref, action, args });
    });
  }

  /** Settings changed (from the page or the integration): applied, and told to every client - so both always agree. */
  settingsChanged() {
    if (this.runtime) this.runtime.apply(this.settings.get());
    this.broadcast({ event: "settings", settings: this.settings.get(), capabilities: this._caps() });
  }

  set rtsp(v) { this._rtsp = v; }

  _caps() {
    if (this.runtime) return this.runtime.capabilities();
    return { clips: !!this.queue, detect: !!this.detector, face_builtin: !!(this.faces && this.faces.printer && this.faces.bank),
             face_crops: !!(this.queue && this.detector), plates: !!this.detector, rtsp: !!this.rtsp };
  }

  listen(port, host = "0.0.0.0") {
    return new Promise((ok) => this.server.listen(port, host, () => ok(this.server.address().port)));
  }

  close() {
    for (const c of this.wss.clients) c.terminate();
    return new Promise((ok) => this.server.close(() => ok()));
  }

  broadcast(msg) {
    const text = JSON.stringify(msg);
    for (const c of this.wss.clients) if (c.readyState === 1) c.send(text);
  }

  async _http(req, res) {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, version: this.version }));
      return;
    }
    if (!same(tokenOf(req), this.token)) { res.writeHead(401); res.end(); return; }
    if (url.pathname === "/settings" && this.settings) {
      // the integration's settings (all settings in one place): read, or changed and applied at once
      if (req.method === "PUT") {
        let body = "";
        for await (const chunk of req) { body += chunk; if (body.length > 16384) break; }
        try {
          const { changed } = this.settings.set(JSON.parse(body || "{}"), { from: "integration" });
          if (Object.keys(changed).length) this.settingsChanged();
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ settings: this.settings.get(), changed, capabilities: this._caps() }));
        } catch (e) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: String(e.message || e), code: e.code, blocked: e.blocked }));
        }
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ settings: this.settings.get(), saved: this.settings.hasSaved(), integration: this.settings.hasIntegration(), last_change: this.settings.lastChange(),
                               from_options: this.settings.options }));
      return;
    }
    let m = /^\/snapshot\/([^/]+)\.jpg$/.exec(url.pathname);
    if (m && SN.test(m[1])) {
      const f = this.bridge.snapshotFile(m[1]);
      if (!f) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store" });
      fs.createReadStream(f).pipe(res);
      return;
    }
    m = /^\/clip\/([A-Za-z0-9-]{4,64})\.mp4$/.exec(url.pathname);
    if (m && this.store) { this._file(req, res, this.store.file(m[1]), "video/mp4", () => this.store.used(m[1])); return; }
    // a face on a visit (which face got which name) and a person's newest learnt face - for the integration's card
    m = /^\/face\/([A-Za-z0-9-]{4,64})_(\d)\.jpg$/.exec(url.pathname);
    if (m && this.faces && this.faces.facesOf && this.store) {
      const f = this.faces.facesOf(m[1])[Number(m[2])];
      this._file(req, res, f ? this.store.file(f.crop, "jpg") : null, "image/jpeg");
      return;
    }
    m = /^\/person\/([^/]{1,60})\.jpg$/.exec(url.pathname);
    if (m && this.faces && this.faces.bank && this.faces.bank.gallery) {
      const g = this.faces.bank.gallery(decodeURIComponent(m[1])).find((x) => x.picture);
      this._file(req, res, g ? this.faces.bank.thumb(g.id) : null, "image/jpeg");
      return;
    }
    m = /^\/visit\/([A-Za-z0-9-]{4,64})\.jpg$/.exec(url.pathname);
    if (m && this.store) { this._file(req, res, this.store.file(m[1], "jpg"), "image/jpeg"); return; }
    // several persons, a coloured frame round each ("Hvem er i den røde ramme?")
    m = /^\/group\/([A-Za-z0-9-]{4,64})\.jpg$/.exec(url.pathname);
    if (m && this.store && this.visits) {
      const g = (this.visits.raw(m[1]) || {}).group;
      this._file(req, res, g ? this.store.file(g.marked, "jpg") : null, "image/jpeg");
      return;
    }
    m = /^\/live\/([^/]+)\.ts$/.exec(url.pathname);
    if (m && SN.test(m[1])) {
      await this._liveReader(m[1], req, res);
      return;
    }
    res.writeHead(404);
    res.end();
  }

  /**
   * One reader of a camera's live stream (Home Assistant's go2rtc, its stream worker, the card …). The answer starts at once
   * (200 and its headers sent straight away), and while a battery camera wakes (~10 s) an empty MPEG-TS packet goes out
   * every second - a reader that gives up on a silent connection (Home Assistant's stream worker did) keeps waiting.
   * Several readers share one camera stream: never a second P2P session.
   */
  async _liveReader(sn, req, res) {
    res.writeHead(200, { "content-type": "video/mp2t", "cache-control": "no-store", connection: "close" });
    res.flushHeaders();
    let flowing = false, closed = false;
    const t0 = Date.now();
    const who = String(req.headers["user-agent"] || "?").slice(0, 40);
    debug(`live ${sn.slice(-4)}: reader connected (${who})`);
    const wait = setInterval(() => { if (!flowing && !closed) res.write(TS_NULL); }, this.liveKeepMs || 1000);
    res.write(TS_NULL);
    const reader = {
      write: (b) => {
        if (!flowing) { flowing = true; clearInterval(wait); debug(`live ${sn.slice(-4)}: first bytes to a reader after ${((Date.now() - t0) / 1000).toFixed(1)} s`); }
        return res.write(b);
      },
      end: () => { clearInterval(wait); try { res.end(); } catch (_e) { /* gone */ } },
      on: (ev, fn) => res.on(ev, fn),
    };
    res.on("close", () => { closed = true; clearInterval(wait); debug(`live ${sn.slice(-4)}: reader left after ${((Date.now() - t0) / 1000).toFixed(1)} s`); });
    try {
      await this.live.open(sn, reader);
    } catch (e) {
      debug(`live ${sn.slice(-4)}: no stream for the reader (${(e && e.message) || e})`);
      reader.end();  // paused after a stop, or the camera didn't start
    }
  }

  /** A kept file, with Range (a phone's video player asks in parts). */
  _file(req, res, f, type, done) {
    let st;
    try { st = f && fs.statSync(f); } catch (_e) { st = null; }
    if (!st) { res.writeHead(404); res.end(); return; }
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    let start = 0, end = st.size - 1;
    if (r) {
      start = r[1] ? Number(r[1]) : Math.max(0, st.size - Number(r[2]));
      end = r[1] && r[2] ? Math.min(Number(r[2]), st.size - 1) : st.size - 1;
      if (start > end || start >= st.size) { res.writeHead(416, { "content-range": `bytes */${st.size}` }); res.end(); return; }
      res.writeHead(206, { "content-type": type, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${st.size}`,
                           "accept-ranges": "bytes", "cache-control": "private, max-age=3600" });
    } else {
      res.writeHead(200, { "content-type": type, "content-length": st.size, "accept-ranges": "bytes", "cache-control": "private, max-age=3600" });
    }
    const stream = fs.createReadStream(f, { start, end });
    stream.pipe(res);
    if (done && end === st.size - 1) stream.on("end", done);
  }

  _client(ws) {
    ws.on("message", async (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch (_e) { return; }
      const reply = (ok, body) => ws.readyState === 1 && ws.send(JSON.stringify({ id: msg.id, ok, ...body }));
      try {
        reply(true, { result: await this._cmd(msg) });
      } catch (e) {
        reply(false, { error: String((e && e.message) || e).slice(0, 300), code: (e && e.code) || undefined });
      }
    });
  }

  async _cmd(msg) {
    switch (msg.cmd) {
      case "state":
        return { ...this.bridge.state(), health: this.watchdog ? this.watchdog.all() : {}, version: this.version, live_max: this.liveMax,
                 visits: this.visits ? this.visits.list() : [], features: { clips: this._caps().clips, keep_ready: !!this.live.keepReady, detect: this._caps().detect, faces: !!this.faces,
                             builtin_faces: this._caps().face_builtin, plates: !!(this.pipeline && this.pipeline.plates) },
                 known_faces: this.faces && this.faces.bank ? this.faces.bank.names() : {},
                 // each camera's learnt offset on the face threshold (from the owner's corrections; 0.26) - {sn: +0.01}
                 face_cameras: this.faces && this.faces.cameraOffsets ? this.faces.cameraOffsets() : {},
                 // per station: how its clips are found - "database", "events" (Eufy's event list) or "none" yet
                 clip_methods: Object.fromEntries(this.bridge.stations().map((sn) => [sn, this.methods ? this.methods.of(sn) : "none"])),
                 detect: this.detector ? this.detector.stats : null,
                 // what this add-on can do now - the integration offers only what works (no teach buttons without a face engine)
                 capabilities: this._caps(), slug: this.slug || null,
                 // Grænser: every line as Home Assistant needs it, and the one-time suggestion when it waits
                 boundary_lines: this._bd() ? this._bd().forHa() : [], boundary_suggest: this._bd() ? this._bd().pending() : null };
      case "boundary_suggestion": {
        // the suggestion's notification: sent ("sent"), or its buttons - "use" (the line made) / "refuse" (never again)
        const b = this._bd();
        if (!b) return { line: null };
        const what = ["use", "refuse", "sent"].includes(msg.answer) ? msg.answer : "refuse";
        const line = b.answer(what);
        if (line) await this._linePicture(line.sn);
        return { line };
      }
      case "health":
        return this.watchdog ? this.watchdog.all() : {};
      case "login":
        await this.bridge.login({ code: msg.code, captcha: msg.captcha });
        return { auth: this.bridge.auth ? { type: this.bridge.auth.type, image: this.bridge.auth.image } : null };
      case "set_guard_mode":
        if (!SN.test(String(msg.sn || ""))) throw new Error("bad station");
        await this.bridge.setGuardMode(msg.sn, msg.mode);
        return {};
      case "set_always_live":
        if (!SN.test(String(msg.sn || ""))) throw new Error("bad camera");
        this.live.setAlways(msg.sn, !!msg.on);
        return { always: [...this.live.always], kept: [...this.live.kept.keys()] };
      case "set_faces":
        // from Home Assistant on every connect: on/off, CompreFace's address and key, threshold, cameras - kept in memory only
        if (!this.faces) return { faces: false };
        this.faces.configure(msg);
        return { faces: this.faces.cfg.enabled, compreface: !!(this.faces.cfg.url && this.faces.cfg.key) };
      case "frigate": {
        // for the integration's Frigate config: each camera's path and kind, and the reader login (never logged here)
        if (!this.rtsp) return { enabled: false };
        const cams = [...this.bridge.devices.keys()].map((sn) => this.bridge.device(sn)).filter((d) => d && d.camera);
        return { enabled: true, port: this.rtsp.port, user: this.rtsp.creds.read.user, pass: this.rtsp.creds.read.pass,
                 cameras: cams.map((d) => ({ sn: d.sn, name: d.name, path: this.rtsp.paths[d.sn] || null, power: d.power,
                                              mode: d.power === "mains" && this.live.shouldKeep(d.sn) ? "live" : "replay" })) };
      }
      case "mirror":
        // the integration's own data, for the add-on's page (phones, saved cars, counts, whether Frigate is in Home Assistant)
        this.mirror = { ...this.mirror, ...(msg.data || {}), at: Date.now() };
        if (this.visits && msg.data && msg.data.phone_hints) require("./phonehint").applyPhoneHints(this.visits, msg.data.phone_hints);
        if (this.mirrorFile) {
          try { const fs_ = require("node:fs"); fs_.writeFileSync(`${this.mirrorFile}.tmp`, JSON.stringify(this.mirror), { mode: 0o600 }); fs_.renameSync(`${this.mirrorFile}.tmp`, this.mirrorFile); } catch (_e) { /* memory */ }
        }
        return {};
      case "ui_result": {
        const w = this._uiWait.get(msg.ref);
        if (w) { this._uiWait.delete(msg.ref); w(msg); }
        return {};
      }
      case "set_plates":
        // number plates on/off - from Home Assistant on every connect (needs the detection: it reads the cars it finds)
        if (this.pipeline) this.pipeline.plates = !!msg.enabled && this._caps().detect;
        return { plates: !!(this.pipeline && this.pipeline.plates) };
      case "forget_face":
        // a person's built-in face prints deleted (their CompreFace pictures stay in CompreFace)
        if (!this.faces) return { forgotten: false };
        return { forgotten: this.faces.forget(String(msg.name || "")) };
      case "teach_face": {
        if (!this.faces) throw new Error("faces need the clips and detection");
        const raw = this.visits && this.visits.raw(String(msg.visit || ""));
        if (!raw) throw new Error("no such visit");
        // (the visit's clips too: no person crop at night -> a face from the clip's whole frames)
        const clips = (raw.clips || []).map((c) => ({ id: c.id, file: this.store ? this.store.file(c.id) : null })).filter((c) => c.file);
        // (what the automatic answer was, before the name replaces it: the corrections log)
        const fixed = (to) => {
          const g = this.faces.faceGuess ? this.faces.faceGuess(raw.id, msg.face ?? null) : null;
          const prior = g && g.name ? priorGuess(before, { name: g.name, faceSrc: g.src }) : priorGuess(before, { crowd: raw.crowd || 0 });
          return () => noteFix({ corrections: this.faces.corrections, visits: this.visits, raw, how: "teach", prior, to });
        };
        const before = (raw.people || []).map((p) => ({ ...p }));
        const note = fixed(String(msg.name || "").trim().slice(0, 60));
        let taught;
        try {
          taught = await this.faces.teach(raw.id, msg.name, raw.personHits, clips, msg.face ?? null, { crowd: raw.crowd || 0 });
        } catch (e) {
          if (e.code !== "no_face" || !raw.kinds || !(raw.kinds.includes("person") || raw.rang || (raw.people || []).length)) throw e;
          // no face to learn from this visit - but someone was there: the visit gets the name (nothing is taught)
          const name = String(msg.name || "").trim().slice(0, 60);
          if (!name) throw e;
          // several persons seen: the name is added beside the others (one person: it replaces, as a correction)
          const others = (raw.crowd || 0) > 1 ? (raw.people || []).filter((p) => p && p.name && p.name !== name && !(p.maybe && p.source === "hints")) : [];
          this.visits.people(raw.id, [...others, { name, source: "manual", confidence: 1, maybe: false }]);
          note();
          if (this.pipeline && this.pipeline.learnHints) this.pipeline.learnHints(raw.id, name);
          return { subject: name, builtin: false, compreface: false, named: true };
        }
        // the visit's names: each named face once - the others can still be named (several people at the door)
        note();
        if (this.faces.namedPeople) this.visits.people(raw.id, this.faces.namedPeople(raw.id, raw.people, raw.crowd));
        if (this.visits.teachable) this.visits.teachable(raw.id, this.faces.teachable(raw.id));
        if (this.pipeline && this.pipeline.learnHints) this.pipeline.learnHints(raw.id, taught.subject);  // (confirming teaches the clues too)
        return taught;
      }
      case "name_person": {
        // one person of several (the red one …): the visit gets the name, and that person's height and clothes are learnt
        const raw = this.visits && this.visits.raw(String(msg.visit || ""));
        if (!raw || !raw.group) throw new Error("no such visit");
        // kind "animal": the box is one of the household's animals (the dog taken for a person); no name + clear: undone
        const i = Number(msg.index), name = String(msg.name || "").trim().slice(0, 60);
        const kind = msg.kind === "animal" ? "animal" : "person";
        if ((!name && !msg.clear) || !(i >= 0 && i < raw.group.boxes.length)) throw new Error("bad person");
        // (the corrections log: the box's own name before - given by hand - or what the visit's automatic answer had)
        const wasBox = raw.group.names[i] || null;
        const prior = kind !== "person" ? null : wasBox && wasBox !== name ? { was: wasBox, src: "manual", score: null, maybe: false }
          : name ? addedGuess(raw.people, name) : null;
        let next;
        if (this.pipeline && this.pipeline.pickInGroup) next = await this.pipeline.pickInGroup(raw.id, i, name, kind);
        else next = this.visits.nameInGroup(raw.id, i, name, { kind });
        if (prior) noteFix({ corrections: this.faces && this.faces.corrections, visits: this.visits, raw, how: "name_person", prior, to: name || null });
        const view = this.visits.view(raw).group || {};
        return { next, names: [...raw.group.names], kinds: view.kinds || [] };
      }
      case "fix": {
        // a notification's "Det var forkert" button (fixes.js): {visit, what: not|parked|animal|line, name, i, line, at}
        const rt = { visits: this.visits, faces: this.faces || {}, store: this.store, pipeline: this.pipeline, animals: this.pipeline && this.pipeline.animals,
                     voices: this.voices || null, patrol: this.runtime ? this.runtime.patrol : null };
        return require("./fixes").fix(rt, this, { visit: String(msg.visit || ""), what: String(msg.what || ""), name: msg.name ? String(msg.name).slice(0, 60) : null,
                                                  i: Number(msg.i) || 0, line: msg.line ? String(msg.line) : null, at: Number(msg.at) || 0 });
      }
      case "set_property": {
        // a camera or HomeBase setting from Home Assistant (its switches, choices, numbers)
        if (!SN.test(String(msg.sn || "")) || typeof msg.name !== "string") throw new Error("bad setting");
        await this.bridge.setProperty(msg.sn, msg.name, msg.value);
        return {};
      }
      case "station_command":
        if (!SN.test(String(msg.sn || ""))) throw new Error("bad station");
        await this.bridge.stationCommand(msg.sn, String(msg.command || ""));
        return {};
      case "voices":
        // a doorbell's quick responses (for the notification's buttons and the page's choice)
        if (!SN.test(String(msg.sn || ""))) throw new Error("bad camera");
        return { voices: await this.bridge.voices(msg.sn) };
      case "quick_response":
        if (!SN.test(String(msg.sn || "")) || !Number.isInteger(Number(msg.voice))) throw new Error("bad quick response");
        await this.bridge.quickResponse(msg.sn, Number(msg.voice));
        return {};
      case "live_start":
        if (SN.test(String(msg.sn || ""))) this.live.allow(msg.sn);
        return {};
      case "live_stop":
        if (SN.test(String(msg.sn || ""))) this.live.stop(msg.sn, "asked");
        return {};
      default:
        throw new Error(`unknown command ${msg.cmd}`);
    }
  }
}

module.exports = { TS_NULL, Api, same };
