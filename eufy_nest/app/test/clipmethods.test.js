"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ClipFetcher, ClipMethods } = require("../src/fetch");
const { Bridge } = require("../src/bridge");
const { FakeClient } = require("./fakeclient");

const T0 = Date.parse("2026-12-26T12:00:00Z");
const row = (p) => ({ device_sn: "CAM", start_time: new Date(T0).toISOString(), end_time: new Date(T0 + 15e3).toISOString(), storage_path: p, cipher_id: 0 });

function bridge({ db = [], events = [], hasDb = true, station = "HB" } = {}) {
  const b = { asked: [] };
  b.stationOf = () => station;
  b.hasDatabase = () => hasDb;
  b.queryClips = async () => { b.asked.push("database"); return typeof db === "function" ? db() : db; };
  b.eventClips = async () => { b.asked.push("events"); return typeof events === "function" ? events() : events; };
  return b;
}
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-cm-"));

test("HomeBase 3: the station's database finds it", async () => {
  const b = bridge({ db: [row("db-path")] });
  const f = new ClipFetcher(b, null, { methods: new ClipMethods(dir()) });
  assert.equal((await f.find("CAM", T0 - 5e3, T0 + 20e3)).storage_path, "db-path");
  assert.deepEqual(b.asked, ["database"]);
  assert.equal(f.methods.of("HB"), "database");
});

test("HomeBase 1/2: nothing in the database - Eufy's event list finds it, and that's remembered (on disk)", async () => {
  const d = dir();
  const b = bridge({ db: [], events: [row("ev-path")] });
  const f = new ClipFetcher(b, null, { methods: new ClipMethods(d) });
  assert.equal((await f.find("CAM", T0 - 5e3, T0 + 20e3)).storage_path, "ev-path");
  assert.deepEqual(b.asked, ["database", "events"]);
  const again = new ClipFetcher(b, null, { methods: new ClipMethods(d) });  // (after a restart)
  b.asked.length = 0;
  await again.find("CAM", T0 - 5e3, T0 + 20e3);
  assert.deepEqual(b.asked, ["events"], "the remembered way first - the database isn't asked");
});

test("the remembered way finds nothing: the other is tried too, and learnt if it works", async () => {
  let dbRows = [];
  const b = bridge({ db: () => dbRows, events: () => [] });
  const m = new ClipMethods(dir());
  m.worked("HB", "events");
  const f = new ClipFetcher(b, null, { methods: m });
  dbRows = [row("db-now")];
  assert.equal((await f.find("CAM", T0 - 5e3, T0 + 20e3)).storage_path, "db-now");
  assert.deepEqual(b.asked, ["events", "database"]);
  assert.equal(m.of("HB"), "database");
});

test("nothing anywhere: no clip, 'none' - the visit works with the snapshot", async () => {
  const b = bridge();
  const f = new ClipFetcher(b, null, { methods: new ClipMethods(dir()) });
  assert.equal(await f.find("CAM", T0 - 5e3, T0 + 20e3), null);
  assert.equal(f.methods.of("HB"), "none");
});

test("a standalone camera is its own station: no database asked, its own event list and storage", async () => {
  const b = bridge({ hasDb: false, station: "CAM", events: [row("own-storage")] });
  const f = new ClipFetcher(b, null, { methods: new ClipMethods(dir()) });
  assert.equal((await f.find("CAM", T0 - 5e3, T0 + 20e3)).storage_path, "own-storage");
  assert.deepEqual(b.asked, ["events"]);
  assert.equal(f.methods.of("CAM"), "events");
});

test("the bridge: a standalone station's health is its link (no database to ask); the event list comes in the database's shape", async () => {
  const fake = new FakeClient();
  const b = new Bridge({ username: "u", password: "p", dataDir: dir() }, async () => fake);
  await b.start();
  fake.station.hasCommand = (c) => c !== "stationDatabaseQueryLatestInfo" && c !== "stationDatabaseQueryByDate";
  let asked = false;
  fake.station.databaseQueryLatestInfo = () => { asked = true; };
  assert.equal(await b.probe("T8030P0000000001", 50), true);
  assert.equal(asked, false, "never asked: it would throw");
  assert.equal(b.hasDatabase("T8173P0000000002"), false);
  fake.getApi = () => ({ getVideoEvents: async () => [{ device_sn: "T8173P0000000002", start_time: T0 / 1000, end_time: T0 / 1000 + 15, storage_path: "/sd/x.dat", cipher_id: 7 },
                                                      { device_sn: "T8173P0000000002", start_time: T0, end_time: T0 + 1, cloud_path: "https://cloud.example/v.mp4",
                                                        ai_faces: [{ is_stranger: 0, face_url: "https://cloud.example/f.jpg", owner_id: 3 }], has_human: 1 },
                                                      { device_sn: "T8173P0000000002", start_time: T0, end_time: T0 + 1 }] });
  const rows = await b.eventClips("T8173P0000000002", T0 - 1e3, T0 + 20e3);
  assert.deepEqual(rows, [{ device_sn: "T8173P0000000002", start_time: new Date(T0).toISOString(), end_time: new Date(T0 + 15e3).toISOString(),
                            storage_path: "/sd/x.dat", cipher_id: 7, cloud_path: null, ai_faces: [], has_human: null },
                          { device_sn: "T8173P0000000002", start_time: new Date(T0).toISOString(), end_time: new Date(T0 + 1).toISOString(),
                            storage_path: null, cipher_id: 0, cloud_path: "https://cloud.example/v.mp4",
                            ai_faces: [{ is_stranger: 0, face_url: "https://cloud.example/f.jpg" }], has_human: true }],
  "seconds read as such; a cloud-only clip kept (0.14.1: Eufy's app plays those - the HomeBase had no rows); a row with neither left out");
});

test("0.19.0: a doorbell's quick responses - asked from Eufy once, kept; one plays on the doorbell; a camera has none", async () => {
  const fake = new FakeClient();
  const b = new Bridge({ username: "u", password: "p", dataDir: dir() }, async () => fake);
  await b.start();
  let asked = 0;
  fake.getApi = () => ({ getVoices: async (sn) => { asked += 1; return sn === "T8224P0000000003" ? { 7: { voice_id: 7, desc: "Læg pakken ved døren" }, 8: { voice_id: 8, desc: "Vi kommer nu" } } : {}; } });
  fake.bell.hasCommand = (c) => c === "deviceQuickResponse";
  fake.cam.hasCommand = () => false;
  assert.deepEqual(await b.voices("T8224P0000000003"), [{ id: 7, name: "Læg pakken ved døren" }, { id: 8, name: "Vi kommer nu" }]);
  await b.voices("T8224P0000000003");
  assert.equal(asked, 1, "kept");
  assert.deepEqual(await b.voices("T8173P0000000002"), [], "not a doorbell");
  const played = [];
  fake.station.quickResponse = (d, id) => played.push([d.getSerial(), id]);
  await b.quickResponse("T8224P0000000003", 8);
  assert.deepEqual(played, [["T8224P0000000003", 8]]);
  assert.throws(() => b.quickResponse("T8173P0000000002", 1), /no quick responses/);
});
