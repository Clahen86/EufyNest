"use strict";
// A clip the Eufy app could play wasn't found: no answer, an error code and an empty list looked the same. Now asked again,
// an empty day asked from the HomeBase's local list (0.14.2: the day is asked to the next - its end date isn't included),
// and the reason kept for the log.
const test = require("node:test");
const assert = require("node:assert");
const { Bridge: EufyBridge } = require("../src/bridge");

function bridgeWith(answers) {
  const b = Object.create(EufyBridge.prototype);
  b.timeZone = "Europe/Copenhagen";
  b._queries = new Map();
  b._local = new Map();
  b.devices = new Map([["CAM1", { obj: { getStationSerial: () => "ST1" } }]]);
  const asked = [];
  const station = { databaseQueryByDate: (sns, start, end) => {
    asked.push([start.getDate(), end.getDate()]);
    const a = answers.shift();
    if (a === "silent") return;
    setImmediate(() => { const done = b._queries.get("ST1"); if (done) { b._queries.delete("ST1"); done(a.rows || [], a.code); } });
  } };
  station.databaseQueryLocal = (sns, start, end) => {
    asked.push(["local", start.getDate(), end.getDate()]);
    setImmediate(() => { const done = b._local.get("ST1"); if (done) { b._local.delete("ST1"); done(station.localRecords || [], 0); } });
  };
  b.stationsMap = new Map([["ST1", { obj: station }]]);
  return { b, asked, station };
}

const row = { device_sn: "CAM1", start_time: "2026-12-27T07:45:30.000Z", end_time: "2026-12-27T07:45:50.000Z", storage_path: "/x", cipher_id: 1 };
const at = Date.parse("2026-12-27T07:45:22Z");

test("an error code is asked again, and the rows then count", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { b, asked } = bridgeWith([{ code: -1100 }, { code: 0, rows: [row] }]);
  const p = b.queryClips("CAM1", at, at + 70e3, 1000);
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(5000);
  const rows = await p;
  assert.equal(rows.length, 1);
  assert.equal(asked.length, 2);
  assert.match(rows.why, /1 rows/);
});

test("no answer three times: the reason is kept", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { b } = bridgeWith(["silent", "silent", "silent"]);
  const p = b.queryClips("CAM1", at, at + 70e3, 1000);
  for (const ms of [1000, 5000, 1000, 15000, 1000]) { await new Promise((r) => setImmediate(r)); t.mock.timers.tick(ms); }
  const rows = await p;
  assert.equal(rows.length, 0);
  assert.match(rows.why, /no answer in 1 s/);
});

test("a day is asked as that day to the next; empty, the local list is asked", async () => {
  const { b, asked, station } = bridgeWith([{ code: 0, rows: [] }]);
  station.localRecords = [{ record_id: 7, device_sn: "CAM1", history: { start_time: new Date(row.start_time), end_time: new Date(row.end_time), storage_path: "/x", cipher_id: 1 } }];
  b.timeZone = null;  // (the times as they are, for this test)
  const rows = await b.queryClips("CAM1", at, at + 70e3, 1000);
  assert.deepEqual(asked, [[27, 28], ["local", 27, 28]]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].storage_path, "/x");
  assert.match(rows.why, /local list/);
});
