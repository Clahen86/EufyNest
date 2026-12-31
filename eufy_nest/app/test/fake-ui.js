"use strict";
// A made-up house for the add-on's page: four cameras, a few visits, two people, a car - for tests and screenshots only.
const fs = require("node:fs");
const path = require("node:path");
const { Ui } = require("../src/ui");
const { Settings } = require("../src/settings");
const { Status } = require("../src/status");
const { FrigateSetup } = require("../src/frigate_setup");

const H = 3600e3;

function scene(kind, hue) {
  // a drawn picture instead of a camera's (no real pictures anywhere)
  const sky = kind === "night" ? ["#0d1626", "#22324d"] : [`hsl(${hue},55%,72%)`, `hsl(${hue},45%,88%)`];
  const ground = kind === "night" ? "#1d2a1f" : "#6f8f4e";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">
<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky[0]}"/><stop offset="1" stop-color="${sky[1]}"/></linearGradient></defs>
<rect width="640" height="400" fill="url(#s)"/><rect y="260" width="640" height="140" fill="${ground}"/>
<polygon points="360,140 470,80 580,140" fill="#7a4b3a"/><rect x="375" y="140" width="190" height="125" fill="#d9cfc0"/>
<rect x="450" y="190" width="40" height="75" fill="#5a3d2b"/><rect x="390" y="160" width="40" height="32" fill="#9fc3e0"/>
<ellipse cx="140" cy="250" rx="70" ry="90" fill="${kind === "night" ? "#18301c" : "#3f6b3a"}"/><rect x="134" y="250" width="12" height="50" fill="#4b3526"/>
${kind === "person" ? '<circle cx="290" cy="215" r="14" fill="#e0b48f"/><rect x="274" y="230" width="32" height="55" rx="10" fill="#33507a"/>' : ""}
${kind === "car" ? '<rect x="200" y="255" width="150" height="40" rx="12" fill="#b0302a"/><rect x="225" y="235" width="90" height="28" rx="8" fill="#c94a40"/><circle cx="230" cy="297" r="12" fill="#222"/><circle cx="320" cy="297" r="12" fill="#222"/>' : ""}
${kind === "animal" ? '<ellipse cx="300" cy="290" rx="30" ry="14" fill="#8a6a4a"/><circle cx="330" cy="280" r="10" fill="#8a6a4a"/>' : ""}
</svg>`;
}

/** A drawn placeholder face (no real faces anywhere) - for the learnt-faces gallery and the avatars. */
function cartoonFace(skin, hair, shirt) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" fill="#cfd8e3"/>
<rect x="20" y="70" width="56" height="30" rx="20" fill="${shirt}"/><circle cx="48" cy="44" r="22" fill="${skin}"/>
<path d="M26 40 Q30 18 48 18 Q68 18 70 40 Q62 28 48 28 Q34 28 26 40Z" fill="${hair}"/>
<circle cx="40" cy="45" r="2.5" fill="#333"/><circle cx="56" cy="45" r="2.5" fill="#333"/><path d="M41 54 Q48 59 55 54" stroke="#a0524b" stroke-width="2.5" fill="none" stroke-linecap="round"/></svg>`;
}

function make(opts = {}) {
  const { dir, now = Date.now(), fetchFn, guideDone = true, cameras } = opts;
  fs.mkdirSync(path.join(dir, "store"), { recursive: true });
  const en = opts.lang === "en";
  const cams = cameras || [
    { sn: "T8210AAAA0001", name: en ? "Front door" : "Fordør", model: "T8210", doorbell: true, power: "battery", battery: 82, wifiSignalLevel: 3, chargingStatus: 0, hue: 205 },
    { sn: "T8160AAAA0002", name: en ? "Driveway" : "Indkørsel", model: "T8160", power: "battery", battery: 64, powerSource: 1, wifiSignalLevel: 2, hue: 195 },
    { sn: "T8600AAAA0003", name: en ? "Garden" : "Have", model: "T8600", power: "battery", battery: 14, wifiSignalLevel: 1, hue: 215 },
    { sn: "T8400AAAA0004", name: "Garage", model: "T8400", power: "mains", wifiSignalLevel: 4, hue: 200 },
  ];
  fs.mkdirSync(path.join(dir, "snaps"), { recursive: true });
  for (const c of cams) fs.writeFileSync(path.join(dir, "snaps", `snap-${c.sn}.svg`), scene("day", c.hue));
  const pic = (id, kind) => fs.writeFileSync(path.join(dir, "store", `${id}.jpg`), scene(kind, 205));
  const visits = [
    { id: "v-0001", start: now - 0.2 * H, cameras: [cams[1], cams[0]], kinds: ["motion", "person", "ring"], rang: true, labels: ["person"],
      people: [{ name: null }], picture_ready: true, kind: "person", teachable: true, clips: [{ id: "c-0001", sn: cams[0].sn }] },
    { id: "v-0002", start: now - 1.5 * H, cameras: [cams[0]], kinds: ["person"], labels: ["person"], people: [{ name: "Anna" }], picture_ready: true, kind: "person",
      clips: [{ id: "c-0002", sn: cams[0].sn }] },
    { id: "v-0003", start: now - 3 * H, cameras: [cams[1]], kinds: ["motion"], labels: ["car"], cars: [{ plate: "AB12345", name: en ? "Family car" : "Familiebilen" }], picture_ready: true, kind: "car" },
    { id: "v-0004", start: now - 20 * H, cameras: [cams[2]], kinds: ["motion"], labels: ["animal"], picture_ready: true, kind: "night" },
    { id: "v-0005", start: now - 26 * H, cameras: [cams[2], cams[1]], kinds: ["person"], labels: ["person"], people: [{ name: en ? "Ben" : "Bo", maybe: true }], picture_ready: true, kind: "person" },
    // (screenshots: a fuller house - two cameras' clips on one visit, two people, older days)
    ...(opts.rich ? [
      { id: "v-0006", start: now - 50 * H, cameras: [cams[1], cams[0]], kinds: ["person"], labels: ["person"], people: [{ name: "Anna" }, { name: en ? "Ben" : "Bo" }],
        picture_ready: true, kind: "person", clips: [{ id: "c-0006", sn: cams[1].sn }, { id: "c-0007", sn: cams[0].sn }] },
      { id: "v-0007", start: now - 52 * H, cameras: [cams[0]], kinds: ["person", "ring"], rang: true, labels: ["person"], people: [{ name: null }], picture_ready: true, kind: "person",
        teachable: true, clips: [{ id: "c-0008", sn: cams[0].sn }] },
      { id: "v-0009", start: now - 4 * H, cameras: [cams[0]], kinds: ["package_delivered", "person"], labels: ["person"], people: [{ name: null }], picture_ready: true, kind: "person" },
      { id: "v-0008", start: now - 75 * H, cameras: [cams[1]], kinds: ["motion"], labels: ["car"], cars: [{ plate: null, colour: "white" }], picture_ready: true, kind: "car" },
    ] : []),
  ].map((v) => { pic(v.id, v.kind); return { clips: [], cars: [], ...v, cameras: v.cameras.map((c) => ({ sn: c.sn, name: c.name })) }; });
  if (opts.rich) visits[0].clips.push({ id: "c-0009", sn: cams[1].sn });
  if (opts.rich) {
    // 0.19.0: a cat on the garden camera, the family car driven away by Bo, a clothes guess
    visits.find((v) => v.id === "v-0003").drove = { plate: "AB12345", names: [en ? "Ben" : "Bo"], maybe: false, at: now - 3 * H };
    // 0.20.0: Eufy named Bo, but not which of the two faces
    visits.find((v) => v.id === "v-0001").people = [{ name: en ? "Ben" : "Bo", source: "eufy", open: true }, { name: null }];
    visits.find((v) => v.id === "v-0005").people = [{ name: en ? "Ben" : "Bo", maybe: true, source: "hints", why: ["clothes", "height"] }];
    const pet = { id: "v-0010", start: now - 5 * H, cameras: [{ sn: cams[2].sn, name: cams[2].name }], kinds: ["motion"], labels: ["animal"], picture_ready: true,
                  clips: [], cars: [], animals: [{ name: null, kind: "cat", maybe: false }] };
    pic(pet.id, "car");
    visits.splice(3, 0, pet);
    const pet2 = { ...pet, id: "v-0011", start: now - 28 * H, animals: [{ name: "Felix", kind: "cat", maybe: false }] };
    pic(pet2.id, "car");
    visits.splice(5, 0, pet2);
    fs.writeFileSync(path.join(dir, "store", "pet.jpg"), scene("car", 120));
  }
  const devices = new Map(cams.map((c) => [c.sn, c]));
  // Eufy's own settings for these made-up models (what the add-on gets from eufy-security-client)
  const META = {
    personName: { type: "string", writeable: false }, batteryTemperature: { type: "number", writeable: false, unit: "°C" },
    lastChargingDays: { type: "number", writeable: false },
    motionDetection: { type: "boolean", writeable: true }, statusLed: { type: "boolean", writeable: true },
    autoNightvision: { type: "boolean", writeable: true }, audioRecording: { type: "boolean", writeable: true },
    powerWorkingMode: { type: "number", writeable: true, states: { 0: en ? "Optimal Battery Life" : "Optimal Battery Life", 1: "Optimal Surveillance", 2: "Custom Recording" } },
    videoRecordingQuality: { type: "number", writeable: true, states: { 1: "2K", 2: "1080p" } },
    speakerVolume: { type: "number", writeable: true, min: 0, max: 100 },
    recordingClipLength: { type: "number", writeable: true, min: 5, max: 120 },
  };
  const PROPS = { personName: "Anna", batteryTemperature: 9, lastChargingDays: 12, motionDetection: true, statusLed: false, autoNightvision: true,
                  audioRecording: true, powerWorkingMode: 0, videoRecordingQuality: 1, speakerVolume: 60, recordingClipLength: 30 };
  const camProps = new Map(cams.map((c) => [c.sn, { ...PROPS }]));
  const stationProps = { alarmVolume: 12 };
  const sets = [];
  const { EventEmitter } = require("node:events");
  const bridge = Object.assign(new EventEmitter(), {
    devices, auth: null, sets,
    device: (sn) => { const c = devices.get(sn); return c && { ...c, camera: true, snapshot_at: now - 0.4 * H, state: 1, batteryTemperature: 9, wifiRssi: -61,
                                                                 props: camProps.get(sn), props_meta: c.power === "mains" ? { motionDetection: META.motionDetection, statusLed: META.statusLed } : META }; },
    state: () => ({ connected: true, auth: bridge.auth, stations: [{ sn: "T8030AAAA0000", name: "HomeBase", model: "T8030", props: stationProps,
                                                                     props_meta: { alarmVolume: { type: "number", writeable: true, min: 0, max: 26 } },
                                                                     commands: ["stationReboot", "stationTriggerAlarmSound"] }] }),
    setProperty: async (sn, name, value) => { sets.push([sn, name, value]); if (camProps.has(sn)) camProps.get(sn)[name] = value; else stationProps[name] = value; },
    stationCommand: async (sn, command) => { sets.push([sn, command]); },
    snapshotFile: (sn) => path.join(dir, "snaps", `snap-${sn}.svg`),
    login: async () => { bridge.auth = null; },
    // the doorbell's own quick responses (0.19.0)
    _voices: new Map([["T8210AAAA0001", { at: now, list: en ? [{ id: 1, name: "Leave it at the door" }, { id: 2, name: "Coming now" }, { id: 3, name: "Nobody home" }, { id: 4, name: "Thank you" }]
                                                             : [{ id: 1, name: "Læg pakken ved døren" }, { id: 2, name: "Vi kommer nu" }, { id: 3, name: "Ingen hjemme" }, { id: 4, name: "Tak" }] }]]),
    voices: async () => [],
  });
  const settings = new Settings(dir, {});
  if (guideDone) settings.set({ guide_done: true, clips: true, detect: true, faces: true, plates: true, household: en ? ["Anna", "Ben", "Ida"] : ["Anna", "Bo", "Ida"], notify: ["mobile_app_annas_telefon"] });
  const { ClipStore } = require("../src/clips");
  const store = new ClipStore(path.join(dir, "store"), { maxMb: 500 });
  fs.writeFileSync(store.file("c-0001"), Buffer.alloc(2000, 1));
  fs.writeFileSync(store.file("c-0002"), Buffer.alloc(3000, 1));
  fs.writeFileSync(store.file("c-0001-face", "jpg"), scene("person", 30));
  fs.writeFileSync(path.join(dir, "faceprints.json"), JSON.stringify({ people: { Anna: [[0.1]] } }));
  const bytes = store.bytes.bind(store);
  store.bytes = () => bytes() + (opts.bigStore ? 184e6 : 0);
  const live = { always: new Set(["T8400AAAA0004"]), maxSeconds: 120, allow() {}, async open() { throw new Error("no camera here"); }, shouldKeep: () => false };
  const rt = {
    live, store,
    visits: { list: () => visits, raw: (id) => visits.find((v) => v.id === id) || null,
              people: (id, people) => { const v = visits.find((x) => x.id === id); if (v) v.people = people; },
              setCarPlate: (id, i, plate, name) => { const v = visits.find((x) => x.id === id); if (!v || !v.cars[i]) return false; v.cars[i] = { ...v.cars[i], plate, name }; return true; },
              clipsDeleted: (id) => { for (const v of visits) if (!id || v.id === id) { v.clips = []; v.picture_ready = false; v.teachable = false; v.deleted = true; } } },
    capabilities: () => ({ clips: true, detect: true, face_builtin: true, face_crops: true, plates: true, rtsp: settings.get().frigate }),
    watchdog: { all: () => ({ T8030AAAA0000: { state: "ok" } }) },
    recognition: () => require("../src/recognition").effective(settings.get(), "normal"),
    pipeline: {},
    faces: {
      bank: {
        names: () => ({ Anna: 6, Bo: 2 }), rename() {},
        gallery: (n) => (gallery[n] || []).map((g) => ({ ...g, picture: true })),
        thumb: (id) => path.join(dir, "faces", `${id}.svg`),
        removeId: (n, id) => { const g = gallery[n] || []; const i = g.findIndex((x) => x.id === id); if (i < 0) return false; g.splice(i, 1); return true; },
        removeFrom: () => 1,
      },
      forget() {}, byVisit: new Map([["v-0001", { crops: ["c-0001-face"] }]]),
      // the first visit had two faces (two people at the door)
      facesOf: (id) => (id === "v-0001" ? [{ i: 0, crop: "c-0001-face" }, { i: 1, crop: "c-0001-face" }] : []),
      correct: async (vid, from, to, o) => { corrections.push([vid, from, to, o.faceIndex]); return { removed: 1, taught: to ? { subject: to } : null }; },
      teachable: () => true,
      teachPhoto: async (name, face) => { photos.push([name, face.size, fs.existsSync(face.crop)]); return { subject: name, builtin: true }; },
    },
    dataDir: dir,
    animals: opts.rich ? {
      list: () => [{ name: "Felix", kind: "cat", pictures: 3, thumbs: ["aaaaaaaaaaaa"] }],
      of: (id) => ((visits.find((v) => v.id === id) || {}).animals || []),
      cropFile: () => path.join(dir, "store", "pet.jpg"), thumb: () => path.join(dir, "store", "pet.jpg"),
      teach: () => true, correct: () => true,
    } : null,
    // (tests set nextFaces: what the built-in engine finds in an uploaded photo)
    detector: { reidMs: opts.rich ? 640 : null, facesInImage: async (file, cropPath) => {
      seenUploads.push(fs.existsSync(file));
      if (rt.nextFaces === null) return null;
      return (rt.nextFaces || []).map((size, i) => { const c = cropPath(i); fs.writeFileSync(c, "crop"); return { print: [0.1], size, crop: c }; });
    } },
    get rtsp() { return settings.get().frigate ? { paths: Object.fromEntries(cams.map((c) => [c.sn, c.name.toLowerCase().replace(/ø/g, "oe")])), creds: { read: { user: "frigate", pass: "x" } }, port: 8554 } : null; },
  };
  // the boundary line (Grænse): real, kept in the test's folder - in screenshots a line on the drive and a week of walks
  const { Boundaries } = require("../src/boundary");
  rt.boundaries = new Boundaries({ dataDir: dir, now: () => now, model: (sn) => (devices.get(sn) || {}).model });
  if (opts.rich) {
    const drive = cams[1].sn;
    rt.boundaries.set(drive, { points: [[0.12, 0.8], [0.5, 0.7], [0.9, 0.76]], out: -1, ptz: false });
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let k = 0; k < 26; k++) {
      const out = k % 3 !== 0, x0 = 0.25 + rnd() * 0.5, x1 = x0 + (rnd() - 0.5) * 0.3, n = 6;
      const feet = Array.from({ length: n }, (_v, i) => { const f = i / (n - 1), y = out ? 0.95 - f * 0.45 : 0.5 + f * 0.45; return [Math.round((x0 + (x1 - x0) * f + (rnd() - 0.5) * 0.02) * 1e3) / 1e3, Math.round(y * 1e3) / 1e3]; });
      rt.boundaries.log.push({ sn: drive, clip: `c-w${k}`, k: 0, visit: null, at: now - (k * 6 + 1) * H, t: feet.map((_f, i) => i), feet });
    }
    rt.boundaries.log.push({ sn: drive, clip: "c-far", k: 0, visit: null, at: now - 30 * H, t: [0, 1, 2], feet: [[0.6, 0.2], [0.65, 0.25], [0.7, 0.3]] });
    // Grænser 2.0: a few more lines (an alert at the door, a count on the drive, a car line) and names on the walks
    rt.boundaries.create({ sn: cams[0].sn, kind: "alert", name: en ? "Front door" : "Hoveddøren", points: [[0.2, 0.62], [0.8, 0.6]], out: 1, night_only: true });
    const cnt = rt.boundaries.create({ sn: drive, kind: "count", name: en ? "Path" : "Stien", points: [[0.3, 0.45], [0.75, 0.42]], out: -1 });
    rt.boundaries.s.counts[cnt.id] = { day: require("../src/lines").dayOf(now), in: 4, out: 6, last: { dir: "out", at: now - 600e3 } };
    rt.boundaries.create({ sn: drive, kind: "car", name: en ? "Drive" : "Indkørslen", points: [[0.1, 0.9], [0.95, 0.88]], out: -1, enabled: false });
    for (let k = 0; k < 5; k++) {
      const feet = Array.from({ length: 5 }, (_v, i) => [0.5 + i * 0.02, (k % 2 ? 0.6 + i * 0.09 : 0.98 - i * 0.09)].map((v) => Math.round(v * 1e3) / 1e3));
      rt.boundaries.log.push({ sn: drive, clip: `c-car${k}`, k: "c0", car: true, visit: null, at: now - (k * 20 + 3) * H, t: feet.map((_f, i) => i), feet });
    }
    const who = en ? ["Anna", "Ben", "Anna", "Cy"] : ["Anna", "Bo", "Anna", "Cy"], paths0 = rt.boundaries.paths.bind(rt.boundaries);
    rt.boundaries.paths = (sn, o = {}) => paths0(sn, o).map((p, i) => (o.cars ? p : { ...p, name: p.name || (i % 5 === 4 ? null : who[i % 4]) }));
    const v1 = visits.find((v) => v.id === "v-0006");
    v1.person_tracks = [{ sn: drive, clip: "c-0006", name: "Anna", first: v1.start, last: v1.start + 5000, crossed: { dir: "out", at: v1.start + 4000 },
                          feet: [[0.56, 0.93], [0.55, 0.86], [0.52, 0.77], [0.5, 0.68], [0.47, 0.6], [0.45, 0.52]] }];
  }
  const actions = [];
  const corrections = [];
  const photos = [];
  const seenUploads = [];
  const gallery = { Anna: [{ id: "pA1aaaa", visit: "v-0002", at: now - 2 * H }, { id: "pA2bbbb", visit: "v-0005", at: now - 26 * H }, { id: "pA3cccc", visit: null, at: now - 50 * H }],
                    [en ? "Ben" : "Bo"]: [{ id: "pB1dddd", visit: "v-0005", at: now - 26 * H }] };
  fs.mkdirSync(path.join(dir, "faces"), { recursive: true });
  for (const [id, f] of [["pA1aaaa", ["#f1c7a5", "#6b3e26", "#c2185b"]], ["pA2bbbb", ["#f1c7a5", "#6b3e26", "#1565c0"]], ["pA3cccc", ["#f1c7a5", "#6b3e26", "#2e7d32"]],
                          ["pB1dddd", ["#d9a27a", "#222", "#455a64"]]]) fs.writeFileSync(path.join(dir, "faces", `${id}.svg`), cartoonFace(...f));
  const api = {
    mirror: { at: now, language: en ? "en" : "da", country: "DK", frigate: false, host: "homeassistant.local",
              phones: [{ service: "mobile_app_annas_telefon", name: en ? "Anna's phone" : "Annas telefon" }, { service: "mobile_app_bos_telefon", name: en ? "Ben's phone" : "Bos telefon" }],
              cars: [{ plate: "AB12345", name: en ? "Family car" : "Familiebilen", make: "Volkswagen", model: "ID.3", colour: en ? "Grey" : "Grå", year: 2022,
                       variant: "Pro Performance", fuel_type: en ? "Electric" : "El", power_kw: 150, hp: 204, first_registration: "2022-03-14", body: "Hatchback",
                       doors: 5, seats: 5, own_weight: 1772, total_weight: 2260, coupling: false, next_inspection: new Date(now + 40 * 864e5).toISOString().slice(0, 10),
                       drives: opts.rich ? [{ names: ["Anna"], maybe: false, at: new Date(now - 26 * H).toISOString() }, { names: [en ? "Ben" : "Bo"], maybe: false, at: new Date(now - 3 * H).toISOString() }] : [] }],
              post: opts.rich ? (en ? "The post usually comes between 11 and 12" : "Posten kommer nok mellem 11 og 12") : null,
              taught: { Anna: { total: 6, night: 1 }, [en ? "Ben" : "Bo"]: { total: 2, night: 0 } },
              presence: { Anna: { home: true, when: new Date(now - 0.3 * H).toISOString(), camera: en ? "Front door" : "Fordør",
                                  changes: [{ home: false, when: new Date(now - 6 * H).toISOString(), camera: en ? "Driveway" : "Indkørsel" },
                                            { home: true, when: new Date(now - 1.5 * H - 60e3).toISOString(), camera: en ? "Front door" : "Fordør" }] }, [en ? "Ben" : "Bo"]: { home: false } } },
    actions,
    answers: {},  // (tests: what the integration answers per action)
    async uiAction(action, args) { actions.push([action, args]); return api.answers[action] || {}; },
    settingsChanged() { actions.push(["settings_changed"]); },
  };
  const status = new Status({ dir, store });
  status.problem("clip_missing", { sn: cams[2].sn });
  status.problems[0].at = now - 5 * H;
  const ui = new Ui({ bridge, rt, settings, api, status, version: "0.12.0", fetchFn: fetchFn || (async () => { throw new Error("nothing there"); }),
                      frigate: new FrigateSetup({ dir, fetchFn: fetchFn || fetch }), allowAll: true });
  // (the fake's pictures are drawings: served as SVG)
  const orig = ui._file.bind(ui);
  ui._file = (req, res, f, type) => orig(req, res, f, f && f.endsWith(".svg") || (f && f.endsWith(".jpg")) ? "image/svg+xml" : type);
  return { ui, settings, api, bridge, rt, status, cams, visits, corrections, gallery, photos, seenUploads, dir };
}

module.exports = { make, scene };
