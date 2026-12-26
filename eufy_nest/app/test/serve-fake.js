"use strict";
// The add-on's real API and bridge with a fake Eufy client - for the integration's end-to-end test.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Bridge } = require("../src/bridge");
const { Live } = require("../src/live");
const { Api } = require("../src/api");
const { Watchdog } = require("../src/watchdog");
const { FakeClient } = require("./fakeclient");
const { Visits } = require("../src/visits");
const { ClipStore } = require("../src/clips");
const { Pipeline } = require("../src/pipeline");

(async () => {
  const fake = new FakeClient();
  const bridge = new Bridge({ username: "u", password: "p", dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "en-")) }, async () => fake);
  const watchdog = new Watchdog(bridge, { probeMs: 3600e3 }).attach(bridge);
  const visits = new Visits({ info: (sn) => bridge.device(sn) });
  const store = new ClipStore(fs.mkdtempSync(path.join(os.tmpdir(), "en-clips-")));
  new Pipeline({ bridge, visits, queue: null, store });
  const api = new Api({ bridge, live: new Live(bridge), watchdog, token: process.argv[2], version: "e2e", visits, store });
  const port = await api.listen(0, "127.0.0.1");
  await bridge.start();
  process.stdout.write(`${port}\n`);
  process.stdin.on("data", (d) => {  // commands from the test, one per line: push an event
    for (const t of String(d).split("\n").map((x) => x.trim())) {
      if (t === "motion") fake.emit("device motion detected", fake.cam, true);
      if (t === "aged") fake.log.warn(`Command aged out from send queue for station ${fake.station.getSerial()}`);
    }
  });
  process.stdin.on("end", () => process.exit(0));
})();
