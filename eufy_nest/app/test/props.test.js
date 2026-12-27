"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Bridge } = require("../src/bridge");
const { FakeClient } = require("./fakeclient");

const opened = [];
test.after(() => { for (const b of opened) { try { b.close(); } catch (_e) { /* gone */ } } });

async function setup() {
  const fake = new FakeClient();
  const bridge = new Bridge({ username: "u", password: "p", dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "en-props-")) }, async () => fake);
  await bridge.start();
  opened.push(bridge);
  return { fake, bridge };
}

test("only the settings the device really has, with Eufy's own description - and no picture or other noise", async () => {
  const { fake, bridge } = await setup();
  const d = bridge.device(fake.cam.getSerial());
  assert.deepEqual(Object.keys(d.props_meta).sort(), ["batteryTemperature", "motionDetection", "personName", "powerWorkingMode", "speakerVolume", "statusLed", "wifiRssi"]);
  assert.equal(d.props.motionDetection, true);
  assert.equal(d.props_meta.powerWorkingMode.states[1], "Optimal Surveillance");
  assert.equal(d.props_meta.speakerVolume.max, 100);
  assert.equal(d.props.personName, undefined, "no name yet: no value (not an empty one)");
  const st = bridge.station("T8030P0000000001");
  assert.deepEqual(Object.keys(st.props_meta), ["alarmVolume"]);
  assert.deepEqual(st.commands, ["stationReboot", "stationTriggerAlarmSound"]);
});

test("a setting is written only when Eufy says it can be, and only a value of its kind", async () => {
  const { fake, bridge } = await setup();
  const sn = fake.cam.getSerial();
  await bridge.setProperty(sn, "statusLed", true);
  await bridge.setProperty(sn, "powerWorkingMode", 1);
  await bridge.setProperty(sn, "speakerVolume", 70);
  assert.deepEqual(fake.sets, [[sn, "statusLed", true], [sn, "powerWorkingMode", 1], [sn, "speakerVolume", 70]]);
  await assert.rejects(bridge.setProperty(sn, "batteryTemperature", 5), /can't be changed/);
  await assert.rejects(bridge.setProperty(sn, "powerWorkingMode", 7), /choices/);
  await assert.rejects(bridge.setProperty(sn, "speakerVolume", 101), /range/);
  await assert.rejects(bridge.setProperty(sn, "statusLed", "yes"), /on or off/);
  await assert.rejects(bridge.setProperty(sn, "rtspStreamUrl", "x"), /not a setting/);
  await bridge.setProperty("T8030P0000000001", "alarmVolume", 10);
  assert.deepEqual(fake.guard.at(-1), ["T8030P0000000001", "alarmVolume", 10]);
});

test("HomeBase buttons: reboot and alarm off - nothing that sounds the siren", async () => {
  const { fake, bridge } = await setup();
  await bridge.stationCommand("T8030P0000000001", "reboot");
  await bridge.stationCommand("T8030P0000000001", "alarm_off");
  assert.equal(fake.reboots, 1);
  assert.equal(fake.alarmOff, 1);
  assert.throws(() => bridge.stationCommand("T8030P0000000001", "alarm_on"), /unknown/);
});

test("Eufy's name arriving after the person event reaches the open visit (HomeBase 3 sends it late)", async () => {
  const { fake, bridge } = await setup();
  const { Visits } = require("../src/visits");
  const { Pipeline } = require("../src/pipeline");
  const visits = new Visits({ info: (sn) => bridge.device(sn) });
  const told = [];
  const faces = { eufy: (vid, sn, name) => { told.push([vid, sn, name]); return [{ name, source: "eufy", confidence: 0.9, maybe: false }]; } };
  new Pipeline({ bridge, visits, faces, setTimer: () => 0, clearTimer: () => {} });
  const sn = fake.cam.getSerial();
  const changed = [];
  bridge.on("device", (d) => { if (d.sn === sn) changed.push(d.props.personName); });
  fake.emit("device person detected", fake.cam, true, undefined);  // the push, without a name
  fake.cam.props.personName = "Anna";
  fake.emit("device property changed", fake.cam, "personName", "Anna");  // the name, a moment later
  const v = visits.recent[0];
  assert.deepEqual(told.at(-1), [v.id, sn, "Anna"]);
  assert.equal(visits.view(v).people[0].name, "Anna");
  assert.equal(changed.at(-1), "Anna", "and the Person sensor gets it");
  visits.stop();
});

test("Eufy's package events reach the visits as their own kinds; a camera says whether it sees packages", async () => {
  const { fake, bridge } = await setup();
  const seen = [];
  bridge.on("event", (e) => seen.push(e.kind));
  fake.emit("device package delivered", fake.bell, true);
  fake.emit("device package taken", fake.bell, true);
  fake.emit("device package stranded", fake.bell, true);
  assert.deepEqual(seen, ["package_delivered", "package_taken", "package_stranded"]);
  assert.equal(bridge.device(fake.cam.getSerial()).packages, false, "(this fake model has no package detection)");
  fake.cam.hasProperty = (n) => n === "packageDelivered";
  assert.equal(bridge.device(fake.cam.getSerial()).packages, true);
});
