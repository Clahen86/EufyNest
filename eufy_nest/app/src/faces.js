"use strict";
/**
 * Faces - off unless turned on, and only on the cameras whose switch is on.
 *
 * Two sources: Eufy's own face recognition (the HomeBase's "familiar faces": a name on the person event, "Unknown"
 * otherwise) and, if set up, CompreFace (self-hosted): the person in the visit's best frames is cropped and sent to its
 * recognize endpoint - at most 3 per visit, the largest first. A face goes nowhere else, and is kept only as long as its
 * clip (it is deleted with it).
 *
 * Combined: Eufy's name first; CompreFace when Eufy has none; both with a name and different - the higher confidence
 * (Eufy's counts as 0.9). A match just under the threshold (within 0.1) is "maybe <name>". No name: unknown person.
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");

const EUFY_CONFIDENCE = 0.9;
const MAX_CROPS = 3;
const MAYBE_BAND = 0.1;

/** Eufy's person name: a real one, or null ("Unknown", empty). */
function eufyName(n) {
  const s = String(n || "").trim();
  return s && !/^unknown$/i.test(s) ? s : null;
}

/** One CompreFace answer -> {name, confidence, maybe} | null, by the threshold. */
function cfMatch(subjects, threshold) {
  const top = (subjects || []).slice().sort((a, b) => (b.similarity || 0) - (a.similarity || 0))[0];
  if (!top || !top.subject) return null;
  const sim = Number(top.similarity) || 0;
  if (sim >= threshold) return { name: top.subject, confidence: sim, maybe: false };
  if (sim >= threshold - MAYBE_BAND) return { name: top.subject, confidence: sim, maybe: true };
  return null;
}

/**
 * The visit's people: [{name, source, confidence, maybe}] - one per name; unknown faces as {name: null}.
 * eufyNames: the names on the visit's person events; cf: CompreFace matches ({name, confidence, maybe} | null per crop).
 */
function combine(eufyNames, cf) {
  const people = new Map();
  const add = (p) => {
    const was = people.get(p.name);
    if (!was || (was.maybe && !p.maybe) || (was.maybe === p.maybe && p.confidence > was.confidence)) people.set(p.name, p);
  };
  const eufy = [...new Set((eufyNames || []).map(eufyName).filter(Boolean))];
  for (const n of eufy) add({ name: n, source: "eufy", confidence: EUFY_CONFIDENCE, maybe: false });
  let unknown = 0;
  for (const m of cf || []) {
    if (!m) { unknown += 1; continue; }
    // a CompreFace name that Eufy contradicts (Eufy named one person, CompreFace another): the higher confidence wins
    if (eufy.length === 1 && m.name !== eufy[0]) {
      if (m.maybe || m.confidence <= EUFY_CONFIDENCE) continue;
      people.delete(eufy[0]);
    }
    add({ name: m.name, source: "compreface", confidence: Math.round(m.confidence * 100) / 100, maybe: m.maybe });
  }
  const out = [...people.values()];
  if (!out.length && (unknown || (eufyNames || []).length)) out.push({ name: null, source: unknown ? "compreface" : "eufy", confidence: 0, maybe: false });
  return out;
}

/** The person's crops to send: the largest boxes first, at most MAX_CROPS - from the visit's per-clip best person hits. */
function pickCrops(hits, max = MAX_CROPS) {
  return (hits || []).filter((h) => h && h.box && h.file).sort((a, b) => b.area - a.area).slice(0, max);
}

class Faces {
  /**
   * @param {object} opts  store (ClipStore), ffmpeg, fetchFn (tests), cropFn (tests: (frameFile, box, out) -> bool)
   */
  constructor({ store, ffmpeg = "ffmpeg", fetchFn = fetch, cropFn = null } = {}) {
    this.store = store;
    this.ffmpeg = ffmpeg;
    this.fetch = fetchFn;
    this._crop = cropFn;
    this.cfg = { enabled: false, url: null, key: null, threshold: 0.85, cameras: {} };  // from Home Assistant, never kept on disk
    this.byVisit = new Map();  // visit -> {eufy: [names], sent: n, matches: [], crops: [files]}
  }

  /** Home Assistant's settings: on/off, CompreFace (url + key), threshold, and which cameras may. */
  configure(c) {
    this.cfg = { enabled: !!c.enabled, url: c.url ? String(c.url).replace(/\/+$/, "") : null, key: c.key || null,
                 threshold: Number(c.threshold) > 0 ? Number(c.threshold) : 0.85, cameras: { ...(c.cameras || {}) } };
  }

  allowed(sn) { return this.cfg.enabled && this.cfg.cameras[sn] !== false; }

  _v(visit) {
    if (!this.byVisit.has(visit)) this.byVisit.set(visit, { eufy: [], sent: 0, matches: [], crops: [] });
    if (this.byVisit.size > 50) this.byVisit.delete(this.byVisit.keys().next().value);
    return this.byVisit.get(visit);
  }

  /** Eufy's own name on a person event (only when faces are on for that camera). */
  eufy(visit, sn, name) {
    if (!visit || !this.allowed(sn) || name === undefined) return null;
    this._v(visit).eufy.push(name);
    return this.people(visit);
  }

  /** After a clip's detection: its person crop to CompreFace (if set up), within the visit's MAX_CROPS. */
  async clip(visit, sn, hits) {
    if (!visit || !this.allowed(sn) || !this.cfg.url || !this.cfg.key) return null;
    const v = this._v(visit);
    for (const h of pickCrops(hits, MAX_CROPS - v.sent)) {
      const out = this.store.file(`${h.file}-face`, "jpg");
      if (!out || !(await this.crop(this.store.file(h.file, "jpg"), h.box, out))) continue;
      v.sent += 1;
      v.crops.push(`${h.file}-face`);
      v.matches.push(await this.recognize(out));
    }
    return this.people(visit);
  }

  people(visit) {
    const v = this.byVisit.get(visit);
    return v ? combine(v.eufy, v.matches) : [];
  }

  /** The upper part of the person's box (where the face is), a little wider: CompreFace finds the face in it. */
  crop(frame, box, out) {
    if (this._crop) return this._crop(frame, box, out);
    if (!frame || !fs.existsSync(frame)) return Promise.resolve(false);
    const [y0, x0, y1, x1] = box;
    const w = Math.min(1, (x1 - x0) * 1.2), h = Math.min(1, (y1 - y0) * 0.55);
    const x = Math.max(0, Math.min(1 - w, x0 - (x1 - x0) * 0.1)), y = Math.max(0, y0 - (y1 - y0) * 0.05);
    const f = (n) => n.toFixed(4);
    return new Promise((ok) => {
      const p = spawn(this.ffmpeg, ["-v", "error", "-y", "-i", frame, "-vf", `crop=iw*${f(w)}:ih*${f(h)}:iw*${f(x)}:ih*${f(y)}`, "-q:v", "3", out], { stdio: "ignore" });
      try { os.setPriority(p.pid, 19); } catch (_e) { /* fine */ }
      p.on("exit", (code) => ok(code === 0));
      p.on("error", () => ok(false));
    });
  }

  async _post(path, form, extra = {}) {
    const r = await this.fetch(`${this.cfg.url}${path}`, { method: "POST", headers: { "x-api-key": this.cfg.key, ...extra }, body: form,
                                                         signal: AbortSignal.timeout(15e3) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }

  /** CompreFace's recognize: the best subject of the face it finds in the crop -> a match by the threshold, or null. */
  async recognize(file) {
    try {
      const form = new FormData();
      form.append("file", new Blob([fs.readFileSync(file)], { type: "image/jpeg" }), "face.jpg");
      const r = await this._post("/api/v1/recognition/recognize?limit=1&prediction_count=1&det_prob_threshold=0.8", form);
      const face = ((r.body && r.body.result) || [])[0];
      return face ? cfMatch(face.subjects, this.cfg.threshold) : null;
    } catch (_e) {
      return null;
    }
  }

  /** teach_face: the visit's best person crop added to the subject (made if missing). */
  async teach(visit, name, bestHits) {
    if (!this.cfg.url || !this.cfg.key) throw new Error("CompreFace isn't set up");
    const v = this._v(visit);
    let file = v.crops[0] && this.store.file(v.crops[0], "jpg");
    if (!file || !fs.existsSync(file)) {
      const h = pickCrops(bestHits, 1)[0];
      if (!h) throw new Error("no person in this visit (or its clip is gone)");
      file = this.store.file(`${h.file}-face`, "jpg");
      if (!(await this.crop(this.store.file(h.file, "jpg"), h.box, file))) throw new Error("the picture is gone");
    }
    const subject = String(name).trim().slice(0, 60);
    if (!subject) throw new Error("no name");
    await this._post("/api/v1/recognition/subjects", JSON.stringify({ subject }), { "content-type": "application/json" });  // (exists: fine)
    const form = new FormData();
    form.append("file", new Blob([fs.readFileSync(file)], { type: "image/jpeg" }), "face.jpg");
    const r = await this._post(`/api/v1/recognition/faces?subject=${encodeURIComponent(subject)}`, form);
    if (r.status >= 300) throw new Error(`CompreFace: ${r.status}`);
    return { subject };
  }
}

module.exports = { Faces, combine, cfMatch, eufyName, pickCrops, EUFY_CONFIDENCE, MAX_CROPS };
