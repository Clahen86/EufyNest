"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { Rtsp, slugs, credentials, config } = require("../src/rtsp");
const { Live } = require("../src/live");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-rtsp-"));

test("paths: the camera's name made safe and unique", () => {
  assert.deepEqual(slugs([{ sn: "A", name: "Fordør" }, { sn: "B", name: "Fordør" }, { sn: "C", name: "Dørklokke kælder" }, { sn: "D", name: "" }]),
    { A: "fordor", B: "fordor_2", C: "dorklokke_kaelder", D: "camera" });
});

test("logins: made once, kept in /data (0600), the same after a restart", () => {
  const d = tmp();
  const a = credentials(d);
  assert.equal(a.fresh, true);
  assert.ok(a.read.pass.length >= 20 && a.publish.pass !== a.read.pass);
  const b = credentials(d);
  assert.equal(b.fresh, false);
  assert.equal(b.read.pass, a.read.pass);
  assert.equal(fs.statSync(path.join(d, "rtsp_auth.json")).mode & 0o777, 0o600);
});

test("MediaMTX's config: RTSP only, never without a login, publishing only from the add-on itself", () => {
  const c = config({ read: { user: "frigate", pass: "r" }, publish: { user: "eufynest", pass: "p" } }, { garage: "rtsp://10.0.0.8/live0" });
  for (const off of ["rtmp: no", "hls: no", "webrtc: no", "srt: no", "moq: no", "api: no", "metrics: no", "playback: no"]) assert.ok(c.includes(off), off);
  assert.ok(c.includes("authMethod: internal"));
  assert.ok(!/user: any/.test(c), "no anonymous user");
  assert.match(c, /user: "eufynest"[\s\S]*ips: \['127.0.0.1', '::1'\][\s\S]*action: publish/);
  assert.match(c, /user: "frigate"[\s\S]*action: read/);
  assert.match(c, /garage:\n    source: "rtsp:\/\/10.0.0.8\/live0"\n    sourceOnDemand: no/, "a mains camera's own RTSP pulled and kept ready");
});

function fakeSpawn(log) {
  return (cmd, args) => {
    const p = new EventEmitter();
    p.pid = 1; p.args = args; p.kill = () => p.emit("exit", 0);
    p.stdin = { write() {}, end() {} };
    log.push({ cmd, args, p });
    return p;
  };
}

test("a battery camera's clip is played in once, in real time, with the publisher login; a newer one waits", () => {
  const d = tmp(), log = [];
  fs.writeFileSync(path.join(d, "c1.mp4"), "x");
  fs.writeFileSync(path.join(d, "c2.mp4"), "x");
  const r = new Rtsp({ dir: d, binary: "mediamtx", ffmpeg: "ffmpeg", spawnFn: fakeSpawn(log), host: "ha.local" });
  r.setCameras([{ sn: "CAM", name: "Forhave" }]);
  r.start();
  assert.equal(log[0].cmd, "mediamtx");
  r.replay("CAM", path.join(d, "c1.mp4"));
  const push = log[1].args;
  assert.ok(push.includes("-re"), "real time");
  assert.ok(push.includes("copy"), "copied, not re-encoded");
  assert.match(push.at(-1), /^rtsp:\/\/eufynest:[^@]+@127\.0\.0\.1:8554\/forhave$/);
  assert.equal(r.replay("CAM", path.join(d, "c2.mp4")), "queued");
  assert.equal(log.length, 2);
  log[1].p.emit("exit", 0);
  assert.equal(log.length, 3, "the next clip after the first");
  assert.match(r.url("CAM"), /^rtsp:\/\/frigate:[^@]+@ha\.local:8554\/forhave$/);
});

test("never a live stream for a battery or solar camera - only a mains one that is kept ready pushes in", async () => {
  const b = new EventEmitter();
  b.device = (sn) => ({ sn, power: { S: "solar", B: "battery", M: "mains" }[sn] });
  b.startLive = async () => {}; b.stopLive = async () => {};
  const asked = [];
  const live = new Live(b, { keepReady: true });
  live.keepSink = (sn) => { asked.push(sn); return null; };
  for (const sn of ["S", "B", "M"]) live.setAlways(sn, true);
  await new Promise(setImmediate);
  assert.deepEqual(asked, ["M"]);
  live.stopAll();
});
