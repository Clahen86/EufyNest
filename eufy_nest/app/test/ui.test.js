"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { make } = require("./fake-ui");
const { Settings, withNeeds } = require("../src/settings");
const { suggest, guessRoles, missing } = require("../src/guide");
const frigate = require("../src/frigate_setup");
const compre = require("../src/compreface_setup");
const { Ui } = require("../src/ui");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-ui-"));

async function serve(opts = {}) {
  const f = make({ dir: tmp(), ...opts });
  const port = await f.ui.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${port}`;
  const call = async (p, o = {}) => {
    const r = await fetch(base + p, { ...o, headers: { "content-type": "application/json" } });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { ...f, base, call };
}

// ---- dependencies ----

test("turning a feature on turns on what it needs; what is needed can't be turned off, and why is said", () => {
  const s = new Settings(tmp(), {});
  s.set({ presence: true });
  const g = s.get();
  assert.ok(g.presence && g.faces && g.detect && g.clips, "home/away brings faces, detection and the clips");
  assert.throws(() => s.set({ detect: false }), (e) => e.code === "needed" && e.blocked.detect.includes("faces"));
  assert.throws(() => s.set({ faces: false }), (e) => e.code === "needed" && e.blocked.faces.includes("presence"));
  s.set({ presence: false, faces: false });
  assert.equal(s.get().faces, false, "turned off from the top down, it goes");
  assert.deepEqual(withNeeds({ plates: true }), { plates: true, detect: true, clips: true });
});

test("settings are checked, kept, and the household's names cleaned", () => {
  const dir = tmp();
  const s = new Settings(dir, { clips: true });
  assert.throws(() => s.set({ clip_hours: 999 }), (e) => e.code === "invalid");
  assert.throws(() => s.set({ camera_roles: { X: "upside_down" } }), (e) => e.code === "invalid");
  s.set({ household: [" Anna ", "Bo", "Anna", ""] });
  assert.deepEqual(s.get().household, ["Anna", "Bo"]);
  assert.equal(new Settings(dir, {}).get().household.length, 2, "kept in settings.json");
  assert.equal(new Settings(dir, {}).get()._integration, undefined, "(the internal flag isn't shown)");
});

test("the integration's first settings are marked as taken over; the page's aren't", () => {
  const s = new Settings(tmp(), {});
  s.set({ clips: true });
  assert.equal(s.hasIntegration(), false);
  s.set({ notify: ["mobile_app_x"] }, { from: "integration" });
  assert.equal(s.hasIntegration(), true);
  s.set({ clips: false });
  assert.equal(s.hasIntegration(), true, "stays");
});

// ---- the guide ----

test("the guide suggests by camera: battery -> clips after motion, mains -> always live; roles guessed", () => {
  const cams = [{ sn: "A", power: "battery", doorbell: true }, { sn: "B", power: "solar" }, { sn: "C", power: "mains" }];
  const s = suggest(cams);
  assert.equal(s.clips, true);
  assert.equal(s.detect, true);
  assert.deepEqual(s.always_live, { C: true });
  assert.deepEqual(s.camera_roles, { A: "door", B: "outside_in", C: "outside_in" }, "a doorbell sees the door, the rest outside");
  assert.equal(suggest([{ sn: "C", power: "mains" }]).clips, false, "only mains cameras: no clips needed");
  assert.deepEqual(guessRoles(cams, { B: "none" }).B, "none", "a role set by hand stays");
});

test("what's missing, for what is on", () => {
  const base = new Settings(tmp(), {}).get();
  assert.deepEqual(missing(base, {}, { loggedIn: false }).map((m) => m.key), ["login", "no_phone"]);
  const on = { ...base, faces: true, plates: true, notify: ["x"], face_engines: "both" };
  const keys = missing(on, { face_builtin: true }, { loggedIn: true, country: "DK" }).map((m) => m.key);
  assert.deepEqual(keys, ["no_names", "compreface_missing", "plate_key"]);
  assert.deepEqual(missing({ ...on, household: ["Anna"], motorapi_key: "k", face_engines: "builtin" }, { face_builtin: true }, { loggedIn: true, country: "DK" }), []);
});

// ---- the page's server ----

test("only Home Assistant's ingress proxy may open the page", async () => {
  const f = make({ dir: tmp() });
  const ui = new Ui({ ...f.ui.c, allowAll: false });
  const port = await ui.listen(0, "127.0.0.1");
  const r = await fetch(`http://127.0.0.1:${port}/api/state`);
  assert.equal(r.status, 403);
  await ui.close();
});

test("the page's state: cameras with power, visits, people, cars, phones, status - keys hidden", async () => {
  const s = await serve();
  s.settings.set({ motorapi_key: "secret-key" });
  const { body } = await s.call("/api/state");
  assert.equal(body.cameras.length, 4);
  assert.equal(body.cameras.find((c) => c.name === "Garage").power, "mains");
  assert.equal(body.cameras.find((c) => c.name === "Garage").live_max, null, "mains + always live: no time limit");
  assert.equal(body.cameras.find((c) => c.name === "Have").live_max, 120, "a battery camera: at most 2 minutes");
  assert.equal(body.visits.length, 5);
  assert.deepEqual(body.people.names, ["Anna", "Bo", "Ida"]);
  assert.equal(body.cars[0].name, "Familiebilen");
  assert.equal(body.settings.motorapi_key, "••••", "a key is never sent to the page");
  assert.ok(body.status.ram > 0 && body.status.disk && body.status.problems.length === 1);
  assert.equal(body.roles.T8210AAAA0001, "door");
  await s.ui.close();
});

test("settings from the page: applied and told to the integration; a needed one refused with why", async () => {
  const s = await serve();
  let r = await s.call("/api/settings", { method: "PUT", body: JSON.stringify({ notify_on: ["person", "car"] }) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.state.settings.notify_on, ["person", "car"]);
  assert.ok(s.api.actions.some((a) => a[0] === "settings_changed"));
  r = await s.call("/api/settings", { method: "PUT", body: JSON.stringify({ detect: false }) });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "needed");
  assert.ok(r.body.blocked.detect.includes("faces") && r.body.blocked.detect.includes("plates"));
  assert.equal(s.settings.get().detect, true, "nothing changed");
  await s.ui.close();
});

test("people: added, renamed and deleted on the page; teaching and cars go to the integration", async () => {
  const s = await serve();
  await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "add_person", args: { name: "Carl" } }) });
  assert.deepEqual(s.settings.get().household, ["Anna", "Bo", "Ida", "Carl"]);
  await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "rename_person", args: { from: "Carl", to: "Carla" } }) });
  assert.ok(s.settings.get().household.includes("Carla") && !s.settings.get().household.includes("Carl"));
  await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "forget_person", args: { name: "Carla" } }) });
  assert.ok(!s.settings.get().household.includes("Carla"));
  await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "teach", args: { visit: "v-0001", name: "Ida" } }) });
  await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "rename_plate", args: { plate: "AB12345", name: "Bilen" } }) });
  assert.deepEqual(s.api.actions.filter((a) => a[0] === "teach" || a[0] === "rename_plate"),
    [["teach", { visit: "v-0001", name: "Ida" }], ["rename_plate", { plate: "AB12345", name: "Bilen" }]]);
  const bad = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "rm -rf", args: {} }) });
  assert.equal(bad.status, 400);
  await s.ui.close();
});

test("pictures and clips are served (with ranges), nothing outside the store", async () => {
  const s = await serve();
  fs.writeFileSync(s.rt.store.file("c-0002"), Buffer.alloc(1000, 7));
  let r = await fetch(`${s.base}/api/clip/c-0002.mp4`, { headers: { range: "bytes=10-19" } });
  assert.equal(r.status, 206);
  assert.equal((await r.arrayBuffer()).byteLength, 10);
  r = await fetch(`${s.base}/api/clip/..%2F..%2Fsettings.mp4`);
  assert.equal(r.status, 404);
  r = await fetch(`${s.base}/`);
  assert.match(await r.text(), /<title>EufyNest<\/title>/);
  r = await fetch(`${s.base}/../src/ui.js`);
  assert.notEqual(r.status, 200);
  await s.ui.close();
});

// ---- Frigate ----

const RAW = `mqtt:\n  enabled: false\n# my own camera\ncameras:\n  gammel:\n    ffmpeg:\n      inputs:\n        - path: rtsp://x/y\n          roles: [detect]\n`;

function fakeFrigate({ open = true } = {}) {
  const st = { raw: RAW, saves: [] };
  const fn = async (url, o = {}) => {
    const u = new URL(url);
    const reply = (status, body) => ({ status, text: async () => body, json: async () => JSON.parse(body) });
    if (u.port === "5000" && !open) throw new Error("refused");
    if (u.port === "8971") return reply(401, "{}");
    if (u.pathname === "/api/version") return reply(200, "0.16.0");
    if (u.pathname === "/api/config/raw") return reply(200, JSON.stringify(st.raw));
    if (u.pathname === "/api/config/save") {
      assert.equal(u.searchParams.get("save_option"), "restart");
      if (String(o.body).includes("broken:")) return reply(400, JSON.stringify({ message: "bad config" }));
      st.saves.push(o.body);
      st.raw = o.body;
      return reply(200, "{}");
    }
    if (u.port === "8000") throw new Error("refused");
    return reply(404, "{}");
  };
  return { st, fn };
}

test("Frigate: found on its internal port = saving allowed; only behind login = copy instead", async () => {
  assert.deepEqual(await frigate.detect({ fetchFn: fakeFrigate().fn }), { found: true, api: true, base: "http://127.0.0.1:5000" });
  const d = await frigate.detect({ fetchFn: fakeFrigate({ open: false }).fn });
  assert.equal(d.found, true);
  assert.equal(d.api, false);
  const none = await frigate.detect({ fetchFn: async () => { throw new Error("no"); } });
  assert.equal(none.found, false);
});

test("Frigate's config per camera: mains live + recorded, battery the replayed clip", () => {
  const add = frigate.camerasConfig({ user: "u", pass: "p", port: 8554, cameras: [{ path: "garage", mode: "live" }, { path: "have", mode: "replay" }] }, "ha.local");
  assert.equal(add.cameras.garage.record.enabled, true);
  assert.equal(add.cameras.have.record.enabled, false);
  assert.match(add.go2rtc.streams.have[0], /^rtsp:\/\/u:p@ha\.local:8554\/have$/);
});

test("Frigate: preview, save with the old config kept, and undo", async () => {
  const fr = fakeFrigate();
  const dir = tmp();
  const setup = new frigate.FrigateSetup({ dir, fetchFn: fr.fn });
  const add = frigate.camerasConfig({ user: "u", pass: "p", cameras: [{ path: "garage", mode: "live" }] }, "ha.local");
  const pv = await setup.preview("http://127.0.0.1:5000", add);
  assert.ok(pv.diff.every((d) => d.op === "+"), "only added lines: nothing of the user's is removed");
  assert.ok(pv.diff.some((d) => d.line.includes("garage:")));
  assert.equal(fr.st.saves.length, 0, "a preview writes nothing");
  const { backup } = await setup.apply("http://127.0.0.1:5000", add);
  assert.equal(fs.readFileSync(path.join(dir, "frigate_backups", backup), "utf8"), RAW, "the old config kept as it was");
  assert.match(fr.st.raw, /# my own camera/, "its comments kept");
  assert.match(fr.st.raw, /gammel:/, "its own cameras kept");
  assert.match(fr.st.raw, /garage:/);
  await setup.undo("http://127.0.0.1:5000", backup);
  assert.equal(fr.st.raw, RAW, "undo puts it back exactly");
  await assert.rejects(setup.undo("http://127.0.0.1:5000", "../../etc/passwd"), /no such backup/);
});

test("Frigate refusing the config: said, nothing else changed", async () => {
  const fr = fakeFrigate();
  const setup = new frigate.FrigateSetup({ dir: tmp(), fetchFn: fr.fn });
  fr.st.raw = "broken: [1\n";
  await assert.rejects(setup.apply("http://127.0.0.1:5000", frigate.camerasConfig({ cameras: [{ path: "g", mode: "live" }] }, "h")), /couldn't be read/);
  assert.equal(fr.st.saves.length, 0);
});

test("Frigate from the page: auto only after a confirm", async () => {
  const fr = fakeFrigate();
  const s = await serve({ fetchFn: fr.fn });
  s.ui.c.frigate = new frigate.FrigateSetup({ dir: tmp(), fetchFn: fr.fn });
  let r = await s.call("/api/frigate");
  assert.equal(r.body.found, true);
  assert.equal(r.body.rtsp_on, false, "RTSP off: it says to turn it on first");
  s.settings.set({ frigate: true });
  r = await s.call("/api/frigate");
  assert.equal(r.body.api, true);
  assert.match(r.body.yaml, /go2rtc:/);
  assert.deepEqual(r.body.cameras.map((c) => c.mode), ["replay", "replay", "replay", "replay"], "(keep-ready off: no camera is live for Frigate)");
  r = await s.call("/api/frigate/apply", { method: "POST", body: "{}" });
  assert.equal(r.status, 400);
  assert.equal(fr.st.saves.length, 0, "not without the tap");
  r = await s.call("/api/frigate/apply", { method: "POST", body: JSON.stringify({ confirm: true }) });
  assert.equal(r.status, 200);
  assert.equal(fr.st.saves.length, 1);
  await s.ui.close();
});

// ---- CompreFace ----

test("CompreFace: the admin login once makes an app and a recognition key; the login isn't kept", async () => {
  const seen = [];
  const fn = async (url, o = {}) => {
    const u = new URL(url);
    seen.push([u.pathname, o.headers && o.headers.Authorization]);
    const reply = (status, body) => ({ status, json: async () => body });
    if (u.pathname === "/admin/oauth/token") {
      assert.equal(o.headers.Authorization, "Basic Q29tbW9uQ2xpZW50SWQ6cGFzc3dvcmQ=");
      const f = new URLSearchParams(o.body);
      return f.get("password") === "right" && f.get("grant_type") === "password" ? reply(200, { access_token: "T" }) : reply(400, {});
    }
    if (u.pathname === "/admin/app") return reply(201, { id: "app-1", name: "EufyNest" });
    if (u.pathname === "/admin/app/app-1/model") {
      assert.deepEqual(JSON.parse(o.body), { name: "EufyNest", type: "RECOGNITION" });
      return reply(201, { id: "m-1", apiKey: "key-123", type: "RECOGNITION" });
    }
    if (u.pathname === "/api/v1/recognition/subjects") return reply(o.headers && o.headers["x-api-key"] === "key-123" ? 200 : 401, {});
    return reply(404, {});
  };
  await assert.rejects(compre.connect("http://cf:8000", "a@b", "wrong", { fetchFn: fn }), (e) => e.code === "login");
  assert.deepEqual(await compre.connect("http://cf:8000/", "a@b", "right", { fetchFn: fn }), { key: "key-123", url: "http://cf:8000" });
  assert.ok(seen.filter(([p]) => p === "/admin/app").every(([, a]) => a === "Bearer T"));

  const s = await serve({ fetchFn: fn });
  const r = await s.call("/api/compreface/connect", { method: "POST", body: JSON.stringify({ url: "http://cf:8000", email: "a@b", password: "right" }) });
  assert.equal(r.status, 200);
  const kept = fs.readFileSync(s.settings.file, "utf8");
  assert.ok(kept.includes("key-123") && !kept.includes("right") && !kept.includes("a@b"), "the key is kept, the login is not");
  assert.equal(s.settings.get().face_engines, "both", "both engines from now on");
  const bad = await s.call("/api/compreface/connect", { method: "POST", body: JSON.stringify({ url: "http://cf:8000", key: "nope" }) });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "key");
  await s.ui.close();
});

test("CompreFace found by its port", async () => {
  const d = await compre.detect({ fetchFn: async (url) => { if (url.includes(":8000/")) return { status: 401 }; throw new Error("no"); } });
  assert.deepEqual(d, { found: true, url: "http://127.0.0.1:8000" });
});

// ---- 0.13.0: "Who is it?", deleting clips ----

test("the visit's face picture is served for 'Who is it?'; a visit without one: 404", async () => {
  const s = await serve();
  let r = await fetch(`${s.base}/api/face/v-0001.jpg`);
  assert.equal(r.status, 200);
  r = await fetch(`${s.base}/api/face/v-0003.jpg`);
  assert.equal(r.status, 404);
  const { body } = await s.call("/api/state");
  assert.equal(body.visits.find((v) => v.id === "v-0001").teachable, true);
  assert.ok(!body.visits.find((v) => v.id === "v-0003").teachable, "no face: no buttons on the page either");
  await s.ui.close();
});

test("teach from the page goes to the integration, with 'new' for a name just added", async () => {
  const s = await serve();
  await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "teach", args: { visit: "v-0001", name: "Carl", new: true } }) });
  assert.deepEqual(s.api.actions.find((a) => a[0] === "teach"), ["teach", { visit: "v-0001", name: "Carl", new: true }]);
  await s.ui.close();
});

test("delete one visit's clip: its clip, picture and face crop go; other visits and the face prints stay", async () => {
  const s = await serve();
  const st = s.rt.store;
  const r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "delete_visit", args: { visit: "v-0001" } }) });
  assert.equal(r.status, 200);
  assert.ok(r.body.result.freed >= 2000);
  assert.ok(!fs.existsSync(st.file("c-0001")) && !fs.existsSync(st.file("v-0001", "jpg")) && !fs.existsSync(st.file("c-0001-face", "jpg")));
  assert.ok(fs.existsSync(st.file("c-0002")) && fs.existsSync(st.file("v-0002", "jpg")), "the other visits' clips stay");
  const v = r.body.state.visits.find((x) => x.id === "v-0001");
  assert.deepEqual(v.clips, []);
  assert.equal(v.deleted, true);
  assert.ok(fs.existsSync(path.join(path.dirname(st.dir), "faceprints.json")), "what was taught stays");
  await s.ui.close();
});

test("delete all clips: every clip and picture, the space freed told; face prints and camera pictures stay", async () => {
  const s = await serve();
  const st = s.rt.store;
  const r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "delete_all_clips", args: {} }) });
  assert.ok(r.body.result.freed >= 5000);
  assert.deepEqual(fs.readdirSync(st.dir), [], "nothing left in the clip store");
  assert.ok(r.body.state.visits.every((v) => !v.clips.length));
  assert.ok(fs.existsSync(path.join(path.dirname(st.dir), "faceprints.json")));
  assert.equal((await fetch(`${s.base}/api/snapshot/T8210AAAA0001.jpg`)).status, 200, "the cameras' last pictures aren't clips");
  await s.ui.close();
});

// ---- 0.14.0: each camera's own settings on the page ----

test("a camera's settings and details reach the page; changes go through the same set-property action", async () => {
  const s = await serve();
  let { body } = await s.call("/api/state");
  const cam = body.cameras.find((c) => c.name === "Have" || c.name === "Garden");
  assert.equal(cam.props.personName, "Anna");
  assert.equal(cam.props_meta.powerWorkingMode.states[1], "Optimal Surveillance");
  assert.equal(cam.temperature, 9);
  assert.equal(body.stations[0].commands.length, 2);
  s.bridge.emit("event", { sn: cam.sn, kind: "person", state: true, at: 1798000000000 });
  ({ body } = await s.call("/api/state"));
  assert.deepEqual(body.cameras.find((c) => c.sn === cam.sn).last_event, { kind: "person", at: 1798000000000 });
  let r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "set_property", args: { sn: cam.sn, name: "statusLed", value: true } }) });
  assert.equal(r.status, 200);
  assert.equal(r.body.state.cameras.find((c) => c.sn === cam.sn).props.statusLed, true);
  r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "station_command", args: { sn: "T8030AAAA0000", command: "reboot" } }) });
  assert.equal(r.status, 200);
  assert.deepEqual(s.bridge.sets, [[cam.sn, "statusLed", true], ["T8030AAAA0000", "reboot"]]);
  r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "set_property", args: { sn: "../x", name: "statusLed", value: true } }) });
  assert.equal(r.status, 400);
  await s.ui.close();
});

// ---- 0.15.0: a wrong name, several faces, the gallery ----

test("'Not Anna?': the visit's prints for Anna are taken back and the right name taught; the counts follow", async () => {
  const s = await serve();
  const r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "correct", args: { visit: "v-0002", from: "Anna", to: "Ida", face: 1 } }) });
  assert.equal(r.status, 200);
  assert.deepEqual(s.corrections, [["v-0002", "Anna", "Ida", 1]], "the chosen face");
  assert.equal(r.body.state.visits.find((v) => v.id === "v-0002").people[0].name, "Ida");
  assert.ok(s.api.actions.some((a) => a[0] === "corrected" && a[1].from === "Anna" && a[1].to === "Ida"));
  const r2 = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "correct", args: { visit: "v-0002", from: "Ida", to: null } }) });
  assert.equal(r2.body.state.visits.find((v) => v.id === "v-0002").people[0].name, null, "nobody: unknown");
  await s.ui.close();
});

test("several faces: each one's picture, and the count on the visit", async () => {
  const s = await serve();
  const { body } = await s.call("/api/state");
  assert.equal(body.visits.find((v) => v.id === "v-0001").faces, 2);
  assert.equal((await fetch(`${s.base}/api/face/v-0001.jpg?i=1`)).status, 200);
  await s.ui.close();
});

test("a person's learnt pictures: shown, and one can be deleted", async () => {
  const s = await serve();
  let { body } = await s.call("/api/state");
  assert.equal(body.people.gallery.Anna.length, 3);
  assert.equal((await fetch(`${s.base}/api/learnt/pA1aaaa.jpg`)).status, 200);
  const r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "delete_print", args: { name: "Anna", id: "pA1aaaa" } }) });
  assert.equal(r.status, 200);
  assert.equal(r.body.state.people.gallery.Anna.length, 2);
  await s.ui.close();
});

// ---- 0.16.0: the car-lookup key, face photos ----

test("the car-lookup key: tested by the integration, kept only when it works, never shown", async () => {
  const s = await serve();
  let r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "plate_key", args: { key: "wrong-key" } }) });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "bad_key");
  assert.equal(s.settings.get().motorapi_key, "", "a wrong key isn't kept");
  s.api.answers.test_plate_key = { ok: true, keyname: "motorapi_key" };
  r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "plate_key", args: { key: "good-key-123" } }) });
  assert.equal(r.status, 200);
  assert.equal(s.settings.get().motorapi_key, "good-key-123", "kept in the app's settings (synced to the integration)");
  assert.equal(r.body.state.settings.motorapi_key, "••••", "never sent back in clear");
  assert.ok(!JSON.stringify(r.body).includes("good-key-123"));
  assert.deepEqual(s.api.actions.filter((a) => a[0] === "test_plate_key").map((a) => a[1].key), ["wrong-key", "good-key-123"]);
  await s.ui.close();
});

test("face photos: one face taught at once; the photo itself is never kept", async () => {
  const s = await serve();
  s.rt.nextFaces = [120];
  const r = await fetch(`${s.base}/api/people/Anna/photo`, { method: "POST", body: Buffer.from("JPEGDATA"), headers: { "content-type": "image/jpeg" } });
  const body = await r.json();
  assert.equal(body.status, "taught");
  assert.deepEqual(s.photos, [["Anna", 120, true]]);
  assert.deepEqual(s.seenUploads, [true], "the photo was there while it was read");
  assert.deepEqual(fs.readdirSync(path.join(s.dir, "upload")), [], "and is gone now, crop too");
  assert.ok(s.api.actions.some((a) => a[0] === "corrected" && a[1].to === "Anna"), "the count follows");
  await s.ui.close();
});

test("face photos: several faces - tap one, only that one is taught; none or too small - said so; not a household name - refused", async () => {
  const s = await serve();
  s.rt.nextFaces = [150, 90, 20];
  let r = await (await fetch(`${s.base}/api/people/Ida/photo`, { method: "POST", body: Buffer.from("x") })).json();
  assert.equal(r.status, "choose");
  assert.equal(r.faces.length, 2, "the clear faces only");
  assert.match(r.faces[0], /^data:image\/jpeg;base64,/);
  const c = await (await fetch(`${s.base}/api/people/Ida/photo/choose`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: r.token, i: 1 }) })).json();
  assert.equal(c.status, "taught");
  assert.deepEqual(s.photos, [["Ida", 90, true]], "the tapped face");
  assert.deepEqual(fs.readdirSync(path.join(s.dir, "upload")), []);
  s.rt.nextFaces = [30];
  r = await (await fetch(`${s.base}/api/people/Ida/photo`, { method: "POST", body: Buffer.from("x") })).json();
  assert.equal(r.status, "none");
  const bad = await fetch(`${s.base}/api/people/Stranger/photo`, { method: "POST", body: Buffer.from("x") });
  assert.equal(bad.status, 400);
  const big = await fetch(`${s.base}/api/people/Ida/photo`, { method: "POST", body: Buffer.alloc(11 * 1024 * 1024) }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
  await s.ui.close();
});

test("the People cards get presence from the integration (home, last seen, where)", async () => {
  const s = await serve();
  const { body } = await s.call("/api/state");
  assert.equal(body.presence.Anna.home, true);
  assert.ok(body.presence.Anna.camera);
  assert.equal(body.presence.Bo.home, false);
  await s.ui.close();
});

test("a visit's car corrected: a saved car gets its name and the misread is remembered; a saved car's plate corrected via the integration", async () => {
  const s = await serve();
  s.visits.find((v) => v.id === "v-0003").cars = [{ plate: "AB12G45", conf: 0.6 }];
  s.api.mirror.cars = [{ plate: "AB12C45", name: "Familiebilen" }];
  let r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "visit_plate", args: { visit: "v-0003", index: 0, to: "ab 12 c45" } }) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.result, { saved: true, name: "Familiebilen" });
  assert.ok(s.api.actions.some((a) => a[0] === "plate_alias" && a[1].plate === "AB12C45" && a[1].alias === "AB12G45"));
  s.api.answers.correct_plate = { ok: false, conflict: true, name: "Mors bil", plate: "CD11111" };
  r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "correct_plate", args: { plate: "AB12C45", to: "CD11111" } }) });
  assert.equal(r.body.result.conflict, true, "asked first before a merge");
  await s.ui.close();
});

test("'Add person' on a visit without a face: the name goes on the visit, nothing is learnt", async () => {
  const s = await serve();
  const r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "add_name", args: { visit: "v-0002", name: "Ida" } }) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.state.visits.find((v) => v.id === "v-0002").people.map((p) => p.name), ["Anna", "Ida"]);
  assert.ok(!s.api.actions.some((a) => a[0] === "teach"), "nothing taught");
  await s.ui.close();
});

// ---- 0.18.0: the whole visit as one video ----

test("'Whole visit': the clips joined in time order once, kept with the clips, gone with the visit", async () => {
  const s = await serve();
  const st = s.rt.store;
  const v = s.visits.find((x) => x.id === "v-0001");
  v.clips = [{ id: "c-0001", sn: "B", start: 2000 }, { id: "c-0002", sn: "A", start: 1000 }];
  fs.writeFileSync(st.file("c-0002"), Buffer.alloc(100, 2));
  const made = [];
  s.ui.c.joinFn = async (files, out) => { made.push(files.map((f) => path.basename(f))); fs.writeFileSync(out, "JOINED"); };
  const [a, b] = await Promise.all([fetch(`${s.base}/api/visitclip/v-0001.mp4`), fetch(`${s.base}/api/visitclip/v-0001.mp4`)]);
  assert.equal(await a.text(), "JOINED");
  assert.equal(await b.text(), "JOINED");
  assert.deepEqual(made, [["c-0002.mp4", "c-0001.mp4"]], "made once, in time order");
  await fetch(`${s.base}/api/visitclip/v-0001.mp4`);
  assert.equal(made.length, 1, "kept: not made again");
  assert.ok(fs.existsSync(st.file("v-0001-all")));
  st.removeVisit("v-0001", ["c-0001", "c-0002"]);
  assert.ok(!fs.existsSync(st.file("v-0001-all")), "gone with the visit");
  await s.ui.close();
});

// ---- 0.19.0: add a car by hand ----

test("'Add car': plate and name go to the integration; the page has the car at once", async () => {
  const s = await serve();
  s.api.answers.add_car = { ok: true, plate: "AB12345", reason: "ok", make: "Tesla" };
  const r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "add_car", args: { plate: "ab 12 345", name: "Familiebilen" } }) });
  assert.equal(r.status, 200);
  assert.deepEqual(s.api.actions.find((a) => a[0] === "add_car"), ["add_car", { plate: "ab 12 345", name: "Familiebilen" }]);
  assert.equal(r.body.result.reason, "ok");
  assert.ok(r.body.state.cars.some((c) => c.plate === "AB12345" && c.name === "Familiebilen"));
  const bad = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "add_car", args: { plate: "AB", name: "" } }) });
  assert.notEqual(bad.status, 200, "no name: refused");
  await s.ui.close();
});

test("0.19.0: 'Hvilket dyr?' on the page names the visit's animal; the Dyr section lists it", async () => {
  const s = await serve();
  const { Animals } = require("../src/animals");
  s.rt.animals = new Animals({ store: s.rt.store, printer: async (_f, _b, out) => { fs.writeFileSync(out, "J"); return { print: Array(384).fill(1 / Math.sqrt(384)) }; } });
  s.rt.visits.animalsOf = (id) => s.rt.animals.of(id);
  await s.rt.animals.clip("v-0001", "c-0001", "/x.jpg", { box: [0, 0, 1, 1], species: "cat" });
  const r = await s.call("/api/action", { method: "POST", body: JSON.stringify({ action: "teach_animal", args: { visit: "v-0001", i: 0, name: "Felix", kind: "cat" } }) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.state.animals.map((a) => [a.name, a.kind]), [["Felix", "cat"]]);
  const pic = await fetch(`${s.base}/api/animal/v-0001.jpg?i=0`);
  assert.equal(pic.status, 200);
  await s.ui.close();
});

test("animal photos: the animal in it is learnt under the name; the photo itself is never kept", async () => {
  const s = await serve({ rich: true });
  const taught = [];
  s.rt.animals.teachPhoto = (name, kind, print, crop) => { taught.push([name, kind, print.length, fs.existsSync(crop)]); return true; };
  s.rt.detector.detect = async (file, o) => (fs.existsSync(file) && o.pet ? { labels: { animal: { box: [0.1, 0.1, 0.9, 0.9], species: "dog" } } } : { labels: {} });
  s.rt.detector.animalPrint = async (file, box, crop) => { fs.writeFileSync(crop, "crop"); return { print: [0.1, 0.2] }; };
  const r = await fetch(`${s.base}/api/animals/Rex/photo?kind=dog`, { method: "POST", body: Buffer.from("JPEGDATA"), headers: { "content-type": "image/jpeg" } });
  assert.equal((await r.json()).status, "taught");
  assert.deepEqual(taught, [["Rex", "dog", 2, true]]);
  assert.deepEqual(fs.readdirSync(path.join(s.dir, "upload")), [], "photo and crop gone");
  s.rt.detector.detect = async () => ({ labels: {} });
  const n = await fetch(`${s.base}/api/animals/Rex/photo`, { method: "POST", body: Buffer.from("X"), headers: { "content-type": "image/jpeg" } });
  assert.equal((await n.json()).status, "none", "no animal: said so");
  await s.ui.close();
});
