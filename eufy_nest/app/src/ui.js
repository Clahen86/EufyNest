"use strict";
/**
 * The add-on's own page, opened from Home Assistant's sidebar (Supervisor ingress). It answers only Supervisor's ingress
 * proxy (172.30.32.2) - Home Assistant has already checked who is logged in. Everything on it is read and changed here:
 * the settings (the same ones the integration uses - one place), cameras, visits, people, cars, status and the guides.
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { suggest, guessRoles, missing } = require("./guide");
const frigateSetup = require("./frigate_setup");
const compreSetup = require("./compreface_setup");
const { noteFix, priorGuess, addedGuess } = require("./corrections");

// the car lookups that need a key, by Home Assistant's country (the Netherlands' RDW needs none)
const PLATE_KEYS = { DK: "motorapi_key", NO: "vegvesen_key", GB: "dvla_key" };
const PHOTO_MAX = 10 * 1024 * 1024;  // an uploaded face photo: at most 10 MB
const MIN_FACE_PX = 60;              // (the built-in engine's smallest usable face, as in faces.js)
const INGRESS = new Set(["172.30.32.2", "::ffff:172.30.32.2"]);
const UI_DIR = path.join(__dirname, "..", "ui");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png" };
const SN = /^[A-Za-z0-9]{6,32}$/;
const ID = /^[A-Za-z0-9-]{4,64}$/;

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function json(req) {
  let b = "";
  for await (const c of req) { b += c; if (b.length > 65536) break; }
  return b ? JSON.parse(b) : {};
}

/** ffmpeg: clips one after the other, each scaled and padded to 1280x720 at 15 fps (the cameras' sizes differ), no sound. */
function joinClips(ffmpeg, files, out) {
  const scale = files.map((_f, i) => `[${i}:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=15[v${i}]`).join(";");
  const args = ["-v", "error", "-y", ...files.flatMap((f) => ["-i", f]), "-filter_complex", `${scale};${files.map((_f, i) => `[v${i}]`).join("")}concat=n=${files.length}:v=1:a=0[v]`,
    "-map", "[v]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-movflags", "+faststart", "-f", "mp4", out];
  return new Promise((ok, fail) => {
    const { spawn } = require("node:child_process");
    const p = spawn(ffmpeg, args, { stdio: "ignore" });
    try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
    p.on("exit", (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg ${code}`))));
    p.on("error", fail);
  });
}

class Ui {
  /**
   * @param {object} ctx  bridge, rt (Runtime), settings, api (its mirror, uiAction, settingsChanged), status, version,
   *                      fetchFn, frigate (FrigateSetup), allowAll (tests only), ffmpeg
   */
  constructor(ctx) {
    this.c = ctx;
    this.fetch = ctx.fetchFn || fetch;
    this.lastEvent = new Map();  // sn -> {kind, at}: each camera's last event, for its settings sheet
    if (ctx.bridge && ctx.bridge.on) ctx.bridge.on("event", (e) => { if (e && e.state && e.sn) this.lastEvent.set(e.sn, { kind: e.kind, at: e.at || Date.now() }); });
    this.server = http.createServer((req, res) => this._handle(req, res).catch((e) => send(res, 500, { error: String(e.message || e) })));
  }

  listen(port, host = "0.0.0.0") { return new Promise((ok) => this.server.listen(port, host, () => ok(this.server.address().port))); }

  close() { return new Promise((ok) => this.server.close(() => ok())); }

  cameras() {
    const b = this.c.bridge, live = this.c.rt.live;
    return [...b.devices.keys()].map((sn) => b.device(sn)).filter((d) => d && d.camera).map((d) => ({
      sn: d.sn, name: d.name, model: d.model, battery: d.battery ?? null, charging: d.chargingStatus === 1, solar: d.powerSource === 1,
      signal: d.wifiSignalLevel ?? null, power: d.power || "battery", doorbell: !!d.doorbell, online: d.state === undefined || d.state === 1,
      low_offline: d.state === 3, snapshot_at: d.snapshot_at || null, always_live: live.always.has(d.sn),
      live_max: d.power === "mains" && live.always.has(d.sn) ? null : live.maxSeconds,
      // Eufy's own settings and details this model has (props.js) - the same ones the integration shows
      props: d.props || {}, props_meta: d.props_meta || {}, last_event: this.lastEvent.get(d.sn) || null,
      temperature: d.batteryTemperature ?? null, rssi: d.wifiRssi ?? null,
      packages: !!d.packages,  // (Eufy's own package detection: delivered / taken / still there)
      voices: d.doorbell ? this._voices(d.sn) : [],  // (a doorbell's own quick responses - for "Hurtige svar")
      boundary: this.c.rt.boundaries ? this.c.rt.boundaries.get(d.sn) : null,  // (its boundary line, Grænse - null: none)
    }));
  }

  /** A doorbell's quick responses as known now; asked from Eufy in the background (the next state has them). */
  _voices(sn) {
    const b = this.c.bridge;
    if (!b.voices) return [];
    const had = b._voices && b._voices.get(sn);
    if (!had || Date.now() - had.at > 3600e3) b.voices(sn).catch(() => {});
    return had ? had.list : [];
  }

  state() {
    const { bridge, rt, settings, api, status } = this.c;
    const s = settings.get(), caps = rt.capabilities(), m = api.mirror || {};
    const cams = this.cameras();
    const st = bridge.state ? bridge.state() : {};
    const hide = (k) => (s[k] ? "••••" : "");
    return {
      version: this.c.version, lang: m.language || null, country: m.country || null,
      settings: { ...s, compreface_key: hide("compreface_key"), motorapi_key: hide("motorapi_key"), vegvesen_key: hide("vegvesen_key"), dvla_key: hide("dvla_key") },
      capabilities: caps, cameras: cams,
      // the recognition level in use, the one this machine can carry, and what it costs here (measured)
      recognition: rt.recognition ? { ...rt.recognition(), reid_ms: rt.detector.reidMs || null, strong_ms: rt.detector.strongMs || null } : null,
      // (the page only draws the walks that crossed a line - every other track is left out: it was over half the
      // state, sent every 6 s; the integration reads the full tracks over its own connection)
      visits: rt.visits.list().map((v) => ({ ...v, person_tracks: (v.person_tracks || []).filter((t) => t && (t.crossed || (t.lines || []).length)),
        faces: rt.faces.facesOf ? rt.faces.facesOf(v.id).length : 0,
        face_names: rt.faces.facesOf ? rt.faces.facesOf(v.id).map((f) => f.name) : [] })),
      login: { connected: !!st.connected, auth: st.auth ? { type: st.auth.type, image: st.auth.image } : null },
      health: rt.watchdog.all(), stations: (st.stations || []).map((x) => ({ sn: x.sn, name: x.name, model: x.model, props: x.props || {},
        props_meta: x.props_meta || {}, commands: x.commands || [] })),
      animals: rt.animals ? rt.animals.list() : [],
      post: m.post || null,  // "Posten kommer nok mellem 11 og 12" (the integration learns it)
      people: { names: s.household, taught: m.taught || {}, prints: rt.faces.bank ? rt.faces.bank.names() : {},
                // each person's learnt pictures (only what was taught; delete one under People)
                gallery: rt.faces.bank && rt.faces.bank.gallery ? Object.fromEntries(s.household.map((n) => [n, rt.faces.bank.gallery(n).slice(0, 12)])) : {},
                // the faces corrected away from each person ("Ikke X?" - never that person again; delete one under People)
                negatives: rt.faces.bank && rt.faces.bank.negatives ? Object.fromEntries(s.household.map((n) => [n, rt.faces.bank.negatives(n).slice(0, 12)])) : {},
                // each camera's learnt offset on the face threshold (from those corrections)
                camera_offsets: rt.faces.cameraOffsets ? rt.faces.cameraOffsets() : {} },
      cars: m.cars || [], phones: m.phones || [], ha: !!m.at, presence: m.presence || {},
      suggest: suggest(cams), roles: guessRoles(cams, s.camera_roles),
      missing: missing(s, caps, { loggedIn: !!st.connected, needsCode: !!st.auth, country: m.country }),
      status: status.get(), frigate_ha: !!m.frigate,
      // Grænser: every line (each camera's), the automatic parts' switches and the one-time suggestion waiting
      lines: rt.boundaries ? rt.boundaries.list() : [], lines_auto: rt.boundaries ? rt.boundaries.auto() : null,
      lines_suggest: rt.boundaries ? rt.boundaries.pending() : null,
      // Ignorer områder: every mask, the suggestion's switch and the suggestion waiting
      masks: rt.masks ? rt.masks.list() : [], masks_auto: rt.masks ? rt.masks.auto() : null, masks_suggest: rt.masks ? rt.masks.pending() : null,
      // Stemme: on/off, each person's voice prints, whether the models are in the image
      voice: rt.voices ? { ...rt.voices.summary(), ready: !!(rt.detector && rt.detector.voiceReady && rt.detector.voiceReady()) } : null,
      // Natpatrulje: its settings, the cameras that turn, the last round
      patrol: rt.patrol ? rt.patrol.summary() : null,
    };
  }

  async _handle(req, res) {
    const ip = req.socket.remoteAddress;
    if (!this.c.allowAll && !INGRESS.has(ip)) { send(res, 403, { error: "only through Home Assistant" }); return; }
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    if (!p.startsWith("/api/")) return this._static(p, res);
    const { settings, api, rt } = this.c;
    if (p === "/api/state" && req.method === "GET") { send(res, 200, this.state()); return; }
    // the learnt face pictures under the quality gate (read-only: delete one with the delete_print action)
    if (p === "/api/faces/poor" && req.method === "GET") {
      try { send(res, 200, rt.poorFaces ? await rt.poorFaces() : { poor: [], checked: 0, unchecked: 0 }); } catch (e) { send(res, 500, { error: String(e.message || e) }); }
      return;
    }
    // the corrections log (read-only): per source how often its name was wrong / it gave none, and the newest entries
    if (p === "/api/corrections" && req.method === "GET") {
      const c = rt.faces && rt.faces.corrections;
      const last = Math.min(500, Math.max(0, Number(url.searchParams.get("last")) || 50));
      send(res, 200, c ? c.summary({ last }) : { total: 0, kinds: {}, by_source: {}, by_clue: {}, last: [] });
      return;
    }
    if (p === "/api/settings" && req.method === "PUT") {
      try {
        const { changed } = settings.set(await json(req), { from: "ui" });
        if (Object.keys(changed).length) api.settingsChanged();
        send(res, 200, { changed, state: this.state() });
      } catch (e) {
        send(res, 400, { error: e.message, code: e.code || "invalid", blocked: e.blocked || null, keys: e.keys || null });
      }
      return;
    }
    if (p === "/api/action" && req.method === "POST") return this._action(await json(req), res);
    let up = /^\/api\/people\/([^/]{1,60})\/photo$/.exec(p);
    if (up && req.method === "POST") return this._photo(decodeURIComponent(up[1]), req, res);
    up = /^\/api\/animals\/([^/]{1,60})\/photo$/.exec(p);
    if (up && req.method === "POST") return this._animalPhoto(decodeURIComponent(up[1]), url.searchParams.get("kind"), req, res);
    up = /^\/api\/people\/([^/]{1,60})\/photo\/choose$/.exec(p);
    if (up && req.method === "POST") return this._photoChoose(decodeURIComponent(up[1]), await json(req), res);
    // the boundary line (Grænse): its picture, the line and the persons' paths of the last 7 days; saved and deleted here
    if (p === "/api/lines" || p.startsWith("/api/lines/")) return this._lines(p.slice("/api/lines".length), req, res);
    if (p === "/api/masks" || p.startsWith("/api/masks/")) return this._masks(p.slice("/api/masks".length), req, res);
    let bm = /^\/api\/boundary\/([A-Za-z0-9]{6,32})(\.jpg)?$/.exec(p);
    if (bm) return this._boundary(bm[1], !!bm[2], req, res, url);
    let m = /^\/api\/snapshot\/([^/]+)\.jpg$/.exec(p);
    if (m && SN.test(m[1])) return this._file(req, res, this.c.bridge.snapshotFile(m[1]), "image/jpeg");
    m = /^\/api\/visit\/([^/]+)\.jpg$/.exec(p);
    if (m && ID.test(m[1])) return this._file(req, res, rt.store.file(m[1], "jpg"), "image/jpeg");
    m = /^\/api\/group\/([^/]+)\.jpg$/.exec(p);
    if (m && ID.test(m[1])) { const g = (rt.visits.raw(m[1]) || {}).group; return this._file(req, res, g ? rt.store.file(g.marked, "jpg") : null, "image/jpeg"); }
    m = /^\/api\/face\/([^/]+)\.jpg$/.exec(p);
    if (m && ID.test(m[1])) return this._file(req, res, this._faceFile(m[1], Number(url.searchParams.get("i") || 0)), "image/jpeg");
    m = /^\/api\/learnt\/([A-Za-z0-9]{4,40})\.jpg$/.exec(p);
    if (m && rt.faces.bank && rt.faces.bank.thumb) return this._file(req, res, rt.faces.bank.thumb(m[1]), "image/jpeg");
    m = /^\/api\/animal\/([^/]+)\.jpg$/.exec(p);
    if (m && ID.test(m[1]) && rt.animals) return this._file(req, res, rt.animals.cropFile(m[1], Number(url.searchParams.get("i") || 0)), "image/jpeg");
    m = /^\/api\/animalpic\/([0-9a-f]{12})\.jpg$/.exec(p);
    if (m && rt.animals) return this._file(req, res, rt.animals.thumb(m[1]), "image/jpeg");
    m = /^\/api\/visitclip\/([^/]+)\.mp4$/.exec(p);
    if (m && ID.test(m[1])) {
      // "Hele besøget": the visit's clips from several cameras as one video, in time order - made the first time it's asked
      let f = null;
      try { f = await this._joined(m[1]); } catch (e) { send(res, 500, { error: String(e.message || e) }); return; }
      return this._file(req, res, f, "video/mp4");
    }
    m = /^\/api\/clip\/([^/]+)\.mp4$/.exec(p);
    if (m && ID.test(m[1])) return this._file(req, res, rt.store.file(m[1]), "video/mp4");
    if (p === "/api/frigate" && req.method === "GET") return this._frigate(res);
    if (p.startsWith("/api/frigate/") && req.method === "POST") return this._frigateDo(p.split("/").pop(), await json(req), res);
    if (p === "/api/compreface" && req.method === "GET") { send(res, 200, await compreSetup.detect({ fetchFn: this.fetch })); return; }
    if (p === "/api/compreface/connect" && req.method === "POST") return this._compreface(await json(req), res);
    send(res, 404, { error: "not found" });
  }

  /**
   * People → Add picture: one uploaded photo (up to 10 MB, anything ffmpeg can read). Its faces are found; one face is
   * taught at once, several come back as small pictures to tap (only that one is taught), none says so. The photo is
   * never kept: written to a temporary file only for the moment it is read, then deleted.
   */
  async _photo(name, req, res) {
    const { rt, settings, api } = this.c;
    if (!(settings.get().household || []).includes(name)) { send(res, 400, { error: "not in the household", code: "no_person" }); return; }
    if (!rt.detector || !rt.detector.facesInImage || !rt.faces) { send(res, 400, { error: "faces need the detection", code: "no_engine" }); return; }
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > PHOTO_MAX) { send(res, 413, { error: "too big", code: "too_big" }); return; } chunks.push(c); }
    const dir = path.join(rt.dataDir || os.tmpdir(), "upload");
    fs.mkdirSync(dir, { recursive: true });
    const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const file = path.join(dir, `${tag}.img`);
    const crops = [];
    let faces = null;
    try {
      fs.writeFileSync(file, Buffer.concat(chunks), { mode: 0o600 });
      faces = await rt.detector.facesInImage(file, (i) => { const c = path.join(dir, `${tag}-${i}.jpg`); crops.push(c); return c; });
    } finally {
      try { fs.unlinkSync(file); } catch (_e) { /* gone */ }  // (the photo itself is never kept)
    }
    const clear = (faces || []).filter((f) => f.size >= MIN_FACE_PX);
    const drop = (keep = []) => { for (const c of crops) if (!keep.includes(c)) { try { fs.unlinkSync(c); } catch (_e) { /* gone */ } } };
    if (!faces) { drop(); send(res, 400, { error: "not a picture", code: "not_picture" }); return; }
    if (!clear.length) { drop(); send(res, 200, { status: "none" }); return; }
    if (clear.length === 1) {
      try {
        await rt.faces.teachPhoto(name, clear[0]);
        api.uiAction("corrected", { from: null, to: name }).catch(() => {});  // (its count)
      } catch (e) {
        if (e.code !== "poor_face") throw e;
        send(res, 200, { status: "poor" });  // (the quality gate: a face too unclear to learn from)
        return;
      } finally { drop(); }
      send(res, 200, { status: "taught", state: this.state() });
      return;
    }
    // several faces: their small pictures to tap - kept two minutes, then forgotten
    drop(clear.map((f) => f.crop));
    this.pending = this.pending || new Map();
    this.pending.set(tag, { name, faces: clear, at: Date.now() });
    const t = setTimeout(() => { const pnd = this.pending.get(tag); if (pnd) { this.pending.delete(tag); for (const f of pnd.faces) { try { fs.unlinkSync(f.crop); } catch (_e) { /* gone */ } } } }, 120e3);
    if (t.unref) t.unref();
    send(res, 200, { status: "choose", token: tag, faces: clear.map((f) => `data:image/jpeg;base64,${fs.readFileSync(f.crop).toString("base64")}`) });
  }

  /**
   * Animals → Add with a picture: one uploaded photo (up to 10 MB). The animal in it is found (the detection, read as
   * when Eufy said "pet"), cropped and printed, and taught under the name. The photo is never kept: a temporary file
   * only for the moment it is read. -> {status: "taught"|"none"|"busy"}
   */
  async _animalPhoto(name, kind, req, res) {
    const { rt } = this.c;
    name = String(name || "").trim().slice(0, 40);
    if (!name) { send(res, 400, { error: "no name", code: "no_name" }); return; }
    if (!rt.detector || !rt.detector.animalPrint || !rt.animals) { send(res, 400, { error: "animals need the detection", code: "no_engine" }); return; }
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > PHOTO_MAX) { send(res, 413, { error: "too big", code: "too_big" }); return; } chunks.push(c); }
    const dir = path.join(rt.dataDir || os.tmpdir(), "upload");
    fs.mkdirSync(dir, { recursive: true });
    const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const file = path.join(dir, `${tag}.jpg`), crop = path.join(dir, `${tag}-animal.jpg`);
    try {
      fs.writeFileSync(file, Buffer.concat(chunks), { mode: 0o600 });
      const found = await rt.detector.detect(file, { pet: true });
      if (found.skipped === "busy") { send(res, 200, { status: "busy" }); return; }
      if (found.skipped === "error") { send(res, 400, { error: "not a picture", code: "not_picture" }); return; }
      const hit = (found.labels || {}).animal;
      if (!hit || !hit.box) { send(res, 200, { status: "none" }); return; }
      const r = await rt.detector.animalPrint(file, hit.box, crop);
      if (!r || !r.print) { send(res, 200, { status: "none" }); return; }
      rt.animals.teachPhoto(name, kind || hit.species, r.print, crop);
      send(res, 200, { status: "taught", state: this.state() });
    } finally {
      for (const f of [file, crop]) { try { fs.unlinkSync(f); } catch (_e) { /* gone */ } }  // (the photo is never kept)
    }
  }

  async _photoChoose(name, body, res) {
    const pnd = this.pending && this.pending.get(String(body.token || ""));
    if (!pnd || pnd.name !== name) { send(res, 400, { error: "expired", code: "expired" }); return; }
    this.pending.delete(String(body.token));
    try {
      const face = pnd.faces[Number(body.i) || 0];
      if (body.i !== null && body.i !== undefined && face) {
        try {
          await this.c.rt.faces.teachPhoto(name, face);
          this.c.api.uiAction("corrected", { from: null, to: name }).catch(() => {});
        } catch (e) {
          if (e.code !== "poor_face") throw e;
          send(res, 200, { status: "poor" });
          return;
        }
      }
    } finally {
      for (const f of pnd.faces) { try { fs.unlinkSync(f.crop); } catch (_e) { /* gone */ } }
    }
    send(res, 200, { status: body.i === null || body.i === undefined ? "skipped" : "taught", state: this.state() });
  }

  /**
   * The whole visit as one video: its clips in time order, each scaled to a common size (the cameras differ), kept next to
   * the clips as <visit>-all.mp4 (it counts toward the storage cap and goes with the visit). Made once; asked again while
   * it's being made: the same wait.
   */
  async _joined(visitId) {
    const { rt } = this.c;
    const raw = rt.visits.raw ? rt.visits.raw(visitId) : null;
    if (!raw) return null;
    const clips = [...(raw.clips || [])].sort((a, b) => (a.start || 0) - (b.start || 0)).map((c) => rt.store.file(c.id)).filter((f) => f && fs.existsSync(f));
    if (clips.length < 2) return clips[0] || null;
    const out = rt.store.file(`${visitId}-all`);
    if (fs.existsSync(out)) return out;
    this.joining = this.joining || new Map();
    if (!this.joining.has(visitId)) {
      const make = this.c.joinFn ? this.c.joinFn(clips, `${out}.tmp`) : joinClips(this.c.ffmpeg || "ffmpeg", clips, `${out}.tmp`);
      this.joining.set(visitId, make.then(() => { fs.renameSync(`${out}.tmp`, out); return out; })
        .catch((e) => { try { fs.unlinkSync(`${out}.tmp`); } catch (_e) { /* none */ } throw e; })
        .finally(() => this.joining.delete(visitId)));
    }
    return this.joining.get(visitId);
  }

  /**
   * The boundary line of one camera (boundary.js):
   *   GET    /api/boundary/<sn>.jpg   the picture the line is drawn on (the kept one; ?fresh=1 or none kept: the snapshot)
   *   GET    /api/boundary/<sn>       {line, ptz_guess, picture, paths: [{id, at, name, feet}]} - read only
   *   PUT    /api/boundary/<sn>       {points, out, ptz, fresh} -> the line kept (fresh: the snapshot becomes its picture)
   *   DELETE /api/boundary/<sn>       the line and its pictures gone
   */
  async _boundary(sn, picture, req, res, url) {
    const { rt, bridge } = this.c;
    const b = rt.boundaries;
    if (!b || !(bridge.devices && bridge.devices.has(sn))) { send(res, 404, { error: "no such camera" }); return; }
    const snap = bridge.snapshotFile(sn), kept = b.refFile(sn, "day");
    if (picture) {
      const f = url.searchParams.get("fresh") !== "1" && kept && fs.existsSync(kept) ? kept : snap;
      let type = "image/jpeg";
      try { const fd = fs.openSync(f, "r"), h = Buffer.alloc(5); fs.readSync(fd, h, 0, 5, 0); fs.closeSync(fd); if (/^<(svg|\?xm)/.test(h.toString())) type = "image/svg+xml"; } catch (_e) { /* 404 below */ }
      return this._file(req, res, f, type);
    }
    if (req.method === "GET") {
      const raw = rt.visits.recent || (rt.visits.list ? rt.visits.list() : []);
      const views = rt.visits.list ? rt.visits.list() : [];
      // (a path's name: the visit's track it is - its face's name, or the one the body re-ID is sure of)
      const nameOf = (vid, clip, at) => {
        const v = views.find((x) => x.id === vid);
        const t = v && (v.person_tracks || []).find((x) => x.clip === clip && Math.abs((x.first || 0) - at) < 1500);
        return (t && (t.name || t.like)) || null;
      };
      send(res, 200, { line: b.get(sn), ptz_guess: b.ptzGuess(sn), ptz: b.ptzOf(sn), picture: !!(kept && fs.existsSync(kept)), paths: b.paths(sn, { visits: raw, nameOf }),
                       car_paths: b.paths(sn, { cars: true }), lines: b.list().filter((l) => l.sn === sn) });
      return;
    }
    if (req.method === "DELETE") { b.remove(sn); send(res, 200, { ok: true }); return; }
    if (req.method !== "PUT") { send(res, 405, { error: "method" }); return; }
    let body;
    try { body = await json(req); } catch (_e) { send(res, 400, { error: "not json", code: "invalid" }); return; }
    try { b.set(sn, body || {}); } catch (e) { send(res, 400, { error: e.message, code: e.code || "invalid" }); return; }
    await this._keepPicture(sn, !!body.fresh);
    send(res, 200, { line: b.get(sn), picture: !!(kept && fs.existsSync(kept)) });
  }

  /**
   * The picture a camera's lines are drawn on kept (the first time, or asked anew) - and read small for matching: a turning
   * camera's frames are placed on it, a fixed one's tell when it turned after all (auto pan-tilt).
   */
  async _keepPicture(sn, fresh) {
    const { rt, bridge } = this.c;
    const b = rt.boundaries, kept = b.refFile(sn, "day");
    if (!fresh && kept && fs.existsSync(kept)) return;
    b.keepPicture(sn, bridge.snapshotFile(sn), "day");
    if (rt.detector && typeof rt.detector.frames === "function") {
      try {
        const { W, H } = require("./detect");
        const { isIR } = require("./image");
        const [rgb] = await rt.detector.frames(kept, 1);
        if (rgb) b.setRef(sn, isIR(rgb) ? "ir" : "day", rgb, W, H);
      } catch (_e) { /* no ffmpeg: matched once a picture can be read */ }
    }
  }

  /**
   * Grænser 2.0 - the lines (boundary.js, lines.js):
   *   GET    /api/lines                {lines, auto, suggest}
   *   POST   /api/lines                {sn, kind, name, points, out, dir, night_only, notify, persons, ptz, fresh} -> {line}
   *   PUT    /api/lines/<id>           what changed -> {line} (fresh: a new picture for the camera)
   *   DELETE /api/lines/<id>
   *   PUT    /api/lines/auto           {suggest, recheck, ptz} -> {auto}
   *   POST   /api/lines/suggestion     {answer: "use"|"refuse"} -> {line}
   *   POST   /api/lines/<id>/better    {answer: "use"|"dismiss"} - the weekly re-check's better line
   */
  async _lines(rest, req, res) {
    const { rt, bridge } = this.c;
    const b = rt.boundaries;
    if (!b) { send(res, 404, { error: "no lines" }); return; }
    const body = req.method === "GET" || req.method === "DELETE" ? {} : await json(req).catch(() => null);
    if (body === null) { send(res, 400, { error: "not json", code: "invalid" }); return; }
    const fail = (e) => send(res, e.code === "exists" ? 409 : 400, { error: e.message, code: e.code || "invalid" });
    if (rest === "" && req.method === "GET") { send(res, 200, { lines: b.list(), auto: b.auto(), suggest: b.pending() }); return; }
    if (rest === "" && req.method === "POST") {
      if (!(bridge.devices && bridge.devices.has(String(body.sn || "")))) { send(res, 404, { error: "no such camera" }); return; }
      let line;
      try { line = b.create(body); } catch (e) { fail(e); return; }
      await this._keepPicture(line.sn, !!body.fresh);
      send(res, 200, { line: b.line(line.id) });
      return;
    }
    if (rest === "/auto" && req.method === "PUT") { send(res, 200, { auto: b.setAuto(body) }); return; }
    if (rest === "/suggestion" && req.method === "POST") {
      const line = b.answer(body.answer === "use" ? "use" : "refuse");
      if (line) await this._keepPicture(line.sn, false);
      send(res, 200, { line });
      return;
    }
    const m = /^\/([a-z0-9]{4,24})(\/better)?$/.exec(rest);
    if (!m) { send(res, 404, { error: "not found" }); return; }
    const id = m[1];
    if (m[2] && req.method === "POST") {
      const l = b.line(id);
      if (!l) { send(res, 404, { error: "no such line" }); return; }
      if (body.answer === "use" && l.better) b.update(id, { points: l.better.points, out: l.better.out });
      else b.dismissBetter(id);
      send(res, 200, { line: b.line(id) });
      return;
    }
    if (req.method === "DELETE") { send(res, b.delete(id) ? 200 : 404, { ok: true }); return; }
    if (req.method !== "PUT") { send(res, 405, { error: "method" }); return; }
    let line;
    try { line = b.update(id, body); } catch (e) { fail(e); return; }
    if (!line) { send(res, 404, { error: "no such line" }); return; }
    if (body.fresh) await this._keepPicture(line.sn, true);
    send(res, 200, { line: b.line(id) });
  }

  /**
   * Ignorer områder - the masks (masks.js), drawn on the same picture as the camera's lines (GET /api/boundary/<sn>.jpg):
   *   GET    /api/masks                {masks, auto, suggest}
   *   POST   /api/masks                {sn, name, points, enabled, fresh} -> {mask}
   *   PUT    /api/masks/<id>           what changed -> {mask}
   *   DELETE /api/masks/<id>
   *   PUT    /api/masks/auto           {suggest} -> {auto}
   *   POST   /api/masks/suggestion     {answer: "use"|"refuse", points?} -> {mask}
   */
  async _masks(rest, req, res) {
    const { rt, bridge } = this.c;
    const mk = rt.masks;
    if (!mk) { send(res, 404, { error: "no masks" }); return; }
    const body = req.method === "GET" || req.method === "DELETE" ? {} : await json(req).catch(() => null);
    if (body === null) { send(res, 400, { error: "not json", code: "invalid" }); return; }
    const fail = (e) => send(res, 400, { error: e.message, code: e.code || "invalid" });
    if (rest === "" && req.method === "GET") { send(res, 200, { masks: mk.list(), auto: mk.auto(), suggest: mk.pending() }); return; }
    if (rest === "" && req.method === "POST") {
      if (!(bridge.devices && bridge.devices.has(String(body.sn || "")))) { send(res, 404, { error: "no such camera" }); return; }
      let mask;
      try { mask = mk.create(body); } catch (e) { fail(e); return; }
      // (the picture it was drawn on kept - a turning camera's frames are placed on it, as for its lines)
      if (rt.boundaries) await this._keepPicture(mask.sn, !!body.fresh);
      send(res, 200, { mask });
      return;
    }
    if (rest === "/auto" && req.method === "PUT") { send(res, 200, { auto: mk.setAuto(body) }); return; }
    if (rest === "/suggestion" && req.method === "POST") {
      let mask = null;
      try { mask = mk.answer(body.answer === "use" ? "use" : "refuse", Array.isArray(body.points) ? body.points : null); } catch (e) { fail(e); return; }
      if (mask && rt.boundaries) await this._keepPicture(mask.sn, false);
      send(res, 200, { mask });
      return;
    }
    const m = /^\/([a-f0-9]{4,24})$/.exec(rest);
    if (!m) { send(res, 404, { error: "not found" }); return; }
    if (req.method === "DELETE") { send(res, mk.delete(m[1]) ? 200 : 404, { ok: true }); return; }
    if (req.method !== "PUT") { send(res, 405, { error: "method" }); return; }
    let mask;
    try { mask = mk.update(m[1], body); } catch (e) { fail(e); return; }
    if (!mask) { send(res, 404, { error: "no such mask" }); return; }
    if (body.fresh && rt.boundaries) await this._keepPicture(mask.sn, true);
    send(res, 200, { mask });
  }

  /** The visit's face picture (what teaching would use) - for the page's "Who is it?". */
  _faceFile(visitId, i = 0) {
    const fs_ = this.c.rt.faces && this.c.rt.faces.facesOf ? this.c.rt.faces.facesOf(visitId) : [];
    if (fs_[i]) { const f = this.c.rt.store.file(fs_[i].crop, "jpg"); if (f && fs.existsSync(f)) return f; }
    const v = this.c.rt.faces && this.c.rt.faces.byVisit ? this.c.rt.faces.byVisit.get(visitId) : null;
    for (const c of (v && v.crops) || []) { const f = this.c.rt.store.file(c, "jpg"); if (f && fs.existsSync(f)) return f; }
    return null;
  }

  _static(p, res) {
    const name = p === "/" || p === "" ? "index.html" : path.basename(p);
    const file = path.join(UI_DIR, name);
    if (!file.startsWith(UI_DIR) || !fs.existsSync(file)) { send(res, 404, "not found", "text/plain"); return; }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
    fs.createReadStream(file).pipe(res);
  }

  _file(req, res, f, type) {
    let st;
    try { st = f && fs.statSync(f); } catch (_e) { st = null; }
    if (!st) { send(res, 404, { error: "gone" }); return; }
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    let start = 0, end = st.size - 1;
    if (r) {
      start = r[1] ? Number(r[1]) : Math.max(0, st.size - Number(r[2]));
      end = r[1] && r[2] ? Math.min(Number(r[2]), st.size - 1) : st.size - 1;
      res.writeHead(206, { "content-type": type, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${st.size}`, "accept-ranges": "bytes" });
    } else {
      res.writeHead(200, { "content-type": type, "content-length": st.size, "accept-ranges": "bytes", "cache-control": "private, max-age=600" });
    }
    fs.createReadStream(f, { start, end }).pipe(res);
  }

  async _action({ action, args = {} }, res) {
    const { settings, api, rt } = this.c;
    try {
      let result = {};
      if (action === "teach" || action === "rename_plate" || action === "forget_plate" || action === "lookup_plate") {
        result = await api.uiAction(action, args);  // (the integration keeps those: counts, saved cars)
      } else if (action === "add_person") {
        const name = String(args.name || "").trim();
        if (!name) throw Object.assign(new Error("no name"), { code: "no_name" });
        // "Bor her" (default) or "Gæst": a guest is named and recognised, but never home/away
        const s = settings.get(), guests = (s.guests || []).filter((n) => n !== name);
        settings.set({ household: [...s.household, name], guests: args.guest ? [...guests, name] : guests });
        api.settingsChanged();
      } else if (action === "set_guest") {
        // moved between "Bor her" and "Gæster" with one tap (the integration drops or brings back the person's tracker)
        const s = settings.get(), name = String(args.name || "");
        if (!(s.household || []).includes(name)) throw Object.assign(new Error("not in the household"), { code: "no_person" });
        const rest = (s.guests || []).filter((n) => n !== name);
        settings.set({ guests: args.guest ? [...rest, name] : rest });
        api.settingsChanged();
      } else if (action === "rename_person") {
        const s = settings.get(), to = String(args.to || "").trim();
        if (!to) throw Object.assign(new Error("no name"), { code: "no_name" });
        settings.set({ household: s.household.map((n) => (n === args.from ? to : n)),
                       guests: (s.guests || []).map((n) => (n === args.from ? to : n)) });
        if (rt.faces.bank) rt.faces.bank.rename(args.from, to);
        if (rt.voices) rt.voices.rename(args.from, to);
        api.settingsChanged();
        api.uiAction("rename_person", { from: args.from, to }).catch(() => {});
      } else if (action === "forget_person") {
        const s = settings.get();
        settings.set({ household: s.household.filter((n) => n !== args.name) });
        rt.faces.forget(args.name);
        if (rt.voices) rt.voices.forget(args.name);
        api.settingsChanged();
        api.uiAction("forget_person", { name: args.name }).catch(() => {});
      } else if (action === "always_live") {
        if (!SN.test(String(args.sn || ""))) throw new Error("bad camera");
        result = await api.uiAction("always_live", { sn: args.sn, on: !!args.on });
      } else if (action === "name_person") {
        // several persons on a visit: who is in the red frame, the blue one … (its height and clothes learnt under it)
        result = await api._cmd({ cmd: "name_person", visit: args.visit, index: args.index, name: args.name, kind: args.kind, clear: !!args.clear });
      } else if (action === "delete_visit") {
        // the whole visit: its clips, picture and names - gone from the visits (the face prints taught from it stay)
        const raw = rt.visits.raw ? rt.visits.raw(String(args.visit || "")) : null;
        if (!raw) throw Object.assign(new Error("no such visit"), { code: "no_visit" });
        result = { freed: rt.store.removeVisit(raw.id, (raw.clips || []).map((c) => c.id)) };
        if (rt.visits.remove) rt.visits.remove(raw.id); else rt.visits.clipsDeleted(raw.id);
      } else if (action === "delete_all_clips") {
        result = { freed: rt.store.removeAll() };
        rt.visits.clipsDeleted();
      } else if (action === "add_car") {
        // Cars -> "Add car": the integration keeps the saved cars - it fits the plate, saves and looks it up at once
        const plate = String(args.plate || "").slice(0, 20), name = String(args.name || "").trim().slice(0, 60);
        if (!name) throw Object.assign(new Error("no name"), { code: "no_name" });
        result = await api.uiAction("add_car", { plate, name }).catch((e) => {
          if (e.message === "bad_plate" || e.message === "no_name") return { ok: false, error: e.message };  // (told on the page)
          throw e;
        });
        if (api.mirror && Array.isArray(api.mirror.cars) && result && result.ok && !api.mirror.cars.some((c) => c.plate === result.plate)) {
          api.mirror.cars.push({ plate: result.plate, name, colour: result.colour, make: result.make, model: result.model, year: result.year });
        }
      } else if (action === "teach_animal" || action === "correct_animal") {
        // "Hvilket dyr?" / "Ikke Felix?" - the animals are the add-on's own (nothing to Home Assistant but the names)
        if (!rt.animals) throw new Error("no animals");
        const vid = String(args.visit || ""), i = Number(args.i || 0), name = String(args.name || args.to || "").trim().slice(0, 40);
        const ok = action === "teach_animal" ? rt.animals.teach(vid, i, name, args.kind) : rt.animals.correct(vid, i, String(args.from || ""), name || null, args.kind);
        if (!ok) throw Object.assign(new Error("no such animal"), { code: "no_visit" });
        if (rt.visits.touch) rt.visits.touch(vid);
        result = { named: name || null };
      } else if (action === "rename_animal") {
        if (!rt.animals || !rt.animals.rename(String(args.from || ""), String(args.to || ""))) throw new Error("not renamed");
      } else if (action === "forget_animal") {
        if (!rt.animals || !rt.animals.forget(String(args.name || ""))) throw new Error("no such animal");
      } else if (action === "forget_animal_picture") {
        if (!rt.animals || !rt.animals.removePicture(String(args.name || ""), String(args.id || ""))) throw new Error("no such picture");
      } else if (action === "correct_plate") {
        // a saved car's plate read wrong (the integration keeps the saved cars): asked first before a merge
        result = await api.uiAction("correct_plate", { plate: String(args.plate || ""), to: String(args.to || ""), merge: !!args.merge });
        if (api.mirror && Array.isArray(api.mirror.cars) && result && result.ok) {
          const c = api.mirror.cars.find((x) => x.plate === String(args.plate || "").toUpperCase().replace(/[^A-Z0-9]/g, ""));
          if (c && !result.merged) c.plate = result.plate;  // (the page shows it at once; the mirror follows)
        }
      } else if (action === "visit_plate") {
        // a visit's car read wrong: the right plate - and when it is a saved car, its name, and the misread remembered
        const raw = rt.visits.raw ? rt.visits.raw(String(args.visit || "")) : null;
        const i = Number(args.index) || 0;
        if (!raw || !(raw.cars || [])[i]) throw Object.assign(new Error("no such car"), { code: "no_car" });
        const to = String(args.to || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
        if (to.length < 2 || to.length > 10) throw Object.assign(new Error("bad plate"), { code: "bad_plate" });
        const read = raw.cars[i].plate;
        const saved = ((api.mirror || {}).cars || []).find((c) => c.plate === to);
        rt.visits.setCarPlate(raw.id, i, to, saved ? saved.name : null);
        if (saved && read && read !== to) api.uiAction("plate_alias", { plate: to, alias: read }).catch(() => {});
        result = { saved: !!saved, name: saved ? saved.name : null };
      } else if (action === "plate_key") {
        // the car-lookup key for Home Assistant's country: tested by the integration first, kept only when it works
        const country = String((api.mirror || {}).country || "").toUpperCase();
        const keyname = PLATE_KEYS[country];
        if (!keyname) throw Object.assign(new Error("no key needed here"), { code: "no_key" });
        const key = String(args.key || "").trim();
        if (!key || key.length > 200) throw Object.assign(new Error("bad key"), { code: "bad_key" });
        const r = await api.uiAction("test_plate_key", { key });
        if (!r || !r.ok) throw Object.assign(new Error("wrong key"), { code: "bad_key" });
        settings.set({ [keyname]: key });
        api.settingsChanged();
        result = { ok: true };
      } else if (action === "add_name") {
        // a person on the visit without a face (behind the camera, turned away): their name only - nothing is learnt
        const raw = rt.visits.raw ? rt.visits.raw(String(args.visit || "")) : null;
        const name = String(args.name || "").trim().slice(0, 60);
        if (!raw || !name) throw Object.assign(new Error("no visit or name"), { code: "no_visit" });
        const prior = addedGuess(raw.people, name);  // (the corrections log: an automatic answer had them, or nobody did)
        rt.visits.people(raw.id, [...(raw.people || []), { name, source: "manual", confidence: 1, maybe: false }], { added: true });
        if (prior) noteFix({ corrections: rt.faces.corrections, visits: rt.visits, raw, how: "add_name", prior, to: name });
        if (rt.pipeline && rt.pipeline.learnHints) rt.pipeline.learnHints(raw.id, name);
        if (rt.faces.nearMiss) rt.faces.nearMiss(raw.id, name);  // (a camera whose face just missed them: a little milder)
        result = { added: true };
      } else if (action === "correct") {
        // "Not <name>?": what this visit taught them is taken back; the right one taught (or nobody: unknown) - fixes.js
        result = await require("./fixes").correctName(rt, api, args);
      } else if (action === "fix") {
        // "Det var forkert" (the same as the notification's buttons): not that person, the car stood parked, no animal, no crossing
        result = await require("./fixes").fix(rt, api, args);
      } else if (action === "voice") {
        // "Stemme" on or off (off keeps what was learnt; "Slet stemme" deletes a person's)
        if (!rt.voices) throw new Error("no voices");
        result = { on: rt.voices.setOn(!!args.on) };
      } else if (action === "patrol") {
        // Natpatrulje's settings (its own file - like Stemme): on/off, the window, the interval, positions per camera
        if (!rt.patrol) throw new Error("no night patrol");
        result = { patrol: rt.patrol.set(args || {}) };
      } else if (action === "patrol_now") {
        // "Prøv nu": one round at once (outside the window too) - the skip rules still hold; the result comes with the next state
        if (!rt.patrol) throw new Error("no night patrol");
        if (rt.patrol.running) throw Object.assign(new Error("a round is running"), { code: "running" });
        const sn = String(args.sn || "");
        if (!rt.patrol._targets().some((c) => c.sn === sn)) throw Object.assign(new Error("pick a position first"), { code: "no_positions" });
        rt.patrol.round(sn, { force: true }).catch((e) => (rt.log || console.log)(`night patrol: ${e.message}`));
        result = { started: true };
      } else if (action === "forget_voice") {
        if (!rt.voices) throw new Error("no voices");
        result = { forgotten: rt.voices.forget(String(args.name || "")) };
      } else if (action === "delete_negative") {
        // an "Ikke X?" taken back: that face may become X again
        if (!rt.faces.bank || !rt.faces.bank.removeNegative || !rt.faces.bank.removeNegative(String(args.name || ""), String(args.id || ""))) throw new Error("not found");
      } else if (action === "delete_print") {
        // (a secondary print was never counted as taught by the integration: nothing to count down)
        const second = !!(rt.faces.bank && rt.faces.bank.isSecond && rt.faces.bank.isSecond(String(args.name || ""), String(args.id || "")));
        if (!rt.faces.bank || !rt.faces.bank.removeId(String(args.name || ""), String(args.id || ""))) throw new Error("not found");
        if (!second) api.uiAction("corrected", { from: String(args.name), to: null }).catch(() => {});
      } else if (action === "set_property") {
        // a camera or HomeBase setting (the same action the integration uses): checked against Eufy's description there
        if (!SN.test(String(args.sn || ""))) throw new Error("bad camera");
        await this.c.bridge.setProperty(args.sn, String(args.name || ""), args.value);
      } else if (action === "station_command") {
        if (!SN.test(String(args.sn || ""))) throw new Error("bad station");
        await this.c.bridge.stationCommand(args.sn, String(args.command || ""));
      } else if (action === "code") {
        await this.c.bridge.login({ code: args.code, captcha: args.captcha });
      } else {
        throw Object.assign(new Error("unknown action"), { code: "unknown" });
      }
      send(res, 200, { ok: true, result, state: this.state() });
    } catch (e) {
      send(res, 400, { ok: false, error: e.message, code: e.code || "failed" });
    }
  }

  async _frigateInfo() {
    const rtsp = this.c.rt.rtsp;
    const host = (this.c.api.mirror || {}).host || "homeassistant.local";
    if (!rtsp) return null;
    const cams = this.cameras().map((c) => ({ ...c, path: rtsp.paths[c.sn], mode: c.power === "mains" && this.c.rt.live.shouldKeep(c.sn) ? "live" : "replay" }));
    return { info: { enabled: true, user: rtsp.creds.read.user, pass: rtsp.creds.read.pass, port: rtsp.port, cameras: cams }, host };
  }

  async _frigate(res) {
    const found = await frigateSetup.detect({ fetchFn: this.fetch, haIntegration: !!(this.c.api.mirror || {}).frigate });
    const fi = await this._frigateInfo();
    const YAML = require("yaml");
    const yaml = fi ? YAML.stringify(frigateSetup.camerasConfig(fi.info, fi.host)) : null;
    send(res, 200, { ...found, rtsp_on: !!fi, yaml, cameras: fi ? fi.info.cameras.map((c) => ({ name: c.name, path: c.path, mode: c.mode })) : [],
                     backups: this.c.frigate ? this.c.frigate.backups() : [] });
  }

  async _frigateDo(what, body, res) {
    try {
      const found = await frigateSetup.detect({ fetchFn: this.fetch });
      if (!found.api) throw Object.assign(new Error("Frigate's config can't be saved from here"), { code: "no_api" });
      const fi = await this._frigateInfo();
      if (!fi && what !== "undo") throw Object.assign(new Error("turn on RTSP for Frigate first"), { code: "rtsp_off" });
      const add = fi ? frigateSetup.camerasConfig(fi.info, fi.host) : null;
      if (what === "preview") { const pv = await this.c.frigate.preview(found.base, add); send(res, 200, { diff: pv.diff }); return; }
      if (what === "apply") {
        if (!body.confirm) throw Object.assign(new Error("not confirmed"), { code: "confirm" });
        send(res, 200, await this.c.frigate.apply(found.base, add));
        return;
      }
      if (what === "undo") { send(res, 200, await this.c.frigate.undo(found.base, body.backup)); return; }
      send(res, 404, { error: "not found" });
    } catch (e) {
      send(res, 400, { error: e.message, code: e.code || "failed" });
    }
  }

  async _compreface(body, res) {
    try {
      let key = String(body.key || "").trim(), url = String(body.url || "").trim().replace(/\/+$/, "");
      if (!key) ({ key, url } = await compreSetup.connect(url, body.email, body.password, { fetchFn: this.fetch }));  // (the login isn't kept)
      // the key works: a test call
      const r = await this.fetch(`${url}/api/v1/recognition/subjects`, { headers: { "x-api-key": key }, signal: AbortSignal.timeout(8000) });
      if (r.status !== 200) throw Object.assign(new Error("CompreFace didn't take that key"), { code: "key" });
      const s = this.c.settings.get();
      this.c.settings.set({ compreface_url: url, compreface_key: key, face_engines: s.face_engines === "builtin" ? "both" : s.face_engines });
      this.c.api.settingsChanged();
      send(res, 200, { ok: true, state: this.state() });
    } catch (e) {
      send(res, 400, { ok: false, error: e.message, code: e.code || "failed" });
    }
  }
}

module.exports = { Ui, INGRESS };
