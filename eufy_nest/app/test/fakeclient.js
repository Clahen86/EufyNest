"use strict";
// A stand-in for eufy-security-client: made-up serials, no network.
const { EventEmitter } = require("node:events");

function localDate(wall) {
  const [d, t] = wall.split(" "); const [y, mo, da] = d.split("-").map(Number); const [h, mi, se] = t.split(":").map(Number);
  return new Date(y, mo - 1, da, h, mi, se);
}

const FAKE_META = {
  personName: { name: "personName", type: "string", readable: true, writeable: false },
  batteryTemperature: { name: "batteryTemperature", type: "number", readable: true, writeable: false, unit: "°C" },
  wifiRssi: { name: "wifiRssi", type: "number", readable: true, writeable: false, unit: "dBm" },
  motionDetection: { name: "motionDetection", type: "boolean", readable: true, writeable: true },
  statusLed: { name: "statusLed", type: "boolean", readable: true, writeable: true },
  powerWorkingMode: { name: "powerWorkingMode", type: "number", readable: true, writeable: true, states: { 0: "Optimal Battery Life", 1: "Optimal Surveillance", 2: "Custom Recording" } },
  speakerVolume: { name: "speakerVolume", type: "number", readable: true, writeable: true, min: 0, max: 100 },
};

class FakeStation {
  constructor(c, sn) { this.c = c; this.sn = sn; this.connected = true; this.props = { name: "HomeBase", model: "T8030", serialNumber: sn, guardMode: 1, currentMode: 1 }; }
  getSerial() { return this.sn; }
  getProperties() { return this.props; }
  isConnected() { return this.connected; }
  close() { this.connected = false; this.c.closes += 1; }
  databaseQueryByDate(sns, from, to) {
    this.c.byDate = { sns, from, to };
    // like the real HomeBase (seen live): rows from the start date up to but NOT including the end date - 27th-27th is empty
    const ymd = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
    (this.c.daysAsked = this.c.daysAsked || []).push(ymd(from));
    const a = ymd(from), b = ymd(to);
    // like the library: the HomeBase's local wall clock "YYYY-MM-DD HH:mm:ss" read in the process's own zone
    const rows = (this.c.dbRows || []).filter((r) => r.start_time.slice(0, 10) >= a && r.start_time.slice(0, 10) < b)
      .map((r) => ({ ...r, start_time: localDate(r.start_time), end_time: localDate(r.end_time) }));
    setImmediate(() => this.c.emit("station database query by date", this, 0, rows));
  }
  databaseQueryLocal(sns, from, to) {
    // the HomeBase's local list: records with a history row (only rows the test puts in localRows)
    const ymd = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
    (this.c.localAsked = this.c.localAsked || []).push(ymd(from));
    const a = ymd(from), b = ymd(to);
    const recs = (this.c.localRows || []).filter((r) => r.start_time.slice(0, 10) >= a && r.start_time.slice(0, 10) < b).map((r, i) => ({
      record_id: i + 1, device_sn: r.device_sn, station_sn: this.sn,
      history: { start_time: localDate(r.start_time), end_time: localDate(r.end_time), storage_path: r.storage_path, cipher_id: r.cipher_id || 0 } }));
    setImmediate(() => this.c.emit("station database query local", this, 0, recs));
  }
  hasProperty(n) { return n === "alarmVolume"; }
  getPropertyMetadata(n) { return n === "alarmVolume" ? { type: "number", writeable: true, min: 0, max: 26 } : undefined; }
  hasCommand(c) { return ["stationReboot", "stationTriggerAlarmSound", "stationDatabaseQueryByDate", "stationDatabaseQueryLatestInfo", "stationDatabaseQueryLocal"].includes(c); }
  rebootHUB() { this.c.reboots = (this.c.reboots || 0) + 1; }
  resetStationAlarmSound() { this.c.alarmOff = (this.c.alarmOff || 0) + 1; }
  databaseQueryLatestInfo() { this.c.probes += 1; if (this.c.answers) setImmediate(() => this.c.emit("station database query latest", this, 0, [])); }
}

class FakeDevice {
  constructor(sn, model, { doorbell = false } = {}) {
    this.sn = sn; this.doorbell = doorbell;
    this.props = { name: doorbell ? "Doorbell" : "Garden", model, serialNumber: sn, stationSerialNumber: "T8030P0000000001",
      battery: 80, chargingStatus: 1, motionDetection: true, statusLed: false, powerWorkingMode: 0, speakerVolume: 50, batteryTemperature: 12, powerSource: 1, wifiSignalLevel: 3, wifiRssi: -60, state: 1, motionDetected: false,
      picture: { data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), type: { ext: "jpg", mime: "image/jpeg" } }, motionZone: "lots" };
  }
  getSerial() { return this.sn; }
  getStationSerial() { return this.props.stationSerialNumber; }
  getProperties() { return this.props; }
  getPropertyValue(n) { return this.props[n]; }
  isCamera() { return true; }
  // a few of Eufy's properties with its own descriptions (only these: "has" is per model)
  hasProperty(n) { return n in FAKE_META; }
  getPropertyMetadata(n) { return FAKE_META[n]; }
  isDoorbell() { return this.doorbell; }
  hasBattery() { return true; }
}

class FakeClient extends EventEmitter {
  constructor() { super(); this.answers = true; this.probes = 0; this.closes = 0; this.reconnects = 0; this.lives = []; this.stops = []; this.guard = []; this.logins = []; }
  async connect(opts) {
    this.logins.push(opts || null);
    this.station = new FakeStation(this, "T8030P0000000001");
    this.emit("station added", this.station);
    this.cam = new FakeDevice("T8173P0000000002", "T8173");
    this.bell = new FakeDevice("T8224P0000000003", "T8224", { doorbell: true });
    this.emit("device added", this.cam);
    this.emit("device added", this.bell);
    this.emit("connect");
  }
  setInternalLogger(l) { this.log = l; }
  setCameraMaxLivestreamDuration(s) { this.maxLive = s; }
  async connectToStation() { this.reconnects += 1; this.station.connected = true; }
  async startStationLivestream(sn) { this.lives.push(sn); }
  async stopStationLivestream(sn) { this.stops.push(sn); }
  async setStationProperty(sn, name, v) { this.guard.push([sn, name, v]); }
  async setDeviceProperty(sn, name, v) { (this.sets = this.sets || []).push([sn, name, v]); }
  close() { this.closed = true; }
}

module.exports = { FakeClient, FakeDevice, FakeStation };
