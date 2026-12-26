"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");
const { Bridge } = require("../src/bridge");
const { Live } = require("../src/live");
const { Api } = require("../src/api");
const { FakeClient } = require("./fakeclient");

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ep-"));
  const fake = new FakeClient();
  const bridge = new Bridge({ username: "u", password: "p", dataDir: dir }, async () => fake);
  const live = new Live(bridge, { idleMs: 50, startMs: 200 });
  const api = new Api({ bridge, live, token: "t".repeat(48), version: "test" });
  const port = await api.listen(0, "127.0.0.1");
  await bridge.start();
  return { dir, fake, bridge, live, api, port };
}

function ws(port, token) {
  return new Promise((ok, fail) => {
    const c = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    c.on("open", () => ok(c)); c.on("error", fail); c.on("unexpected-response", (_r, res) => fail(new Error(String(res.statusCode))));
  });
}
const call = (c, msg) => new Promise((ok) => { const id = Math.random().toString(36).slice(2); const f = (m) => { const d = JSON.parse(m); if (d.id === id) { c.off("message", f); ok(d); } }; c.on("message", f); c.send(JSON.stringify({ id, ...msg })); });

test("no token, no way in", async () => {
  const s = await setup();
  await assert.rejects(ws(s.port), /401/);
  const r = await fetch(`http://127.0.0.1:${s.port}/snapshot/T8173P0000000002.jpg`);
  assert.equal(r.status, 401);
  const h = await fetch(`http://127.0.0.1:${s.port}/health`);
  assert.equal((await h.json()).ok, true);
  await s.api.close();
});

test("state lists the devices with only the properties Home Assistant needs", async () => {
  const s = await setup();
  const c = await ws(s.port, "t".repeat(48));
  const r = await call(c, { cmd: "state" });
  assert.equal(r.ok, true);
  const cam = r.result.devices.find((d) => d.model === "T8173");
  assert.equal(cam.battery, 80);
  assert.equal(cam.camera, true);
  assert.equal(cam.motionZone, undefined, "Eufy's other properties stay in the add-on");
  assert.equal(cam.picture, undefined, "no picture data over the socket");
  assert.equal(r.result.stations[0].guardMode, 1);
  c.close(); await s.api.close();
});

test("the last picture is kept on disk, one per camera, and served with the token", async () => {
  const s = await setup();
  const r = await fetch(`http://127.0.0.1:${s.port}/snapshot/T8173P0000000002.jpg?token=${"t".repeat(48)}`);
  assert.equal(r.status, 200);
  assert.equal(Buffer.from(await r.arrayBuffer()).length, 4);
  assert.deepEqual(fs.readdirSync(path.join(s.dir, "snapshots")).sort(), ["T8173P0000000002.jpg", "T8224P0000000003.jpg"]);
  const bad = await fetch(`http://127.0.0.1:${s.port}/snapshot/..%2F..%2Fetc.jpg?token=${"t".repeat(48)}`);
  assert.equal(bad.status, 404);
  await s.api.close();
});

test("events and 2FA are pushed; the code from the form is passed on", async () => {
  const s = await setup();
  const c = await ws(s.port, "t".repeat(48));
  const got = [];
  c.on("message", (m) => got.push(JSON.parse(m)));
  s.fake.emit("device motion detected", s.fake.cam, true);
  s.fake.emit("tfa request");
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(got.some((g) => g.event === "event" && g.kind === "motion" && g.state === true));
  assert.ok(got.some((g) => g.event === "auth" && g.auth && g.auth.type === "tfa"));
  await call(c, { cmd: "login", code: " 123456 " });
  assert.equal(s.fake.logins.at(-1).verifyCode, "123456");
  c.close(); await s.api.close();
});

test("the client's own 'aged out' warning reaches the watchdog", async () => {
  const s = await setup();
  const seen = [];
  s.bridge.on("aged_out", (sn) => seen.push(sn));
  s.fake.log.warn("Command aged out from send queue for station T8030P0000000001");
  assert.deepEqual(seen, ["T8030P0000000001"]);
  await s.api.close();
});

test("the probe is answered by the station; a stuck one times out", async () => {
  const s = await setup();
  assert.equal(await s.bridge.probe("T8030P0000000001", 200), true);
  s.fake.answers = false;
  assert.equal(await s.bridge.probe("T8030P0000000001", 50), false);
  await s.api.close();
});

test("live starts only when asked and stops when nobody reads", async () => {
  const s = await setup();
  assert.deepEqual(s.fake.lives, []);
  const ac = new AbortController();
  const p = fetch(`http://127.0.0.1:${s.port}/live/T8173P0000000002.ts?token=${"t".repeat(48)}`, { signal: ac.signal }).catch(() => null);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(s.fake.lives, ["T8173P0000000002"]);
  ac.abort(); await p;
  await new Promise((r) => setTimeout(r, 400));  // the camera never started: given up and stopped
  assert.ok(s.fake.stops.includes("T8173P0000000002"));
  assert.deepEqual(s.live.running(), []);
  await s.api.close();
});

test("after a stop the camera is paused - Home Assistant retrying doesn't wake it - until live is asked for again", async () => {
  const s = await setup();
  s.live.stop("T8173P0000000002", "idle");  // (nothing running: no-op)
  s.live.runs.set("T8173P0000000002", { readers: new Set(), proc: null, waiting: [], idle: null, max: null });
  s.live.stop("T8173P0000000002", "idle");
  const before = s.fake.lives.length;
  const r = await fetch(`http://127.0.0.1:${s.port}/live/T8173P0000000002.ts?token=${"t".repeat(48)}`);
  await r.arrayBuffer();
  assert.equal(s.fake.lives.length, before, "not started while paused");
  const c = await ws(s.port, "t".repeat(48));
  await call(c, { cmd: "live_start", sn: "T8173P0000000002" });
  const ac = new AbortController();
  const p = fetch(`http://127.0.0.1:${s.port}/live/T8173P0000000002.ts?token=${"t".repeat(48)}`, { signal: ac.signal }).catch(() => null);
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(s.fake.lives.length, before + 1, "started when asked for");
  ac.abort(); await p; s.live.stopAll();
  c.close(); await s.api.close();
});

test("the client's warnings are on - otherwise 'aged out' is never heard", async () => {
  const { LogLevel } = require("eufy-security-client");
  let seen;
  const bridge = new Bridge({ username: "u", password: "p", dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "ep-")) },
    async (config) => { seen = config; return new FakeClient(); });
  await bridge.start();
  assert.equal(seen.logging.level, LogLevel.Warn);
  assert.equal(seen.pollingIntervalMinutes, 60, "the cloud once an hour, not every few seconds");
});

test("a clip is served with the token and in parts (a phone's player asks with Range)", async () => {
  const { ClipStore } = require("../src/clips");
  const { Visits } = require("../src/visits");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ep-"));
  const fake = new FakeClient();
  const bridge = new Bridge({ username: "u", password: "p", dataDir: dir }, async () => fake);
  const store = new ClipStore(path.join(dir, "clips"));
  fs.writeFileSync(store.file("v1-0002-1"), Buffer.from("0123456789"));
  const api = new Api({ bridge, live: new Live(bridge), token: "t".repeat(48), store, visits: new Visits() });
  const port = await api.listen(0, "127.0.0.1");
  const u = `http://127.0.0.1:${port}/clip/v1-0002-1.mp4`;
  assert.equal((await fetch(u)).status, 401);
  const all = await fetch(`${u}?token=${"t".repeat(48)}`);
  assert.equal(await all.text(), "0123456789");
  const part = await fetch(`${u}?token=${"t".repeat(48)}`, { headers: { range: "bytes=2-4" } });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), "234");
  assert.equal((await fetch(`http://127.0.0.1:${port}/clip/..%2Fapi_token.mp4?token=${"t".repeat(48)}`)).status, 404);
  await api.close();
});

test("a page action reaches the integration and its answer comes back; the mirror is kept", async () => {
  const s = await setup();
  const c = await ws(s.port, "t".repeat(48));
  c.on("message", (m) => {
    const d = JSON.parse(m);
    if (d.event === "ui_action") c.send(JSON.stringify({ id: "r1", cmd: "ui_result", ref: d.ref, ok: d.args.name === "Ida", result: { done: 1 }, error: "no" }));
  });
  assert.deepEqual(await s.api.uiAction("teach", { name: "Ida" }), { done: 1 });
  await assert.rejects(s.api.uiAction("teach", { name: "Ukendt" }), /no/);
  await call(c, { cmd: "mirror", data: { phones: [{ service: "mobile_app_x", name: "X" }], language: "da" } });
  assert.equal(s.api.mirror.language, "da");
  c.close();
  await new Promise((r) => setTimeout(r, 50));
  await assert.rejects(s.api.uiAction("teach", {}), (e) => e.code === "no_ha", "Home Assistant away: said so at once");
  await s.api.close();
});

test("regression 0.12.3: /live answers at once and says 'still here' while the camera wakes; two readers share one P2P stream", async () => {
  const { PassThrough } = require("node:stream");
  const { EventEmitter } = require("node:events");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ep-"));
  const fake = new FakeClient();
  const bridge = new Bridge({ username: "u", password: "p", dataDir: dir }, async () => fake);
  const procs = [];
  const spawnFn = () => {
    const p = new EventEmitter();
    p.stdout = new PassThrough(); p.stderr = new PassThrough();
    p.stdio = [null, p.stdout, p.stderr, new PassThrough(), new PassThrough()];
    p.kill = () => p.emit("exit", 0);
    procs.push(p);
    return p;
  };
  const live = new Live(bridge, { idleMs: 50, startMs: 3000, spawnFn });
  const api = new Api({ bridge, live, token: "t".repeat(48), version: "test" });
  api.liveKeepMs = 40;
  const port = await api.listen(0, "127.0.0.1");
  await bridge.start();
  const url = `http://127.0.0.1:${port}/live/T8173P0000000002.ts?token=${"t".repeat(48)}`;
  const t0 = Date.now();
  const [a, b] = await Promise.all([fetch(url), fetch(url)]);
  assert.equal(a.status, 200);
  assert.ok(Date.now() - t0 < 1000, "headers at once - not after the camera wakes");
  assert.deepEqual(fake.lives, ["T8173P0000000002"], "one P2P session for both readers");
  const ra = a.body.getReader(), rb = b.body.getReader();
  const first = (await ra.read()).value;
  assert.deepEqual([...first.subarray(0, 4)], [0x47, 0x1f, 0xff, 0x10], "an empty MPEG-TS packet while waiting");
  await new Promise((r) => setTimeout(r, 120));
  // the camera wakes: one ffmpeg, its output to both readers
  fake.emit("station livestream start", fake.station, fake.cam, { videoCodec: 0, videoFPS: 15, audioCodec: 0 }, new PassThrough(), null);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(procs.length, 1);
  procs[0].stdout.write(Buffer.from("VIDEO"));
  const readUntil = async (r) => { let all = ""; for (let i = 0; i < 50 && !all.includes("VIDEO"); i++) all += Buffer.from((await r.read()).value).toString("latin1"); return all; };
  assert.ok((await readUntil(ra)).includes("VIDEO"));
  assert.ok((await readUntil(rb)).includes("VIDEO"));
  await ra.cancel(); await rb.cancel();
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(fake.stops.includes("T8173P0000000002"), "nobody reads: stopped");
  await api.close();
});
