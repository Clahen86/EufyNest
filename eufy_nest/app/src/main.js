"use strict";
/** EufyNest add-on: Eufy's client, the watchdog that keeps it alive, and the API for Home Assistant. */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Bridge } = require("./bridge");
const { Api } = require("./api");
const { Runtime } = require("./runtime");
const { Settings } = require("./settings");
const { install } = require("./installer");
const { Ui } = require("./ui");
const { Status } = require("./status");
const { FrigateSetup } = require("./frigate_setup");

const UI_PORT = Number(process.env.UI_PORT || 8099);  // Supervisor ingress (Home Assistant's sidebar) - outside the add-on only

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

async function notify(title, message, id) {
  const sup = process.env.SUPERVISOR_TOKEN;
  if (!sup || process.env.EUFY_NEST_ADDON !== "1") return;
  try {
    await fetch("http://supervisor/core/api/services/persistent_notification/create", {
      method: "POST", headers: { Authorization: `Bearer ${sup}`, "content-type": "application/json" },
      body: JSON.stringify({ title, message, notification_id: id }),
    });
  } catch (e) {
    console.log(`notification failed: ${e.message}`);
  }
}

/** The integration bundled in the image, put into Home Assistant when it's missing (or our own copy is older). */
async function installIntegration(o) {
  if (o.install_integration === false || process.env.EUFY_NEST_ADDON !== "1") return;
  try {
    const r = install("/app/integration", "/homeassistant/custom_components/eufy_nest", VERSION);
    if (r === "installed" || r === "updated") {
      console.log(`EufyNest integration ${r} in Home Assistant (${VERSION}) - restart Home Assistant to use it`);
      await notify("EufyNest", "Genstart Home Assistant for at bruge den nye EufyNest. (Restart Home Assistant to use the new EufyNest.)",
        "eufy_nest_installed");
    } else if (r === "foreign") {
      console.log("EufyNest integration installed by HACS or by hand: left as it is");
    }
  } catch (e) {
    console.log(`couldn't install the integration: ${e.message}`);
  }
}

/** Home Assistant's time zone (Supervisor's /info): the HomeBase writes its clip times in it. */
async function haZone() {
  const sup = process.env.SUPERVISOR_TOKEN;
  if (!sup) return null;
  try {
    const r = await fetch("http://supervisor/info", { headers: { Authorization: `Bearer ${sup}` } });
    return ((await r.json()).data || {}).timezone || null;
  } catch (_e) {
    return null;
  }
}

/** The add-on's own slug (the integration's "Open EufyNest" link: /hassio/ingress/<slug>) and the port Supervisor gave its page. */
async function selfInfo() {
  const sup = process.env.SUPERVISOR_TOKEN;
  if (!sup || process.env.EUFY_NEST_ADDON !== "1") return {};
  try {
    const r = await fetch("http://supervisor/addons/self/info", { headers: { Authorization: `Bearer ${sup}` } });
    return (await r.json()).data || {};
  } catch (_e) {
    return {};
  }
}

async function main() {
  const o = options();
  const tok = token();
  await installIntegration(o);
  const stationIPs = {};
  for (const s of o.station_ips || []) if (s && s.serial && s.ip) stationIPs[s.serial] = s.ip;
  // the feature settings come from Home Assistant's integration (kept in /data); the old add-on options until then
  const settings = new Settings(DATA, o);
  require("./log").setLevel(o.log_level);  // (until the settings say otherwise: they're applied below)
  const zone = await haZone();
  if (zone) console.log(`time zone: ${zone}`);
  const bridge = new Bridge({
    timeZone: zone || undefined, username: o.username, password: o.password, country: o.country, dataDir: DATA, trustedDeviceName: o.device_name,
    stationIPs: Object.keys(stationIPs).length ? stationIPs : undefined, liveMaxSeconds: settings.get().live_max_seconds,
  }, async (config, log) => {
    const { EufySecurity } = require("eufy-security-client");
    return EufySecurity.initialize(config, log);
  });
  bridge.on("error", (e) => console.log(`eufy: ${(e && e.message) || e}`));
  const rt = new Runtime(bridge, { dataDir: DATA, settings });
  rt.watchdog.on("status", (sn, st) => console.log(`station ${sn.slice(-4)}: ${st.state}${st.problem ? ` (${st.problem})` : ""}`));
  rt.store.prune();
  setInterval(() => rt.store.prune(), 3600e3).unref();
  const api = new Api({ dataDir: DATA, bridge, live: rt.live, watchdog: rt.watchdog, token: tok, version: VERSION, liveMax: settings.get().live_max_seconds,
                        visits: rt.visits, store: rt.store, queue: rt.queue, detector: rt.detector, faces: rt.faces, pipeline: rt.pipeline,
                        methods: rt.methods, runtime: rt, settings });
  api.voices = rt.voices;  // ("Stemme": a name taken back from a notification takes its voice back too)
  const self = await selfInfo();
  api.slug = self.slug || null;
  // the plate reader's context: Home Assistant's country (its plate format) and the saved plates (a read one letter off snaps)
  rt.pipeline.context = () => ({ country: (api.mirror || {}).country || null, saved: ((api.mirror || {}).cars || []).map((c) => c.plate).filter(Boolean),
                                 household: settings.get().household || [],
                                 // who is home now (the integration's trackers): someone home is less likely the one arriving
                                 home: Object.entries((api.mirror || {}).presence || {}).filter(([, p]) => p && p.home).map(([n]) => n),
                                 aliases: Object.fromEntries(((api.mirror || {}).cars || []).flatMap((c) => (c.aliases || []).map((a) => [a, c.plate]))),
                                 // the saved cars' colours from their lookup (a read plate's colour: not the picture's)
                                 colours: Object.fromEntries(((api.mirror || {}).cars || []).filter((c) => c.plate && c.colour).map((c) => [c.plate, c.colour])) });
  // Natpatrulje's "kun når alle er hjemme": everyone who lives here (not the guests) home by the integration's trackers -
  // null while that isn't known (no trackers yet, someone without one)
  rt.everyoneHome = () => {
    const s = settings.get(), guests = new Set(s.guests || []), pr = (api.mirror || {}).presence;
    const live = (s.household || []).filter((n) => !guests.has(n));
    if (!live.length || !pr || live.some((n) => !pr[n] || typeof pr[n].home !== "boolean")) return null;
    return live.every((n) => pr[n].home === true);
  };
  rt.onAutoTeach = (name) => { api.uiAction("corrected", { from: null, to: name }).catch(() => {}); };  // (its teaching counts)
  // a plate's text is kept in visits.json only for saved cars (an unknown plate stays in memory, as always)
  rt.visits.keepPlate = (p) => ((api.mirror || {}).cars || []).some((c) => c.plate === p);
  await api.listen(PORT);
  console.log(`EufyNest ${VERSION} on port ${PORT}`);
  // the add-on's own page (Home Assistant's sidebar): status, problems in plain words
  const status = new Status({ dir: DATA, store: rt.store });
  rt.watchdog.on("status", (sn, st) => { if (st.state !== "ok") status.problem(st.state === "down" ? "station_down" : "station_recovering", { sn }); });
  bridge.on("auth", (a) => { if (a) status.problem(a.type === "captcha" ? "captcha" : "code"); });
  rt.queue.on("failed", (j) => status.problem("clip_failed", { sn: j.sn }));
  rt.queue.on("missing", (j) => status.problem("clip_missing", { sn: j.sn }));
  const ui = new Ui({ bridge, rt, settings, api, status, version: VERSION, frigate: new FrigateSetup({ dir: DATA }) });
  await ui.listen(Number(self.ingress_port) || UI_PORT);
  await announce(tok);
  if (!o.username || !o.password) {
    console.log("Fill in the Eufy account under the add-on's Configuration, then restart it.");
  } else {
    await bridge.start();
    rt.watchdog.start();
    rt.patrol.start();  // (Natpatrulje: off by default - each minute it only checks whether a round is due)
    // today's visits without a clip: asked again once the HomeBase connection has settled (after an update)
    setTimeout(() => { try { rt.recheckAfterStart(); } catch (e) { console.log(`re-check after start failed: ${e.message}`); } }, 90e3).unref?.();
    // learnt faces from before 0.24 made again (soon after the start, then hourly while any wait)
    const remake = () => rt.remakeFaces().catch((e) => console.log(`learnt faces not made again yet: ${e.message}`));
    setTimeout(remake, 30e3).unref?.();
    setInterval(() => { if (rt.faces.bank && rt.faces.bank.waiting && rt.faces.bank.waiting()) remake(); }, 3600e3).unref?.();
    setTimeout(() => { rt.groupsAfterStart().catch((e) => console.log(`coloured frames after start failed: ${e.message}`)); }, 150e3).unref?.();
  }
  const bye = async () => { rt.stop(); bridge.close(); await api.close(); await ui.close(); process.exit(0); };
  process.on("SIGTERM", bye);
  process.on("SIGINT", bye);
}

main().catch((e) => { console.error(e); process.exit(1); });
