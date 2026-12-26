"use strict";
/**
 * Frigate, set up from the add-on's page - only if Frigate is there, never installed by us.
 *
 * Frigate's own API (frigate/api/app.py): GET /api/config/raw gives its config as text, POST /api/config/save
 * (save_option=saveonly|restart, the YAML as text/plain) saves it. Both need an admin - which Frigate's internal port 5000
 * is (no login there, by design). So "add to Frigate automatically" is offered only when port 5000 answers; otherwise the
 * page shows the YAML to copy, and where to paste it. Before writing: a preview of the change, a tap to confirm, the old
 * config kept in /data, and "Undo".
 */
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");

async function probe(fetchFn, url, ms = 2500) {
  try {
    const r = await fetchFn(url, { signal: AbortSignal.timeout(ms) });
    return r.status;
  } catch (_e) {
    return 0;
  }
}

/** Is Frigate there, and can its config be saved from here? */
async function detect({ fetchFn = fetch, host = "127.0.0.1", haIntegration = false } = {}) {
  const open = await probe(fetchFn, `http://${host}:5000/api/version`);
  if (open === 200) return { found: true, api: true, base: `http://${host}:5000` };
  const auth = await probe(fetchFn, `http://${host}:8971/api/version`);
  return { found: auth > 0 || !!haIntegration, api: false, base: null, login_port: auth > 0 };
}

/** Frigate's config for EufyNest's cameras (as an object): mains live + recorded, battery/solar the clip replayed. */
function camerasConfig(info, host) {
  const streams = {}, cameras = {};
  for (const c of info.cameras || []) {
    if (!c.path) continue;
    const live = c.mode === "live";
    streams[c.path] = [`rtsp://${info.user}:${info.pass}@${host}:${info.port || 8554}/${c.path}`];
    cameras[c.path] = {
      ffmpeg: { retry_interval: live ? 10 : 60, inputs: [{ path: `rtsp://127.0.0.1:8554/${c.path}`, input_args: "preset-rtsp-restream", roles: ["detect", "record"] }] },
      detect: { enabled: true },
      record: { enabled: live },
    };
  }
  return { go2rtc: { streams }, cameras };
}

/** Frigate's current config with EufyNest's cameras added (only those paths changed; its comments kept). */
function merge(raw, add) {
  const doc = YAML.parseDocument(raw || "{}");
  if (doc.errors && doc.errors.length) throw new Error("Frigate's config couldn't be read");
  for (const [p, v] of Object.entries(add.go2rtc.streams)) doc.setIn(["go2rtc", "streams", p], v);
  for (const [p, v] of Object.entries(add.cameras)) doc.setIn(["cameras", p], v);
  return doc.toString({ flowCollectionPadding: false, lineWidth: 0 });
}

/** A plain line preview: "+ added", "- removed" (the lines only one of them has). */
function diff(oldText, newText) {
  const a = String(oldText || "").split("\n"), b = String(newText || "").split("\n");
  const inA = new Map(), inB = new Map();
  for (const l of a) inA.set(l, (inA.get(l) || 0) + 1);
  for (const l of b) inB.set(l, (inB.get(l) || 0) + 1);
  const out = [];
  for (const l of a) { if ((inB.get(l) || 0) > 0) inB.set(l, inB.get(l) - 1); else out.push({ op: "-", line: l }); }
  const inA2 = new Map(); for (const l of a) inA2.set(l, (inA2.get(l) || 0) + 1);
  for (const l of b) { if ((inA2.get(l) || 0) > 0) inA2.set(l, inA2.get(l) - 1); else out.push({ op: "+", line: l }); }
  return out;
}

class FrigateSetup {
  constructor({ dir, fetchFn = fetch } = {}) {
    this.dir = path.join(dir, "frigate_backups");
    this.fetch = fetchFn;
  }

  async raw(base) {
    const r = await this.fetch(`${base}/api/config/raw`, { signal: AbortSignal.timeout(8000) });
    if (r.status !== 200) throw new Error(`Frigate: ${r.status}`);
    const t = await r.text();
    try { const j = JSON.parse(t); return typeof j === "string" ? j : t; } catch (_e) { return t; }  // (it answers a JSON string)
  }

  /** The change to show before anything is written. */
  async preview(base, add) {
    const old = await this.raw(base);
    const next = merge(old, add);
    return { old, next, diff: diff(old, next) };
  }

  /** Confirmed: the old config kept in /data, the new one saved and Frigate restarted. -> {backup} */
  async apply(base, add) {
    const old = await this.raw(base);
    const next = merge(old, add);
    fs.mkdirSync(this.dir, { recursive: true });
    const backup = path.join(this.dir, `frigate-${new Date().toISOString().replace(/[:.]/g, "-")}.yml`);
    fs.writeFileSync(backup, old, { mode: 0o600 });
    await this._save(base, next);
    return { backup: path.basename(backup) };
  }

  /** Undo: the kept config back. */
  async undo(base, name) {
    const file = path.join(this.dir, path.basename(String(name)));
    if (!fs.existsSync(file)) throw new Error("no such backup");
    await this._save(base, fs.readFileSync(file, "utf8"));
    return { restored: path.basename(file) };
  }

  backups() {
    try { return fs.readdirSync(this.dir).filter((f) => f.endsWith(".yml")).sort().reverse(); } catch (_e) { return []; }
  }

  async _save(base, text) {
    const r = await this.fetch(`${base}/api/config/save?save_option=restart`, {
      method: "POST", headers: { "content-type": "text/plain" }, body: text, signal: AbortSignal.timeout(20000) });
    if (r.status !== 200) {
      let msg = "";
      try { msg = (await r.json()).message; } catch (_e) { /* none */ }
      throw new Error(`Frigate didn't take it${msg ? `: ${msg}` : ""}`);
    }
  }
}

module.exports = { FrigateSetup, detect, camerasConfig, merge, diff };
