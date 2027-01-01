"use strict";
/**
 * The one place that talks to Eufy (bropat's eufy-security-client). Everything else sees plain devices, events and
 * pictures - so the client can be swapped (Eufy is moving its apps to a new backend) without touching the rest.
 *
 * Kept light: Eufy's cloud is asked once an hour, never every few seconds; events come by themselves (push + P2P).
 * Only the last picture per camera is kept, on disk - no clips, no history.
 */
const { EventEmitter } = require("node:events");
const { classify } = require("./power");
const { fixRows, localDays } = require("./localtime");
const PROPS = require("./props");
const { debug } = require("./log");
const fs = require("node:fs");
const path = require("node:path");

// What Home Assistant gets of a device: the rest of Eufy's ~100 properties stay here.
const DEVICE_PROPS = ["name", "model", "serialNumber", "stationSerialNumber", "softwareVersion", "battery", "batteryTemperature",
  "chargingStatus", "powerSource", "wifiSignalLevel", "wifiRssi", "state", "enabled", "motionDetected", "personDetected",
  "personName", "petDetected", "vehicleDetected", "ringing", "rtspStream"];
const STATION_PROPS = ["name", "model", "serialNumber", "softwareVersion", "guardMode", "currentMode", "storageInfoEmmc", "storageInfoHdd"];
// Events passed on (state true when it starts, false when Eufy says it's over)
const EVENTS = { "device motion detected": "motion", "device person detected": "person", "device rings": "ring",
  "device pet detected": "pet", "device vehicle detected": "vehicle",
  // Eufy's own package detection (doorbells with delivery guard, e.g. Dual / E340) - our detector has no package class
  "device package delivered": "package_delivered", "device package taken": "package_taken", "device package stranded": "package_stranded" };
const AGED = /Command aged out from send queue for station\s+([A-Z0-9]+)/i;

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) out[k] = obj[k];
  return out;
}

class Bridge extends EventEmitter {
  /**
   * @param {object} opts  username, password, country, dataDir, trustedDeviceName, stationIPs ({sn: ip}), liveMaxSeconds
   * @param {Function} factory  async (config, logger) => EufySecurity-like client (the real one, or a fake in tests)
   */
  constructor(opts, factory) {
    super();
    this.opts = opts;
    this.factory = factory;
    this.client = null;
    this.devices = new Map();   // sn -> {props, isCamera, isDoorbell, hasBattery, station}
    this.stationsMap = new Map(); // sn -> {props}
    this.auth = null;           // {type: "tfa"} | {type: "captcha", id, image} while Eufy wants it
    this.connected = false;
    this.snapDir = path.join(opts.dataDir || "/data", "snapshots");
    fs.mkdirSync(this.snapDir, { recursive: true });
    this.snapAt = new Map();    // sn -> ms of the last picture
    this._probes = new Map();   // sn -> resolve
    this._queries = new Map();  // station sn -> resolve(rows)
    this._local = new Map();    // station sn -> resolve(records): the HomeBase's local list
    this.timeZone = opts.timeZone || process.env.TZ || null;  // the home's zone (Home Assistant's): the HomeBase's clock
    this._downloads = new Map(); // device sn -> {start, finish}
  }

  /** Logger for the client: its own warnings tell when a station is stuck ("Command aged out"). */
  _logger() {
    const say = (lvl) => (msg, ...rest) => {
      const text = typeof msg === "string" ? msg : String(msg);
      const m = AGED.exec(text);
      if (m) this.emit("aged_out", m[1]);
      if (lvl === "error" || lvl === "warn") console.log(`[eufy ${lvl}] ${text}`.slice(0, 300));
      void rest;
    };
    return { trace: () => {}, debug: () => {}, info: () => {}, warn: say("warn"), error: say("error"), fatal: say("error") };
  }

  async start() {
    const o = this.opts;
    const config = {
      username: o.username, password: o.password, country: o.country || "DK", language: "en",
      trustedDeviceName: o.trustedDeviceName || "eufy-nest", persistentDir: o.dataDir || "/data",
      p2pConnectionSetup: 0,          // the quickest way to the station, local first
      pollingIntervalMinutes: 60,     // the cloud once an hour - events don't need it
      eventDurationSeconds: 10, acceptInvitations: true, enableEmbeddedPKCS1Support: true,
      stationIPAddresses: o.stationIPs || undefined,
      // Warnings on: the client is silent by default - and its "Command aged out" warning is how a stuck station is
      // seen at once (the watchdog's question every 10 minutes finds it otherwise)
      logging: { level: 3 },  // LogLevel.Warn (0 Trace … 3 Warn … 6 Off)
    };
    const log = this._logger();
    this.client = await this.factory(config, log);
    if (this.client.setInternalLogger) this.client.setInternalLogger(log);
    if (this.client.setCameraMaxLivestreamDuration) this.client.setCameraMaxLivestreamDuration(o.liveMaxSeconds || 60);
    this._wire(this.client);
    await this.client.connect().catch((e) => this.emit("error", e));
  }

  _wire(c) {
    c.on("tfa request", () => { this.auth = { type: "tfa" }; this.emit("auth", this.auth); });
    c.on("captcha request", (id, image) => { this.auth = { type: "captcha", id, image }; this.emit("auth", this.auth); });
    c.on("connect", () => { this.connected = true; this.auth = null; this.emit("auth", null); this.emit("connected", true); });
    c.on("close", () => { this.connected = false; this.emit("connected", false); });
    c.on("connection error", (e) => this.emit("error", e));

    c.on("station added", (s) => { this.stationsMap.set(s.getSerial(), { obj: s }); this.emit("station", this.station(s.getSerial())); });
    c.on("station removed", (s) => { this.stationsMap.delete(s.getSerial()); this.emit("removed", s.getSerial()); });
    c.on("device added", (d) => {
      this.devices.set(d.getSerial(), { obj: d });
      this._picture(d.getSerial(), d.getPropertyValue("picture"));
      this.emit("device", this.device(d.getSerial()));
    });
    c.on("device removed", (d) => { this.devices.delete(d.getSerial()); this.emit("removed", d.getSerial()); });
    c.on("device property changed", (d, name, value) => {
      if (name === "picture") { this._picture(d.getSerial(), value, true); return; }
      // Eufy's name for a person often comes a little after the person event (HomeBase 3): passed on, so the visit learns it
      if (name === "personName") { this.emit("person_name", { sn: d.getSerial(), person: value, at: Date.now() }); this._named(d.getSerial(), value); }
      if (DEVICE_PROPS.includes(name) || PROPS.DEVICE.includes(name) || name === "rtspStreamUrl") this.emit("device", this.device(d.getSerial()));
    });
    c.on("station property changed", (s, name) => {
      if (STATION_PROPS.includes(name) || PROPS.STATION.includes(name)) this.emit("station", this.station(s.getSerial()));
    });
    c.on("station guard mode", (s) => this.emit("station", this.station(s.getSerial())));
    c.on("station connect", (s) => this.emit("station_link", s.getSerial(), true));
    c.on("station close", (s) => this.emit("station_link", s.getSerial(), false));
    c.on("station connection error", (s) => this.emit("station_link", s.getSerial(), false));
    c.on("station database query latest", (s) => {
      const done = this._probes.get(s.getSerial());
      if (done) { this._probes.delete(s.getSerial()); done(true); }
    });
    for (const [ev, kind] of Object.entries(EVENTS)) {
      c.on(ev, (d, state, person) => this.emit("event", { sn: d.getSerial(), kind, state: !!state, person: person || undefined, at: Date.now() }));
    }
    c.on("station database query by date", (s, code, data) => {
      const done = this._queries.get(s.getSerial());
      // (the HomeBase's local times, read again in the home's zone - see localtime.js)
      if (done) { this._queries.delete(s.getSerial()); done(fixRows(Array.isArray(data) ? data : [], this.timeZone), code); }
    });
    c.on("station database query local", (s, code, data) => {
      const done = this._local.get(s.getSerial());
      if (done) { this._local.delete(s.getSerial()); done(Array.isArray(data) ? data : [], code); }
    });
    c.on("station download start", (s, d, meta, video, audio) => {
      const w = this._downloads.get(d.getSerial());
      if (w) w.start(meta, video, audio);
    });
    c.on("station download finish", (s, d) => {
      const w = this._downloads.get(d.getSerial());
      if (w) w.finish();
    });
    c.on("station livestream start", (s, d, meta, video, audio) => this.emit("live_start", d.getSerial(), meta, video, audio));
    c.on("station livestream stop", (s, d) => this.emit("live_stop", d.getSerial()));
  }

  /**
   * Eufy named a person on an event: the event's picture that comes with it (the push's pic_url, or the station's over P2P -
   * Eufy's client sets it as the camera's "picture") is passed on with the name, in memory, so the right face gets the name.
   * Either order: the picture within a minute after the name, or up to 10 s before it.
   */
  _named(sn, person) {
    if (!person || /^unknown$/i.test(String(person))) return;
    this._eufyNamed = this._eufyNamed || new Map();
    const pic = (this._lastPic || new Map()).get(sn);
    if (pic && Date.now() - pic.at < 10e3) { this.emit("person_picture", { sn, person, at: Date.now(), data: pic.data }); return; }
    this._eufyNamed.set(sn, { person, at: Date.now() });
  }

  /** Eufy's latest picture of an event (it fetches it from the station after each event - no camera is woken). */
  _picture(sn, pic, fresh = false) {
    if (!pic || !pic.data || !pic.data.length) return;
    const named = fresh ? (this._eufyNamed || new Map()).get(sn) : null;  // (the picture a camera had at the start: not an event's)
    if (fresh) { this._lastPic = this._lastPic || new Map(); this._lastPic.set(sn, { data: pic.data, at: Date.now() }); }
    if (named && Date.now() - named.at < 60e3) {
      this._eufyNamed.delete(sn);
      this.emit("person_picture", { sn, person: named.person, at: named.at, data: pic.data });
    }
    const file = path.join(this.snapDir, `${sn}.jpg`);
    try {
      fs.writeFileSync(`${file}.tmp`, pic.data);
      fs.renameSync(`${file}.tmp`, file);  // one picture per camera, the last
      this.snapAt.set(sn, Date.now());
      this.emit("snapshot", sn, this.snapAt.get(sn));
    } catch (e) {
      console.log(`could not keep the picture for a camera: ${e.message}`);
    }
  }

  snapshotFile(sn) {
    const f = path.join(this.snapDir, `${path.basename(String(sn))}.jpg`);
    return fs.existsSync(f) ? f : null;
  }

  device(sn) {
    const d = (this.devices.get(sn) || {}).obj;
    if (!d) return null;
    const all = d.getProperties();
    const props = pick(all, DEVICE_PROPS);
    const is = (f) => { try { return !!d[f](); } catch (_e) { return false; } };
    // hasBattery as Eufy says it - unknown (it threw) is not "no battery": then it counts as a battery camera
    let battery = null;
    try { const b = d.hasBattery(); battery = typeof b === "boolean" ? b : null; } catch (_e) { battery = null; }
    const power = classify(battery, all);
    // The camera's own RTSP (only used for mains cameras: the HomeBase isn't loaded). Over this socket only, never an attribute.
    const rtsp = all.rtspStream === true && typeof all.rtspStreamUrl === "string" && /^rtsps?:\/\//.test(all.rtspStreamUrl) ? all.rtspStreamUrl : null;
    const ex = PROPS.exposed(d, PROPS.DEVICE);
    return { sn, ...props, camera: is("isCamera"), doorbell: is("isDoorbell"), battery_powered: battery !== false || power !== "mains",
             power, rtsp_url: rtsp, snapshot_at: this.snapAt.get(sn) || null, props: ex.values, props_meta: ex.meta,
             packages: (() => { try { return !!d.hasProperty("packageDelivered"); } catch (_e) { return false; } })() };
  }

  station(sn) {
    const s = (this.stationsMap.get(sn) || {}).obj;
    if (!s) return null;
    const ex = PROPS.exposed(s, PROPS.STATION);
    const can = (c) => { try { return s.hasCommand(c); } catch (_e) { return false; } };
    return { sn, ...pick(s.getProperties(), STATION_PROPS), connected: (() => { try { return s.isConnected(); } catch (_e) { return false; } })(),
             props: ex.values, props_meta: ex.meta, commands: ["stationReboot", "stationTriggerAlarmSound"].filter(can) };
  }

  stations() { return [...this.stationsMap.keys()]; }

  state() {
    return { connected: this.connected, auth: this.auth ? { type: this.auth.type, image: this.auth.image } : null,
             stations: this.stations().map((sn) => this.station(sn)).filter(Boolean),
             devices: [...this.devices.keys()].map((sn) => this.device(sn)).filter(Boolean) };
  }

  /** Answer to Eufy's 2FA or captcha, from the integration's form. */
  async login({ code, captcha } = {}) {
    const opts = { force: false };
    if (code) opts.verifyCode = String(code).trim();
    if (captcha && this.auth && this.auth.type === "captcha") opts.captcha = { captchaId: this.auth.id, captchaCode: String(captcha).trim() };
    await this.client.connect(opts);
  }

  /**
   * A setting changed from Home Assistant: only a listed one, only one Eufy says can be written, a value of its kind. The
   * client sends it to the device or station (that may wake a battery camera once - asked for on purpose).
   */
  async setProperty(sn, name, value) {
    const d = (this.devices.get(sn) || {}).obj, s = (this.stationsMap.get(sn) || {}).obj;
    const obj = d || s, list = d ? PROPS.DEVICE : PROPS.STATION;
    if (!obj || !list.includes(name)) throw new Error("not a setting EufyNest changes");
    let m = null;
    try { m = obj.hasProperty(name) ? obj.getPropertyMetadata(name) : null; } catch (_e) { m = null; }
    if (!m || !m.writeable) throw new Error("this setting can't be changed");
    if (m.type === "boolean" && typeof value !== "boolean") throw new Error("on or off");
    if (m.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("a number");
      if (m.states && !Object.keys(m.states).map(Number).includes(value)) throw new Error("not one of the choices");
      if ((m.min !== undefined && value < m.min) || (m.max !== undefined && value > m.max)) throw new Error("out of range");
    }
    if (m.type === "string" && typeof value !== "string") throw new Error("text");
    if (d) await this.client.setDeviceProperty(sn, name, value);
    else await this.client.setStationProperty(sn, name, value);
  }

  /** A HomeBase command: reboot, or the alarm off (never on - a siren isn't a button to press by accident). */
  stationCommand(sn, command) {
    const s = (this.stationsMap.get(sn) || {}).obj;
    if (!s) throw new Error("no such station");
    if (command === "reboot") {
      if (!s.hasCommand("stationReboot")) throw new Error("this station can't be rebooted from here");
      return s.rebootHUB();
    }
    if (command === "alarm_off") {
      if (!s.hasCommand("stationTriggerAlarmSound")) throw new Error("this station has no alarm");
      return s.resetStationAlarmSound();
    }
    throw new Error("unknown command");
  }

  /**
   * A doorbell's own quick responses ("Læg pakken ved døren" …) as [{id, name}] - asked from Eufy once and kept (an hour);
   * a camera without them (or not a doorbell): [].
   */
  async voices(sn, maxAgeMs = 3600e3) {
    const d = (this.devices.get(sn) || {}).obj;
    if (!d) return [];
    const can = (() => { try { return d.isDoorbell() && d.hasCommand("deviceQuickResponse"); } catch (_e) { return false; } })();
    if (!can) return [];
    this._voices = this._voices || new Map();
    const had = this._voices.get(sn);
    if (had && Date.now() - had.at < maxAgeMs) return had.list;
    let list = had ? had.list : [];
    try {
      const api = this.client.getApi ? this.client.getApi() : null;
      const v = api && api.getVoices ? await api.getVoices(sn) : {};
      list = Object.values(v || {}).filter((x) => x && Number.isInteger(x.voice_id))
        .map((x) => ({ id: x.voice_id, name: String(x.desc || "").slice(0, 60) || `#${x.voice_id}` }));
    } catch (_e) { /* the last list, or none */ }
    this._voices.set(sn, { at: Date.now(), list });
    return list;
  }

  /** Play one of the doorbell's quick responses on it now. */
  quickResponse(sn, voiceId) {
    const d = (this.devices.get(sn) || {}).obj;
    if (!d) throw new Error("no such camera");
    const s = (this.stationsMap.get(d.getStationSerial()) || {}).obj;
    if (!s) throw new Error("its station isn't connected");
    if (!d.hasCommand("deviceQuickResponse")) throw new Error("this camera has no quick responses");
    return s.quickResponse(d, Number(voiceId));
  }

  /**
   * What a camera that turns can do (Natpatrulje): pan - turned in steps (station.panAndTilt), presets - Eufy's 4 saved
   * positions (station.presetPosition 0-3, e.g. T8173). {pan: false, presets: false} for a fixed camera.
   */
  ptz(sn) {
    const d = (this.devices.get(sn) || {}).obj;
    const can = (c) => { try { return !!d.hasCommand(c); } catch (_e) { return false; } };
    return d ? { pan: can("devicePanAndTilt"), presets: can("devicePresetPosition") } : { pan: false, presets: false };
  }

  _turner(sn) {
    const d = (this.devices.get(sn) || {}).obj;
    if (!d) throw new Error("no such camera");
    const s = (this.stationsMap.get(d.getStationSerial()) || {}).obj;
    if (!s) throw new Error("its station isn't connected");
    return { d, s };
  }

  /** The camera to one of Eufy's saved positions (0 = the Eufy app's first - the home position). */
  async preset(sn, n) {
    const { d, s } = this._turner(sn);
    if (!Number.isInteger(n) || n < 0 || n > 3) throw new Error("a preset is 0-3");
    if (!d.hasCommand("devicePresetPosition")) throw new Error("this camera has no presets");
    await s.presetPosition(d, n);
  }

  /** One step of the camera's turn: left, right, up or down (Eufy's PanTiltDirection 1-4). */
  async pan(sn, dir) {
    const { d, s } = this._turner(sn);
    const code = { left: 1, right: 2, up: 3, down: 4 }[dir];
    if (!code) throw new Error("left, right, up or down");
    if (!d.hasCommand("devicePanAndTilt")) throw new Error("this camera doesn't turn");
    await s.panAndTilt(d, code);
  }

  /** The question the watchdog asks: answered by the HomeBase itself. */
  probe(sn, answerMs = 30e3) {
    const s = (this.stationsMap.get(sn) || {}).obj;
    if (!s) return Promise.resolve(false);
    // a camera that is its own station (no HomeBase) has no database to ask: its link is the answer - asked anyway it
    // threw, and the watchdog took a healthy camera for a dead one
    if (typeof s.hasCommand === "function" && !s.hasCommand("stationDatabaseQueryLatestInfo")) {
      try { return Promise.resolve(!!s.isConnected()); } catch (_e) { return Promise.resolve(false); }
    }
    return new Promise((resolve) => {
      const t = setTimeout(() => { this._probes.delete(sn); resolve(false); }, answerMs);
      this._probes.set(sn, (v) => { clearTimeout(t); resolve(v); });
      try { s.databaseQueryLatestInfo(() => { clearTimeout(t); this._probes.delete(sn); resolve(false); }); }
      catch (_e) { clearTimeout(t); this._probes.delete(sn); resolve(false); }
    });
  }

  /**
   * The clips the HomeBase has for one camera between two times (asked per camera: asked for several at once, only one
   * answered). Rows: {start_time, end_time, storage_path, cipher_id, ...} - read only, nothing is woken.
   */
  async queryClips(deviceSn, from, to, answerMs = 30e3) {
    // The HomeBase answers by the home's dates, and its END DATE ISN'T INCLUDED: 27th-27th is an empty range (0 rows), 26th-27th
    // only the 26th. 0.13.0-0.14.1 asked each day as day-to-day, so no clip of the day was ever found (the 26th's rows came only
    // through the "day before" retry). Each home date the window spans is now asked as that day to the next.
    // Nothing there: the HomeBase's other list (query local - what the Eufy app's event list uses) is asked for that day too.
    const rows = [];
    const why = [];
    for (const day of localDays(from, to, this.timeZone)) {
      const next = new Date(day.date.getTime() + 24 * 3600e3);
      let r = await this._askDay(deviceSn, day.date, next, answerMs);
      let how = "by date";
      if (r.ok && !r.rows.length) {
        const r2 = await this._askLocal(deviceSn, day.date, next, answerMs);
        if (r2.ok && r2.rows.length) { r = r2; how = "local list"; }
        else why.push(`${day.key} local list: ${r2.ok ? `${r2.rows.length} rows` : r2.why}`);
      }
      why.push(r.ok ? `${day.key}: ${r.rows.length} rows (${how})` : `${day.key}: ${r.why}`);
      rows.push(...r.rows);
    }
    rows.why = why.join("; ");
    debug(`clips for a camera ending ${String(deviceSn).slice(-4)}: ${rows.why}`);
    return rows;
  }

  /** One question, asked again after 5 and 15 s when the HomeBase doesn't answer or answers with an error code. */
  async _askDay(deviceSn, start, end, answerMs) {
    let last = null;
    for (const wait of [0, 5e3, 15e3]) {
      if (wait) await new Promise((ok) => { const t = setTimeout(ok, wait); if (t.unref) t.unref(); });
      last = await this._queryDay(deviceSn, start, end, answerMs);
      if (last.ok) return last;
    }
    return last;
  }

  /**
   * The HomeBase's "local" list (CMD_DATABASE_QUERY_LOCAL, the Eufy app's event list): records with their history row
   * (start, end, storage path, cipher) - in the same shape as the by-date rows, the same time-zone fix.
   */
  _askLocal(deviceSn, start, end, answerMs) {
    const d = (this.devices.get(deviceSn) || {}).obj;
    const stationSn = d && d.getStationSerial ? d.getStationSerial() : null;
    const s = (this.stationsMap.get(stationSn) || {}).obj;
    if (!s) return Promise.resolve({ ok: false, rows: [], why: "no connection to the HomeBase" });
    try { if (s.hasCommand && !s.hasCommand("stationDatabaseQueryLocal")) return Promise.resolve({ ok: false, rows: [], why: "not on this station" }); } catch (_e) { /* tried */ }
    return new Promise((resolve) => {
      const t = setTimeout(() => { this._local.delete(stationSn); resolve({ ok: false, rows: [], why: `no answer in ${Math.round(answerMs / 1000)} s` }); }, answerMs);
      this._local.set(stationSn, (records, code) => {
        clearTimeout(t);
        const c = Number(code);
        if (Number.isFinite(c) && c !== 0) { resolve({ ok: false, rows: [], why: `the HomeBase answered code ${c}` }); return; }
        const rows = (records || []).filter((x) => x && x.history && (!x.device_sn || x.device_sn === deviceSn)).map((x) => ({
          device_sn: x.device_sn || deviceSn, start_time: x.history.start_time, end_time: x.history.end_time, storage_path: x.history.storage_path || null,
          cipher_id: Number(x.history.cipher_id) || 0, record_id: x.record_id,
          cloud_path: !x.history.storage_path && x.history.cloud_path ? String(x.history.cloud_path) : null,
        }));
        resolve({ ok: true, rows: fixRows(rows, this.timeZone) });
      });
      try { s.databaseQueryLocal([deviceSn], start, end); }
      catch (e) { clearTimeout(t); this._local.delete(stationSn); resolve({ ok: false, rows: [], why: `couldn't ask: ${e && e.message}` }); }
    });
  }

  _queryDay(deviceSn, start, end, answerMs) {
    const d = (this.devices.get(deviceSn) || {}).obj;
    const stationSn = d && d.getStationSerial ? d.getStationSerial() : null;
    const s = (this.stationsMap.get(stationSn) || {}).obj;
    if (!s) return Promise.resolve({ ok: false, rows: [], why: "no connection to the HomeBase" });
    return new Promise((resolve) => {
      const t = setTimeout(() => { this._queries.delete(stationSn); resolve({ ok: false, rows: [], why: `no answer in ${Math.round(answerMs / 1000)} s` }); }, answerMs);
      this._queries.set(stationSn, (rows, code) => {
        clearTimeout(t);
        const c = Number(code);
        if (Number.isFinite(c) && c !== 0) resolve({ ok: false, rows: [], why: `the HomeBase answered code ${c}${c === -1100 ? " (database not ready)" : ""}` });
        else resolve({ ok: true, rows: rows.filter((r) => r.device_sn === deviceSn) });
      });
      try { s.databaseQueryByDate([deviceSn], start, end); }
      catch (e) { clearTimeout(t); this._queries.delete(stationSn); resolve({ ok: false, rows: [], why: `couldn't ask: ${e && e.message}` }); }
    });
  }

  /** Whether this camera's station has the database (HomeBase 3, HomeBase 1/2, HomeBase mini) - a standalone camera hasn't. */
  hasDatabase(deviceSn) {
    const d = (this.devices.get(deviceSn) || {}).obj;
    const s = d && d.getStationSerial ? (this.stationsMap.get(d.getStationSerial()) || {}).obj : null;
    if (!s || typeof s.hasCommand !== "function") return true;  // (not known: tried)
    return s.hasCommand("stationDatabaseQueryByDate");
  }

  stationOf(deviceSn) {
    const d = (this.devices.get(deviceSn) || {}).obj;
    return d && d.getStationSerial ? d.getStationSerial() : null;
  }

  /**
   * The clips Eufy's event list has for one camera between two times (its cloud API, getVideoEvents): it lists the clips
   * kept on a HomeBase 1/2 or on a standalone camera's own storage too, with their storage_path and cipher_id.
   * Rows in the same shape as the database's. Only clips kept locally (a storage_path) can be fetched over P2P.
   */
  async eventClips(deviceSn, from, to) {
    const api = this.client && this.client.getApi ? this.client.getApi() : null;
    if (!api || typeof api.getVideoEvents !== "function") return [];
    const ms = (t) => { const n = Number(t) || 0; return n < 1e12 ? n * 1000 : n; };
    let rows;
    try {
      rows = await api.getVideoEvents(new Date(from - 60e3), new Date(to + 60e3), { deviceSN: deviceSn, stationSN: this.stationOf(deviceSn) || "" }, 20);
    } catch (e) {
      debug(`events for a camera ending ${String(deviceSn).slice(-4)}: Eufy's event list failed (${(e && e.message) || e})`);
      return [];
    }
    rows = (rows || []).filter((r) => r && (!r.device_sn || r.device_sn === deviceSn));
    // what came - so the next "no clip" can be explained (counts and the field names only: no paths, no addresses)
    const local = rows.filter((r) => r.storage_path || r.hevc_storage_path).length;
    const cloud = rows.filter((r) => r.cloud_path).length;
    debug(`events for a camera ending ${String(deviceSn).slice(-4)}: ${rows.length} rows, ${local} with a HomeBase path, ${cloud} with a cloud path`
      + `${rows[0] ? `; fields: ${Object.keys(rows[0]).sort().join(",")}` : ""}`);
    return rows.filter((r) => r.storage_path || r.hevc_storage_path || r.cloud_path).map((r) => ({
      device_sn: deviceSn, start_time: new Date(ms(r.start_time)).toISOString(), end_time: new Date(ms(r.end_time)).toISOString(),
      storage_path: r.storage_path || r.hevc_storage_path || null, cipher_id: Number(r.cipher_id) || 0,
      // only in Eufy's cloud (no copy on the HomeBase): fetched over HTTPS instead (cloudDownload)
      cloud_path: !(r.storage_path || r.hevc_storage_path) && r.cloud_path ? String(r.cloud_path) : null,
      // Eufy's own face recognition on that event: known people (is_stranger 0) can teach the built-in engine
      ai_faces: Array.isArray(r.ai_faces) ? r.ai_faces.filter((f) => f && f.face_url).map((f) => ({ is_stranger: Number(f.is_stranger), face_url: String(f.face_url) })) : [],
      has_human: r.has_human === undefined ? null : !!r.has_human,
    }));
  }

  /**
   * A clip kept only in Eufy's cloud: fetched over HTTPS through the client's own (logged-in) request - its cloud_path is a
   * full address. -> Buffer, or throws. (Not tried on a real cloud clip yet: the add-on falls back to "no clip".)
   */
  async cloudDownload(deviceSn, url, timeoutMs = 60e3) {
    const api = this.client && this.client.getApi ? this.client.getApi() : null;
    if (!/^https:\/\//i.test(String(url))) throw new Error("not a cloud address");
    if (api && typeof api.request === "function") {
      const r = await Promise.race([api.request({ method: "GET", endpoint: url, responseType: "buffer" }, true),
        new Promise((_ok, fail) => setTimeout(() => fail(new Error("timeout")), timeoutMs).unref?.())]);
      if (!r || r.status !== 200 || !r.data) throw new Error(`cloud: ${r ? r.status : "no answer"}`);
      return Buffer.from(r.data);
    }
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (r.status !== 200) throw new Error(`cloud: ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  }

  /** A picture in Eufy's cloud (a face Eufy recognised): through the client, which also decodes an encrypted one. */
  async cloudImage(deviceSn, url) {
    const api = this.client && this.client.getApi ? this.client.getApi() : null;
    if (!api || typeof api.getImage !== "function" || !/^https:\/\//i.test(String(url))) return null;
    try {
      const img = await api.getImage(deviceSn, url);
      return img && img.data ? Buffer.from(img.data) : (Buffer.isBuffer(img) ? img : null);
    } catch (_e) {
      return null;
    }
  }

  /** Download one recorded clip from the HomeBase: resolves {meta, video, audio, finished} once it starts. */
  download(deviceSn, storagePath, cipherId, startMs = 30e3) {
    return new Promise((resolve, reject) => {
      let finish;
      const finished = new Promise((ok) => { finish = ok; });
      const t = setTimeout(() => { this._downloads.delete(deviceSn); this.cancelDownload(deviceSn); reject(new Error("the download didn't start")); }, startMs);
      this._downloads.set(deviceSn, {
        start: (meta, video, audio) => { clearTimeout(t); resolve({ meta, video, audio, finished }); },
        finish: () => { this._downloads.delete(deviceSn); finish(); },
      });
      this.client.startStationDownload(deviceSn, storagePath, Number(cipherId) || 0).catch((e) => {
        clearTimeout(t); this._downloads.delete(deviceSn); reject(e);
      });
    });
  }

  async cancelDownload(deviceSn) { try { await this.client.cancelStationDownload(deviceSn); } catch (_e) { /* not running */ } }

  async reconnectStation(sn) {
    const s = (this.stationsMap.get(sn) || {}).obj;
    if (!s) return;
    try { s.close(); } catch (_e) { /* already closed */ }
    await this.client.connectToStation(sn);
  }

  async restartClient() {
    try { this.client.close(); } catch (_e) { /* gone */ }
    this.devices.clear();
    this.stationsMap.clear();
    await this.start();
  }

  async setGuardMode(sn, mode) {
    await this.client.setStationProperty(sn, "guardMode", Number(mode));
  }

  async startLive(sn) { await this.client.startStationLivestream(sn); }
  async stopLive(sn) { try { await this.client.stopStationLivestream(sn); } catch (_e) { /* not running */ } }

  close() { try { this.client && this.client.close(); } catch (_e) { /* gone */ } }
}

module.exports = { Bridge, DEVICE_PROPS, STATION_PROPS, EVENTS, AGED };
