"use strict";
/**
 * The household layer on top of a body print (re-ID): learnt from the prints of visits whose name was sure, it tells THIS
 * household's people apart better than the model alone.
 *  - WCCN (within-class covariance normalisation): the prints are centred and whitened by how much each person varies
 *    between their own visits (shrunk 0.3 towards the plain average), so what changes for one person (light, side, a
 *    coat) counts less, and what tells two people apart counts more.
 *  - nuisance directions ("nuis5"): the 5 directions in which the same person varies most are taken out - a second,
 *    stricter view, used only to agree before a body print may give a sure name.
 *  - the answer: the closest person, when the likeness is above the highest likeness two DIFFERENT people of the household
 *    ever had (in other visits), and ahead of the next person by 0.67 x the spread of those different-person likenesses.
 *    Every threshold comes from the household's own prints - none fixed for every camera and house.
 * Test 3 (2026-12-29, 24 clips of 14 sure visits, 5 people, leave-one-visit-out - the layer and its threshold learnt only
 * from the other visits): SigLIP2 int8 raw AUC 0.844 -> with WCCN 0.973 (20 right / 2 wrong / 2 no answer of 24),
 * nuis5 18/0/6; already from 1 sure visit per person AUC 0.92. OSNet-AIN raw 0.713 -> with WCCN 0.854 (15/3/6), only from
 * ~2 visits per person (1 visit: 0.75, as raw) - so OSNet is never more than "sandsynligvis". LDA gave more answers but
 * many wrong (16/7/1) - not used. No "unlike" threshold: the same person on another camera can be very low.
 * Cheap: one fit when the prints change (at most ~0.4 s, 10 people with 30 prints each), then a dot product per print.
 */

const SHRINK = 0.3, NUIS = 5, LEAD = 0.67, MAX_FIT = 150;  // (150 prints: fit + both views ~0.4 s at worst, 10 people x 30 prints; 300 took ~2 s)

function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
function unit(v) { const n = Math.sqrt(dot(v, v)) || 1; return Float64Array.from(v, (x) => x / n); }

/** A symmetric matrix (n x n, rows) -> {values, vectors (columns as rows: vectors[k] is the k-th)} by cyclic Jacobi. */
function eigen(m) {
  const n = m.length, a = m.map((r) => Float64Array.from(r)), v = Array.from({ length: n }, (_x, i) => { const r = new Float64Array(n); r[i] = 1; return r; });
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0, diag = 0;
    for (let i = 0; i < n; i++) { diag += a[i][i] * a[i][i]; for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j]; }
    if (off <= 1e-22 * (diag || 1)) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      const apq = a[p][q];
      if (Math.abs(apq) < 1e-300) continue;
      const th = (a[q][q] - a[p][p]) / (2 * apq);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
      for (let k = 0; k < n; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
      for (let k = 0; k < n; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq; }
    }
  }
  const values = a.map((r, i) => r[i]);
  const order = values.map((_x, i) => i).sort((x, y) => values[y] - values[x]);
  return { values: order.map((i) => values[i]), vectors: order.map((i) => Float64Array.from(v, (r) => r[i])) };
}

/**
 * The layer from labelled prints [{name, p}] -> {mean, dirs, gain, lambda, nuis} | null (no print).
 * Only persons with 2+ prints say how one person varies; with none, it's only centred (the plain cosine, centred).
 */
function fit(items, { shrink = SHRINK, nuis = NUIS } = {}) {
  const list = (items || []).filter((x) => x && x.name && x.p && x.p.length);
  if (!list.length) return null;
  const d = list[0].p.length;
  const by = new Map();
  for (const x of list) { if (x.p.length !== d) continue; if (!by.has(x.name)) by.set(x.name, []); by.get(x.name).push(x.p); }
  const each = Math.max(2, Math.floor(MAX_FIT / by.size));  // (at most ~150 prints in the fit: each person's newest)
  for (const [name, ps] of by) by.set(name, ps.slice(-each));
  const means = new Map(), mean = new Float64Array(d);
  for (const [name, ps] of by) {
    const m = new Float64Array(d);
    for (const p of ps) for (let i = 0; i < d; i++) m[i] += p[i] / ps.length;
    means.set(name, m);
    for (let i = 0; i < d; i++) mean[i] += m[i] / by.size;
  }
  // each print's difference from its own person's average (only persons seen 2+ times)
  const rows = [];
  for (const [name, ps] of by) if (ps.length > 1) for (const p of ps) rows.push(Float64Array.from(p, (x, i) => x - means.get(name)[i]));
  let trace = 0;
  for (const r of rows) trace += dot(r, r);
  if (!rows.length || trace <= 1e-12) return { mean, dirs: [], gain: [], lambda: 1, nuis: [], d };
  trace /= rows.length;                       // tr(Sw), Sw = (1/N) sum r r^T
  const lambda = (shrink * trace) / d;        // S = (1-shrink) Sw + lambda I
  const k = (1 - shrink) / rows.length;
  // Sw's own directions from the small N x N table of dot products (N prints, not 512 x 512)
  const gram = rows.map((a) => rows.map((b) => dot(a, b) * k));
  const { values, vectors } = eigen(gram);
  const dirs = [], gain = [];
  values.forEach((s, j) => {
    if (s <= 1e-9 * values[0]) return;
    const v = new Float64Array(d);
    for (let r = 0; r < rows.length; r++) { const c = vectors[j][r] * Math.sqrt(k); if (c) for (let i = 0; i < d; i++) v[i] += c * rows[r][i]; }
    const n = Math.sqrt(dot(v, v)) || 1;
    for (let i = 0; i < d; i++) v[i] /= n;
    dirs.push(v);
    gain.push(1 / Math.sqrt(s + lambda) - 1 / Math.sqrt(lambda));  // S^-1/2 along that direction, beyond lambda^-1/2
  });
  return { mean, dirs, gain, lambda, nuis: dirs.slice(0, nuis), d };
}

/** A print in the layer's space (unit length): "wccn" whitened, "nuis" with the nuisance directions out, "raw" as it is. */
function apply(layer, p, how = "wccn") {
  if (how === "raw" || !layer) return unit(p);
  const z = Float64Array.from(p, (x, i) => x - layer.mean[i]);
  if (how === "nuis") {
    for (const v of layer.nuis) { const c = dot(v, z); for (let i = 0; i < z.length; i++) z[i] -= c * v[i]; }
    return unit(z);
  }
  const y = Float64Array.from(z, (x) => x / Math.sqrt(layer.lambda));
  layer.dirs.forEach((v, j) => { const c = dot(v, z) * layer.gain[j]; for (let i = 0; i < y.length; i++) y[i] += c * v[i]; });
  return unit(y);
}

/**
 * The household's threshold from its prints in one space: the highest likeness between two different people (prints of
 * different visits) and the spread of those likenesses. -> {top, spread, pairs}
 */
function limits(gallery) {
  let top = -1, n = 0, s = 0, s2 = 0;
  for (let i = 0; i < gallery.length; i++) for (let j = i + 1; j < gallery.length; j++) {
    const a = gallery[i], b = gallery[j];
    if (a.name === b.name || (a.visit && a.visit === b.visit)) continue;
    const c = dot(a.y, b.y);
    top = Math.max(top, c); n += 1; s += c; s2 += c * c;
  }
  const m = n ? s / n : 0;
  return { top, spread: n ? Math.sqrt(Math.max(0, s2 / n - m * m)) : 0, pairs: n };
}

/** Each person's closest likeness to a print in that space, best first. -> [{name, sim}] */
function closest(gallery, y, skipVisit = null) {
  const best = new Map();
  for (const g of gallery) {
    if (skipVisit && g.visit === skipVisit) continue;
    const c = dot(g.y, y);
    if (!best.has(g.name) || c > best.get(g.name)) best.set(g.name, c);
  }
  return [...best].map(([name, sim]) => ({ name, sim })).sort((a, b) => b.sim - a.sim);
}

/**
 * The household layer for one body model: prints [{name, p, visit}] -> a decider. decide(print) -> {name, sim, lead,
 * need} | null; floors keep the threshold sane with few prints (never below `floor`, a lead never below `minLead`).
 */
class Layer {
  constructor(items, { floor = 0.2, minLead = 0.05, minPairs = 3 } = {}) {
    this.items = (items || []).filter((x) => x && x.name && x.p && x.p.length);
    this.opts = { floor, minLead, minPairs };
    this.layer = fit(this.items);
    this.spaces = {};
  }

  _space(how) {
    if (!this.spaces[how]) {
      const gallery = this.items.map((x) => ({ name: x.name, visit: x.visit, y: apply(this.layer, x.p, how) }));
      this.spaces[how] = { gallery, ...limits(gallery) };
    }
    return this.spaces[how];
  }

  /** Who the print is in one space ("wccn", "nuis", "raw"), by the household's own threshold - or null. */
  decide(p, how = "wccn", { skipVisit = null } = {}) {
    if (!p || !this.items.length) return null;
    const sp = this._space(how);
    if (sp.pairs < this.opts.minPairs) return null;  // (a household with too few prints of different people can't say)
    const [a, b] = closest(sp.gallery, apply(this.layer, p, how), skipVisit);
    if (!a || !b) return null;
    const need = Math.max(this.opts.floor, sp.top), lead = Math.max(this.opts.minLead, LEAD * sp.spread);
    if (a.sim <= need || a.sim - b.sim < lead) return null;
    return { name: a.name, sim: Math.round(a.sim * 1000) / 1000, lead: Math.round((a.sim - b.sim) * 1000) / 1000, need: Math.round(need * 1000) / 1000 };
  }

  /** A person's best raw cosine to the print (both unit length as the models give them). */
  rawBest(p, name) {
    let m = -1;
    for (const x of this.items) if (x.name === name) m = Math.max(m, dot(x.p, p));
    return m;
  }
}

module.exports = { Layer, fit, apply, limits, closest, eigen, SHRINK, NUIS, LEAD };
