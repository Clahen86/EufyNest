"use strict";
/**
 * "Stemme" (0.33), off by default: a voice as a weak extra clue - doorbells only (the only cameras whose sound carries
 * speech: the others hear wind and the road). Never stored as sound: the clip's sound is read into memory, its speech
 * found (Silero VAD), each stretch of 2 s or more of speech turned into a voice print (3D-Speaker CAM++, 512 numbers) and
 * only the prints are kept - in DATA_DIR/voices.json.
 *
 * Several voices in one clip: the 2-s windows are clustered; two clusters too alike to be sure they are two people are
 * "ambiguous" and never learnt from.
 *
 * Learnt, never with a question:
 *  (a) a visit with exactly one person - a sure face or a name the owner gave - and exactly one clear voice: that voice is
 *      theirs (when the visit closes)
 *  (b) the owner names a visit: the same (pipeline.learnHints)
 *  (c) a voice nobody has, seen again and again (VOICE_N visits on VOICE_DAYS days) always with the same one person
 *      present and never without them: theirs - conservative, one name only
 * Used: a voice matching one person (and not another) lifts that person's "måske"/"sandsynligvis" to sure - never names
 * anyone alone, never goes against a face. The visit shows 🎤 when it helped.
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const SR = 16000;
const VAD_WIN = 512, VAD_CTX = 64;           // Silero v5+: 512 samples at 16 kHz, with the last 64 of the window before
const VAD_ON = 0.5, VAD_OFF = 0.35, VAD_MIN_S = 0.25, VAD_GAP_S = 0.3;
const MIN_SPEECH_S = 2;                       // only stretches of speech this long make a print
const WIN_S = 2, HOP_S = 1;                   // the prints' windows over a stretch
const MAX_AUDIO_S = 90;
const SAME = 0.5;                             // two windows (or a voice and a cluster) the same speaker
const AMB = 0.35;                             // two voices this alike but under SAME: can't tell - never learnt from
const MATCH = 0.55, MARGIN = 0.1;             // a voice is a person's: their best print this close, the next person this much further
const MAX_PRINTS = 20, MAX_CLUSTERS = 40, MAX_RECENT = 80;
const VOICE_N = 6, VOICE_DAYS = 3;            // (c): seen on this many visits, on this many days, always with the same one person
const CLUSTER_DAYS = 60;
const DAY = 24 * 3600e3;

// ---------- speech (Silero VAD) ----------

/** Silero's speech probability per 512-sample window. `model`: an ort.js Model. -> Float32Array */
async function vadProbs(model, pcm) {
  let state = model.tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
  const sr = model.tensor("int64", BigInt64Array.from([BigInt(SR)]), []);
  const n = Math.floor(pcm.length / VAD_WIN), out = new Float32Array(n);
  let ctx = new Float32Array(VAD_CTX);
  const x = new Float32Array(VAD_CTX + VAD_WIN);
  for (let k = 0; k < n; k++) {
    const i = k * VAD_WIN;
    x.set(ctx, 0);
    x.set(pcm.subarray(i, i + VAD_WIN), VAD_CTX);
    ctx = pcm.slice(i + VAD_WIN - VAD_CTX, i + VAD_WIN);
    const r = await model.run({ input: model.tensor("float32", Float32Array.from(x), [1, VAD_CTX + VAD_WIN]), state, sr });
    state = r.stateN;
    out[k] = r.output.data[0];
  }
  return out;
}

/** The speech stretches [[startS, endS]]: on at 0.5, off under 0.35, short gaps joined, very short bits dropped. */
function segmentsOf(probs) {
  const fd = VAD_WIN / SR, segs = [];
  let on = false, st = 0;
  for (let k = 0; k < probs.length; k++) {
    if (!on && probs[k] >= VAD_ON) { on = true; st = k; } else if (on && probs[k] < VAD_OFF) { on = false; segs.push([st, k]); }
  }
  if (on) segs.push([st, probs.length]);
  const m = [];
  for (const g of segs) { if (m.length && (g[0] - m[m.length - 1][1]) * fd < VAD_GAP_S) m[m.length - 1][1] = g[1]; else m.push([...g]); }
  return m.filter((g) => (g[1] - g[0]) * fd >= VAD_MIN_S).map((g) => [Math.round(g[0] * fd * 100) / 100, Math.round(g[1] * fd * 100) / 100]);
}

// ---------- the front end: Kaldi's 80-bin log mel filter bank (as 3D-Speaker and sherpa-onnx compute it) ----------

const FL = 400, FS = 160, NFFT = 512, NMEL = 80;
let MEL = null, WIN = null;
const mel = (f) => 1127 * Math.log(1 + f / 700);
function banks() {
  if (MEL) return MEL;
  const lo = mel(20), hi = mel(SR / 2), d = (hi - lo) / (NMEL + 1), bw = SR / NFFT;
  MEL = [];
  for (let m = 0; m < NMEL; m++) {
    const l = lo + m * d, c = l + d, r = c + d, w = new Float32Array(NFFT / 2);
    let first = -1, last = -1;
    for (let i = 0; i < NFFT / 2; i++) {
      const x = mel(i * bw);
      if (x > l && x < r) { w[i] = x <= c ? (x - l) / (c - l) : (r - x) / (r - c); if (first < 0) first = i; last = i; }
    }
    MEL.push({ w, first, last });
  }
  WIN = new Float32Array(FL);
  for (let i = 0; i < FL; i++) WIN[i] = Math.pow(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FL - 1)), 0.85);  // (Povey's window)
  return MEL;
}

/** In-place radix-2 FFT (re, im of length NFFT). */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const p = i + k, q = p + len / 2;
        const tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/** The samples [from, to) as fbank frames, each dim's mean over the stretch taken off. -> {data: Float32Array T*80, T} */
function fbank(pcm, from = 0, to = pcm.length) {
  const B = banks(), n = to - from;
  const T = n >= FL ? 1 + Math.floor((n - FL) / FS) : 0;
  const data = new Float32Array(T * NMEL), re = new Float64Array(NFFT), im = new Float64Array(NFFT), fr = new Float64Array(FL);
  for (let t = 0; t < T; t++) {
    const o = from + t * FS;
    let mean = 0;
    for (let i = 0; i < FL; i++) { fr[i] = pcm[o + i]; mean += fr[i]; }
    mean /= FL;
    for (let i = 0; i < FL; i++) fr[i] -= mean;
    for (let i = FL - 1; i > 0; i--) fr[i] -= 0.97 * fr[i - 1];
    fr[0] -= 0.97 * fr[0];
    re.fill(0); im.fill(0);
    for (let i = 0; i < FL; i++) re[i] = fr[i] * WIN[i];
    fft(re, im);
    for (let m = 0; m < NMEL; m++) {
      const { w, first, last } = B[m];
      let e = 0;
      for (let i = first; i >= 0 && i <= last; i++) e += w[i] * (re[i] * re[i] + im[i] * im[i]);
      data[t * NMEL + m] = Math.log(Math.max(e, 1.1920929e-7));
    }
  }
  if (T) {
    for (let m = 0; m < NMEL; m++) {
      let s = 0;
      for (let t = 0; t < T; t++) s += data[t * NMEL + m];
      s /= T;
      for (let t = 0; t < T; t++) data[t * NMEL + m] -= s;
    }
  }
  return { data, T };
}

// ---------- prints and voices ----------

const norm = (v) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1; return Float32Array.from(v, (x) => x / s); };
function cos(a, b) { let s = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } return na && nb ? s / Math.sqrt(na * nb) : 0; }
const mean = (list) => { const out = new Float32Array(list[0].length); for (const v of list) for (let i = 0; i < v.length; i++) out[i] += v[i]; return norm(out); };
const r4 = (v) => Array.from(v, (x) => Math.round(x * 1e4) / 1e4);

/** The windows of every stretch of 2 s or more: [{s, e}] (each WIN_S long, HOP_S apart; a shorter rest: the stretch's end). */
function windowsOf(segs) {
  const out = [];
  for (const [s, e] of segs) {
    if (e - s < MIN_SPEECH_S) continue;
    for (let a = s; a + WIN_S <= e + 1e-6; a += HOP_S) out.push({ s: a, e: Math.min(e, a + WIN_S) });
    const last = out[out.length - 1];
    if (last && e - last.e > HOP_S / 2) out.push({ s: Math.max(s, e - WIN_S), e });
  }
  return out;
}

/**
 * The windows' prints (`p`; `s`, `e` their seconds) clustered into voices (average linkage, joined while at least SAME alike). Two voices alike but
 * under SAME: both ambiguous. -> [{e: Float32Array, sec, n, amb}]
 */
function voicesOf(wins) {
  let cl = wins.map((w) => ({ m: [w], e: norm(w.p) }));
  const sim = (a, b) => { let s = 0; for (const x of a.m) for (const y of b.m) s += cos(x.p, y.p); return s / (a.m.length * b.m.length); };
  for (;;) {
    let best = -2, bi = -1, bj = -1;
    for (let i = 0; i < cl.length; i++) for (let j = i + 1; j < cl.length; j++) { const s = sim(cl[i], cl[j]); if (s > best) { best = s; bi = i; bj = j; } }
    if (bi < 0 || best < SAME) break;
    const m = [...cl[bi].m, ...cl[bj].m];
    cl = cl.filter((_c, k) => k !== bi && k !== bj);
    cl.push({ m, e: mean(m.map((x) => x.p)) });
  }
  const out = cl.map((c) => {
    // (the seconds it spoke: the windows' union)
    const iv = c.m.map((w) => [w.s, w.e]).sort((a, b) => a[0] - b[0]);
    let sec = 0, end = -1;
    for (const [s, e] of iv) { if (s > end) { sec += e - s; end = e; } else if (e > end) { sec += e - end; end = e; } }
    return { e: c.e, sec: Math.round(sec * 10) / 10, n: c.m.length, amb: false };
  });
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
    const s = cos(out[i].e, out[j].e);
    if (s >= AMB) { out[i].amb = true; out[j].amb = true; }
  }
  return out.sort((a, b) => b.sec - a.sec);
}

/**
 * One clip's sound (16 kHz mono float) -> {speech_s, longest_s, voices, vad_ms, spk_ms}. `vad`, `spk`: ort.js Models.
 * The speaker model runs only when a stretch of 2 s or more was found.
 */
async function analyse(pcm, vad, spk) {
  const t0 = Date.now();
  const a = pcm.length > MAX_AUDIO_S * SR ? pcm.subarray(0, MAX_AUDIO_S * SR) : pcm;
  const segs = segmentsOf(await vadProbs(vad, a));
  const vadMs = Date.now() - t0;
  const speech = segs.reduce((s, g) => s + g[1] - g[0], 0), longest = segs.reduce((m, g) => Math.max(m, g[1] - g[0]), 0);
  const wins = windowsOf(segs);
  if (!wins.length || !spk) return { speech_s: Math.round(speech * 10) / 10, longest_s: Math.round(longest * 10) / 10, voices: [], vad_ms: vadMs, spk_ms: 0 };
  const t1 = Date.now();
  for (const w of wins) {
    const { data, T } = fbank(a, Math.floor(w.s * SR), Math.min(a.length, Math.ceil(w.e * SR)));
    const r = await spk.run({ x: spk.tensor("float32", data, [1, T, NMEL]) });
    w.p = norm(Object.values(r)[0].data);  // (the window's print; s, e: its seconds)
  }
  return { speech_s: Math.round(speech * 10) / 10, longest_s: Math.round(longest * 10) / 10, voices: voicesOf(wins), vad_ms: vadMs, spk_ms: Date.now() - t1 };
}

// ---------- the household's voices ----------

class Voices {
  constructor({ dataDir = null, now = Date.now, day = null } = {}) {
    this.file = dataDir ? path.join(dataDir, "voices.json") : null;
    this.now = now;
    this.day = day || ((ms) => new Date(ms).toISOString().slice(0, 10));
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch (_e) { raw = null; }
    const ok = raw && raw.v === 1;
    this.s = { v: 1, on: !!(ok && raw.on), people: ok && raw.people ? raw.people : {}, clusters: ok && Array.isArray(raw.clusters) ? raw.clusters : [],
               recent: ok && raw.recent ? raw.recent : {} };
    this._t = null;
  }

  _save() {
    if (!this.file) return;
    try { fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s), { mode: 0o600 }); fs.renameSync(`${this.file}.tmp`, this.file); } catch (_e) { /* next time */ }
  }
  _saveSoon() {
    if (!this.file || this._t) return;
    this._t = setTimeout(() => { this._t = null; this._save(); }, 2000);
    if (this._t.unref) this._t.unref();
  }
  stop() { if (this._t) { clearTimeout(this._t); this._t = null; this._save(); } }

  on() { return !!this.s.on; }
  /** On/off (the page's switch). Off keeps what was learnt (each person's "Slet stemme" deletes it). */
  setOn(on) { this.s.on = !!on; this._save(); return this.on(); }
  /** {on, people: {name: prints}} for the page. */
  summary() { return { on: this.on(), people: Object.fromEntries(Object.entries(this.s.people).map(([n, p]) => [n, (p.prints || []).length])) }; }

  /** "Slet stemme": a person's voice prints gone (and their part in the voices being watched). */
  forget(name) {
    const had = !!this.s.people[name];
    delete this.s.people[name];
    for (const c of this.s.clusters) delete (c.with || {})[name];
    for (const r of Object.values(this.s.recent)) r.learnt = (r.learnt || []).filter((n) => n !== name);
    this._save();
    return had;
  }

  rename(from, to) {
    if (!this.s.people[from] || !to) return false;
    this.s.people[to] = { prints: [...((this.s.people[to] || {}).prints || []), ...this.s.people[from].prints].slice(-MAX_PRINTS) };
    delete this.s.people[from];
    this._save();
    return true;
  }

  /** The best person for a voice: {name, sim} when their print is MATCH close and the next person MARGIN further - else null. */
  match(e) {
    const by = [];
    for (const [name, p] of Object.entries(this.s.people)) {
      let best = -1;
      for (const x of p.prints || []) best = Math.max(best, cos(e, x.e));
      if (best > -1) by.push({ name, sim: best });
    }
    by.sort((a, b) => b.sim - a.sim);
    if (!by.length || by[0].sim < MATCH) return null;
    if (by[1] && by[0].sim - by[1].sim < MARGIN) return null;
    return { name: by[0].name, sim: Math.round(by[0].sim * 1000) / 1000 };
  }

  /** A clip's voices kept with its visit (memory and voices.json: prints only), joined with the visit's earlier ones. */
  add(visitId, sn, res) {
    if (!res || !(res.voices || []).length) return this.s.recent[visitId] || null;
    const r = this.s.recent[visitId] || (this.s.recent[visitId] = { at: this.now(), sn, voices: [], learnt: [], counted: [] });
    for (const v of res.voices) {
      const same = r.voices.find((x) => cos(x.e, v.e) >= SAME);
      if (same) { same.e = r4(mean([Float32Array.from(same.e), v.e])); same.sec = Math.round((same.sec + v.sec) * 10) / 10; same.amb = same.amb || v.amb; }
      else r.voices.push({ e: r4(v.e), sec: v.sec, amb: !!v.amb });
    }
    // (two voices of the visit alike, from different clips: both ambiguous now)
    for (let i = 0; i < r.voices.length; i++) for (let j = i + 1; j < r.voices.length; j++) {
      if (cos(r.voices[i].e, r.voices[j].e) >= AMB) { r.voices[i].amb = true; r.voices[j].amb = true; }
    }
    const ids = Object.keys(this.s.recent);
    if (ids.length > MAX_RECENT) for (const id of ids.sort((a, b) => this.s.recent[a].at - this.s.recent[b].at).slice(0, ids.length - MAX_RECENT)) delete this.s.recent[id];
    this._saveSoon();
    return r;
  }

  /** The visit's clear voices matched: [{name, sim}] (one per voice that matched someone). */
  matches(visitId) {
    const r = this.s.recent[visitId];
    if (!r) return [];
    return r.voices.filter((v) => !v.amb).map((v) => this.match(Float32Array.from(v.e))).filter(Boolean);
  }

  /**
   * The visit's people with the voice's help: a "maybe"/"sandsynligvis" person whose voice matched is sure, marked voice -
   * only when no sure face on the visit says otherwise (a face names someone else and the visit had one person) and never
   * a name added. -> the new list, or null when nothing changed
   */
  lift(visitId, people, crowd = 0) {
    const m = this.matches(visitId);
    if (!m.length || !Array.isArray(people)) return null;
    const faces = new Set(people.filter((p) => p && p.name && !p.maybe && p.source !== "hints").map((p) => p.name));
    let changed = false;
    const out = people.map((p) => {
      if (!p || !p.name || !p.maybe) return p;
      const hit = m.find((x) => x.name === p.name);
      if (!hit) return p;
      // (one person on the visit and a sure face names someone else: the face wins)
      if (crowd <= 1 && [...faces].some((n) => n !== p.name)) return p;
      changed = true;
      return { ...p, maybe: false, voice: true, voice_sim: hit.sim };
    });
    return changed ? out : null;
  }

  _learn(name, e, visitId, how) {
    const p = this.s.people[name] || (this.s.people[name] = { prints: [] });
    if (p.prints.some((x) => x.v === visitId)) return false;
    p.prints.push({ e: r4(e), v: visitId, at: this.now(), how });
    // (full: an older co-occurrence print goes first - the ones from a sure face or a given name stay)
    while (p.prints.length > MAX_PRINTS) {
      const i = p.prints.findIndex((x) => x.how === "cooccur");
      p.prints.splice(i >= 0 ? i : 0, 1);
    }
    const r = this.s.recent[visitId];
    if (r) r.learnt = [...new Set([...(r.learnt || []), name])];
    this._saveSoon();
    console.log(`voice: a voice learnt (${how}) - ${p.prints.length} print${p.prints.length === 1 ? "" : "s"} for that person`);
    return true;
  }

  /** (a)/(b): exactly one person, exactly one clear voice - and it isn't someone else's. -> true when learnt */
  _one(visitId, name, crowd) {
    const r = this.s.recent[visitId];
    if (!r || !name || crowd > 1) return false;
    if (r.voices.length !== 1 || r.voices[0].amb) return false;
    const e = Float32Array.from(r.voices[0].e);
    const m = this.match(e);
    if (m && m.name !== name) return false;  // (it sounds like someone else: nothing learnt)
    return this._learn(name, e, visitId, "alone");
  }

  /** (b) the owner named the visit `name` (crowd: the most people in one frame). */
  learnNamed(visitId, name, crowd = 1) {
    if (!this.on()) return false;
    return this._one(visitId, name, crowd);
  }

  /** What this visit taught `name` taken back ("Ikke X?"). */
  unlearn(visitId, name) {
    const p = this.s.people[name];
    if (!p) return 0;
    const n = p.prints.length;
    p.prints = p.prints.filter((x) => x.v !== visitId);
    if (!p.prints.length) delete this.s.people[name];
    if (n !== (p.prints || []).length) this._saveSoon();
    return n - (p.prints || []).length;
  }

  /**
   * The visit closed (`sure`: the sure names on it - a face or the owner's; `crowd`): (a) one person and one voice -
   * learnt; (c) each clear voice nobody has, watched with who was there - given to the one person always present once seen
   * often enough. -> {learnt: [names], assigned: [names]}
   */
  closed(visitId, sure, crowd = 0) {
    const out = { learnt: [], assigned: [] };
    const r = this.s.recent[visitId];
    if (!this.on() || !r || !r.voices.length) return out;
    const names = [...new Set(sure || [])];
    if (names.length === 1 && this._one(visitId, names[0], crowd)) out.learnt.push(names[0]);
    const now = this.now(), day = this.day(now);
    for (const v of r.voices) {
      if (v.amb) continue;
      const e = Float32Array.from(v.e);
      if (this.match(e)) continue;  // (someone's already)
      let c = this.s.clusters.find((x) => cos(Float32Array.from(x.c), e) >= SAME);
      if (!c) { c = { id: crypto.randomBytes(4).toString("hex"), c: r4(e), n: 0, days: [], with: {}, at: now }; this.s.clusters.push(c); }
      if ((r.counted || []).includes(c.id)) continue;
      r.counted = [...(r.counted || []), c.id];
      c.c = r4(mean([Float32Array.from(c.c), e]));
      c.n += 1;
      c.at = now;
      if (!c.days.includes(day)) c.days = [...c.days, day].slice(-30);
      for (const n of names) c.with[n] = (c.with[n] || 0) + 1;
      // always with the same one person, never without them - and nobody else always there too
      const always = Object.entries(c.with).filter(([, k]) => k === c.n).map(([n]) => n);
      if (c.n >= VOICE_N && c.days.length >= VOICE_DAYS && always.length === 1) {
        if (this._learn(always[0], Float32Array.from(c.c), visitId, "cooccur")) out.assigned.push(always[0]);
        this.s.clusters = this.s.clusters.filter((x) => x !== c);
      }
    }
    this.s.clusters = this.s.clusters.filter((x) => now - x.at < CLUSTER_DAYS * DAY).sort((a, b) => b.at - a.at).slice(0, MAX_CLUSTERS);
    this._saveSoon();
    return out;
  }
}

module.exports = { Voices, analyse, vadProbs, segmentsOf, fbank, fft, windowsOf, voicesOf, cos, norm,
                   SAME, AMB, MATCH, MARGIN, MIN_SPEECH_S, VOICE_N, VOICE_DAYS, SR, NMEL };
