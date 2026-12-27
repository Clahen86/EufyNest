"use strict";
// A clip the Eufy app could play wasn't found: no answer, an error code and an empty list looked the same. Now asked again,
// an empty day asked from the day before, and the reason kept for the log.
const test = require("node:test");
const assert = require("node:assert");
const { Bridge: EufyBridge } = require("../src/bridge");

function bridgeWith(answers) {
  const b = Object.create(EufyBridge.prototype);
  b.timeZone = "Europe/Copenhagen";
  b._queries = new Map();
  b.devices = new Map([["CAM1", { obj: { getStationSerial: () => "ST1" } }]]);
  const asked = [];
  const station = { databaseQueryByDate: (sns, start, end) => {
    asked.push([start.getDate(), end.getDate()]);
    const a = answers.shift();
    if (a === "silent") return;
    setImmediate(() => { const done = b._queries.get("ST1"); if (done) { b._queries.delete("ST1"); done(a.rows || [], a.code); } });
  } };
  b.stationsMap = new Map([["ST1", { obj: station }]]);
  return { b, asked };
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

test("an empty day is asked again from the day before", async () => {
  const { b, asked } = bridgeWith([{ code: 0, rows: [] }, { code: 0, rows: [row] }]);
  const rows = await b.queryClips("CAM1", at, at + 70e3, 1000);
  assert.equal(rows.length, 1);
  assert.deepEqual(asked, [[27, 27], [26, 27]]);
  assert.match(rows.why, /the day before/);
});
