"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fixRowTime, wallToUtc } = require("../src/localtime");
const { Bridge } = require("../src/bridge");
const { FakeClient } = require("./fakeclient");
const { ClipFetcher, nearest } = require("../src/fetch");

// a library Date made from the HomeBase's wall clock, the way it does it (in the process's zone, whatever that is here)
const libDate = (y, mo, d, h, mi, s) => new Date(y, mo - 1, d, h, mi, s);

test("the HomeBase's local clip time is read in the home's zone (winter: +1, summer: +2)", () => {
  assert.equal(fixRowTime(libDate(2026, 12, 25, 21, 50, 44), "Europe/Copenhagen"), "2026-12-25T20:50:44.000Z");
  assert.equal(fixRowTime(libDate(2026, 7, 1, 12, 0, 0), "Europe/Copenhagen"), "2026-07-01T10:00:00.000Z");
  assert.equal(fixRowTime(libDate(2026, 12, 25, 21, 50, 44).toISOString(), "UTC"), new Date(Date.UTC(2026, 11, 25, 21, 50, 44)).toISOString());
  assert.equal(wallToUtc(2026, 2, 29, 3, 30, 0, "Europe/Copenhagen"), Date.UTC(2026, 2, 29, 1, 30, 0), "the morning after the clocks went forward");
  assert.equal(wallToUtc(2026, 2, 29, 1, 30, 0, "Europe/Copenhagen"), Date.UTC(2026, 2, 29, 0, 30, 0), "the night before");
  const d = libDate(2026, 12, 25, 21, 50, 44);
  assert.equal(fixRowTime(d, "Not/AZone"), d, "an unknown zone: left as it was");
});

test("regression 0.12.1: a real HomeBase 3 row (local time, 1 h off in a UTC container) matches its event", async () => {
  const fake = new FakeClient();
  const bridge = new Bridge({ username: "u", password: "p", dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "en-tz-")), timeZone: "Europe/Copenhagen" }, async () => fake);
  await bridge.start();
  const sn = fake.bell.getSerial();
  // the row's shape as the HomeBase 3 gave it (serials made up); its folder name is the same local time
  fake.dbRows = [{ device_sn: sn, device_type: 98, start_time: "2026-12-25 21:50:44", end_time: "2026-12-25 21:51:01",
    storage_path: `/zx/hdd_data1/Camera01/${sn}/202612/20261225215044/20261225215044.zxvideo`, thumb_path: "x/snapshort.jpg",
    cipher_id: 0, folder_size: 1864703, frame_num: 253, trigger_type: 4, video_type: 1, record_id: 2026122500033,
    station_sn: "T8030P0000000001", storage_type: 2, storage_cloud: 0 }];
  const event = Date.UTC(2026, 11, 25, 20, 50, 45);  // when Eufy said motion (real time)
  const f = new ClipFetcher(bridge, null);
  const hit = await f.find(sn, event - 30e3, event + 30e3);
  assert.ok(hit, "found");
  assert.equal(hit.start_time, "2026-12-25T20:50:44.000Z");
  assert.deepEqual(fake.daysAsked, ["2026-12-25"], "the home's date");
  bridge.close && bridge.close();
});

test("why nothing matched: the closest row and how far off it is", () => {
  const n = nearest([{ storage_path: "a", start_time: "2026-12-25T21:50:44Z", end_time: "2026-12-25T21:51:01Z" }],
    Date.UTC(2026, 11, 25, 20, 50, 15), Date.UTC(2026, 11, 25, 20, 51, 15));
  assert.equal(n.rows, 1);
  assert.equal(n.closest.off_s, 3569, "an hour off - the time-zone sign");
});

async function bridgeWith(rows) {
  const fake = new FakeClient();
  const bridge = new Bridge({ username: "u", password: "p", dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "en-tz-")), timeZone: "Europe/Copenhagen" }, async () => fake);
  await bridge.start();
  const sn = fake.bell.getSerial();
  fake.dbRows = rows.map(([s, e]) => ({ device_sn: sn, start_time: s, end_time: e, storage_path: `/zx/x/${s.replace(/\D/g, "")}.zxvideo`, cipher_id: 0 }));
  return { fake, bridge, sn };
}

test("regression 0.13.0: after midnight the home's new date is asked (the HomeBase answers one date at a time)", async () => {
  // 00:21 on 27 Dec in Denmark = 23:21Z on the 26th; 0.12.x asked the 26th and found only the evening before
  const { fake, bridge, sn } = await bridgeWith([["2026-12-26 20:13:00", "2026-12-26 20:13:20"], ["2026-12-27 00:21:05", "2026-12-27 00:21:30"]]);
  const event = Date.UTC(2026, 11, 26, 23, 21, 10);
  const hit = await new ClipFetcher(bridge, null).find(sn, event - 30e3, event + 30e3);
  assert.ok(hit);
  assert.equal(hit.start_time, "2026-12-26T23:21:05.000Z");
  assert.deepEqual(fake.daysAsked, ["2026-12-27"]);
});

test("a window across the home's midnight asks both dates", async () => {
  const { fake, bridge, sn } = await bridgeWith([["2026-12-26 23:59:40", "2026-12-27 00:00:20"]]);
  const event = Date.UTC(2026, 11, 26, 22, 59, 50);  // 23:59:50 local
  const hit = await new ClipFetcher(bridge, null).find(sn, event - 30e3, event + 30e3);
  assert.ok(hit, "the clip that began before midnight");
  assert.deepEqual(fake.daysAsked.slice(0, 2), ["2026-12-26", "2026-12-27"]);
});

test("across the clocks going forward (29 March) the right date and time", async () => {
  const { fake, bridge, sn } = await bridgeWith([["2026-03-29 03:10:00", "2026-03-29 03:10:30"]]);
  const event = Date.UTC(2026, 2, 29, 1, 10, 10);  // 03:10:10 summer time = 01:10:10Z
  const hit = await new ClipFetcher(bridge, null).find(sn, event - 30e3, event + 30e3);
  assert.ok(hit);
  assert.equal(hit.start_time, "2026-03-29T01:10:00.000Z");
  assert.deepEqual(fake.daysAsked, ["2026-03-29"]);
});

test("regression 0.14.2: today's clips - the HomeBase leaves the end date out, so a day is asked as that day to the next", async () => {
  // live: 27th-27th gave 0 rows and 26th-27th only the 26th, while the Eufy app played the 27th's clips
  const { fake, bridge, sn } = await bridgeWith([["2026-12-26 20:13:00", "2026-12-26 20:13:20"], ["2026-12-27 10:21:05", "2026-12-27 10:21:30"]]);
  const event = Date.UTC(2026, 11, 27, 9, 21, 10);
  const hit = await new ClipFetcher(bridge, null).find(sn, event - 30e3, event + 30e3);
  assert.ok(hit, "today's clip found");
  assert.equal(hit.start_time, "2026-12-27T09:21:05.000Z");
  const ymd = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  assert.deepEqual([ymd(fake.byDate.from), ymd(fake.byDate.to)], ["2026-12-27", "2026-12-28"]);
});

test("nothing by date: the HomeBase's local list (the Eufy app's) is asked, rows in the same shape and time zone", async () => {
  const { fake, bridge, sn } = await bridgeWith([]);
  fake.localRows = [{ device_sn: sn, start_time: "2026-12-27 10:21:05", end_time: "2026-12-27 10:21:30", storage_path: "/zx/a.zxvideo", cipher_id: 3 }];
  const event = Date.UTC(2026, 11, 27, 9, 21, 10);
  const hit = await new ClipFetcher(bridge, null).find(sn, event - 30e3, event + 30e3);
  assert.ok(hit);
  assert.equal(hit.start_time, "2026-12-27T09:21:05.000Z");
  assert.equal(hit.storage_path, "/zx/a.zxvideo");
  assert.equal(hit.cipher_id, 3);
  assert.deepEqual(fake.localAsked, ["2026-12-27"]);
});
