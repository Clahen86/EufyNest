"use strict";
/** EufyNest add-on: Eufy's client, the watchdog that keeps it alive, and the API for Home Assistant. */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Bridge } = require("./bridge");
const { Watchdog } = require("./watchdog");
const { Live } = require("./live");
const { Api } = require("./api");
const { Visits } = require("./visits");
const { ClipQueue, ClipStore } = require("./clips");
const { ClipFetcher, ClipMethods } = require("./fetch");
const { Pipeline } = require("./pipeline");
const { Detector } = require("./detect");
const { Faces } = require("./faces");
const { FaceBank } = require("./facebank");
const { Rtsp } = require("./rtsp");

const DATA = process.env.DATA_DIR || "/data";
const PORT = Number(process.env.PORT || 8765);
const VERSION = process.env.BUILD_VERSION || "dev";

function options() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, "options.json"), "utf8")); } catch (_e) { return {}; }
}

/** The integration's key: made once, kept in the add-on's own folder, handed over by Supervisor discovery. */
function token() {
  const f = path.join(DATA, "api_token");
  try { const t = fs.readFileSync(f, "utf8").trim(); if (t.length >= 32) return t; } catch (_e) { /* first start */ }
  const t = crypto.randomBytes(24).toString("hex");
  fs.writeFileSync(f, t, { mode: 0o600 });
  return t;
}

async function announce(tok) {
  const sup = process.env.SUPERVISOR_TOKEN;
  // only the add-on itself (set in its Dockerfile) - never a test run on a machine that happens to have a Supervisor token
  if (!sup || process.env.EUFY_NEST_ADDON !== "1") return;
  try {
    const r = await fetch("http://supervisor/discovery", {
      method: "POST", headers: { Authorization: `Bearer ${sup}`, "content-type": "application/json" },
      // host network: Home Assistant reaches the add-on on the same machine
      body: JSON.stringify({ service: "eufy_nest", config: { host: "127.0.0.1", port: PORT, token: tok } }),
    });
    if (r.status >= 400) console.log(`discovery not accepted (${r.status})`);
  } catch (e) {
    console.log(`discovery failed: ${e.message}`);
  }
}

async function main() {
  const o = options();
  const tok = token();
  const stationIPs = {};
  for (const s of o.station_ips || []) if (s && s.serial && s.ip) stationIPs[s.serial] = s.ip;
  const bridge = new Bridge({
    username: o.username, password: o.password, country: o.country, dataDir: DATA, trustedDeviceName: o.device_name,
    stationIPs: Object.keys(stationIPs).length ? stationIPs : undefined, liveMaxSeconds: o.live_max_seconds || 120,
  }, async (config, log) => {
    const { EufySecurity } = require("eufy-security-client");
    return EufySecurity.initialize(config, log);
  });
  const watchdog = new Watchdog(bridge, { probeMs: Math.max(5, o.check_minutes || 10) * 60e3 }).attach(bridge);
  bridge.on("error", (e) => console.log(`eufy: ${(e && e.message) || e}`));
  watchdog.on("status", (sn, st) => console.log(`station ${sn.slice(-4)}: ${st.state}${st.problem ? ` (${st.problem})` : ""}`));
  const live = new Live(bridge, { maxSeconds: o.live_max_seconds || 120, keepReady: !!o.keep_ready });
  bridge.on("device", () => live.keepUpdate());  // (what a camera runs on can arrive after Home Assistant set the switch)
  // Visits always (cheap: a few numbers per event); clips only when turned on - basic mode is just the cameras
  const visits = new Visits({ gapMs: (o.visit_gap_seconds || 90) * 1000, info: (sn) => bridge.device(sn) });
  const store = new ClipStore(path.join(DATA, "clips"), { hours: o.clip_hours ?? 24, maxMb: o.clip_max_mb || 500 });
  const methods = new ClipMethods(DATA);  // which way finds each station's clips (database / Eufy's event list), learnt
  const queue = o.clips ? new ClipQueue(new ClipFetcher(bridge, live, { methods }), store) : null;
  if (queue) {
    queue.on("clip", (c) => console.log(`clip ${c.id}: ${Math.round(c.bytes / 1024)} kB, ${c.seconds} s`));
    queue.on("missing", (j) => console.log(`no clip on the HomeBase for a camera ending ${j.sn.slice(-4)}`));
    queue.on("failed", (j, e) => console.log(`clip ${j.sn.slice(-4)} failed: ${e && e.message}`));
  }
  // detection needs the clips: it runs on them, after the event (off by default)
  const detector = o.detect && queue ? new Detector({ model: process.env.MODEL || "/app/model/ssd_mobilenet_v1_12.onnx" }) : null;
  if (o.detect && !queue) console.log("Detection needs \"Fetch clips\" on - it runs on the clips");
  // faces ride on the detection (they crop its person frames); Eufy's own names need nothing more. On only from Home
  // Assistant (set_faces), per camera
  // the built-in face engine rides on the detection's worker (YuNet + SFace); its prints of taught people live in /data
  const faces = new Faces({ store, printer: detector ? (f) => detector.faceprint(f) : null, bank: new FaceBank(DATA) });
  const pipeline = new Pipeline({ bridge, visits, queue, store, detector, faces });
  // Frigate (off by default): an RTSP server for it - mains cameras live (kept ready), battery/solar clips played in
  const rtsp = o.frigate ? new Rtsp({ dir: DATA }) : null;
  if (rtsp) {
    const cams = () => [...bridge.devices.keys()].map((sn) => bridge.device(sn)).filter((d) => d && d.camera).map((d) => ({
      sn: d.sn, name: d.name, pull: d.power === "mains" && live.shouldKeep(d.sn) && d.rtsp_url ? d.rtsp_url : null }));
    let last = "";
    const refresh = () => {
      const c = cams();
      const key = JSON.stringify(c);
      if (key === last) return;
      last = key;
      rtsp.setCameras(c);
      rtsp.start();
    };
    bridge.on("device", refresh);
    live.keepSink = (sn) => { const d = bridge.device(sn); return d && !d.rtsp_url ? rtsp.pushSink(sn) : null; };
    if (queue) queue.on("clip", (c) => {
      // a battery/solar camera's clip, played once into its path - never a live stream for those
      const d = bridge.device(c.sn);
      if (d && !(d.power === "mains" && live.shouldKeep(c.sn))) rtsp.replay(c.sn, store.file(c.id));
    });
    if (rtsp.creds.fresh) console.log(`Frigate: RTSP on port 8554, user ${rtsp.creds.read.user}, password ${rtsp.creds.read.pass} (shown once - also in Home Assistant: eufy_nest.frigate_config)`);
    setTimeout(refresh, 5e3).unref();
  }
  store.prune();
  setInterval(() => store.prune(), 3600e3).unref();
  const api = new Api({ bridge, live, watchdog, token: tok, version: VERSION, liveMax: o.live_max_seconds || 120, visits, store, queue, detector, faces, pipeline, methods, rtsp });
  await api.listen(PORT);
  console.log(`EufyNest ${VERSION} on port ${PORT}`);
  await announce(tok);
  if (!o.username || !o.password) {
    console.log("Fill in the Eufy account under the add-on's Configuration, then restart it.");
  } else {
    await bridge.start();
    watchdog.start();
  }
  const bye = async () => {
    live.stopAll(); watchdog.stop(); pipeline.stop(); if (rtsp) rtsp.stop(); if (detector) detector.stop(); visits.stop(); if (queue) queue.stop(); bridge.close(); await api.close(); process.exit(0);
  };
  process.on("SIGTERM", bye);
  process.on("SIGINT", bye);
}

main().catch((e) => { console.error(e); process.exit(1); });
