"use strict";
/** EufyNest add-on: Eufy's client, the watchdog that keeps it alive, and the API for Home Assistant. */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Bridge } = require("./bridge");
const { Watchdog } = require("./watchdog");
const { Live } = require("./live");
const { Api } = require("./api");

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
  const live = new Live(bridge, { maxSeconds: o.live_max_seconds || 120 });
  const api = new Api({ bridge, live, watchdog, token: tok, version: VERSION, liveMax: o.live_max_seconds || 120 });
  await api.listen(PORT);
  console.log(`EufyNest ${VERSION} on port ${PORT}`);
  await announce(tok);
  if (!o.username || !o.password) {
    console.log("Fill in the Eufy account under the add-on's Configuration, then restart it.");
  } else {
    await bridge.start();
    watchdog.start();
  }
  const bye = async () => { live.stopAll(); watchdog.stop(); bridge.close(); await api.close(); process.exit(0); };
  process.on("SIGTERM", bye);
  process.on("SIGINT", bye);
}

main().catch((e) => { console.error(e); process.exit(1); });
