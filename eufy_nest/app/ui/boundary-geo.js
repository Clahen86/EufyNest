/* EufyNest - the boundary line ("Grænse"): its geometry, shared by the add-on (require) and the page (window.BoundaryGeo).
 *
 * A line is {points: [[x, y], ...] (2 or more, 0..1 on the camera's picture, x across, y down), out: 1 | -1}. Its "out"
 * side is the side a point is on when cross(a, b, p) has the sign `out` against the segment a -> b it is nearest to.
 * A person's feet (their box's bottom centre) frame by frame - [x, y] or null (no box, or the line not usable on that
 * frame) - cross the line where the step from one frame's feet to the next goes through one of its segments.
 */
(function (root, factory) {
  const m = factory();
  if (typeof module === "object" && module.exports) module.exports = m;
  else root.BoundaryGeo = m;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const DEAD = 0.02;  // feet this close to the line (share of the picture): not clearly on one side

  const cross = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

  /** The step p -> q through the segment a -> b: where along the segment (u, 0..1), or null when it doesn't. */
  function hit(p, q, a, b) {
    const r = [q[0] - p[0], q[1] - p[1]], s = [b[0] - a[0], b[1] - a[1]];
    const d = r[0] * s[1] - r[1] * s[0];
    if (Math.abs(d) < 1e-12) return null;
    const ap = [a[0] - p[0], a[1] - p[1]];
    const t = (ap[0] * s[1] - ap[1] * s[0]) / d, u = (ap[0] * r[1] - ap[1] * r[0]) / d;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? u : null;
  }

  /**
   * The step p -> q over the whole line: +1 (into the + side), -1, or 0 (not through it, or back and forth over a bend).
   * Through a bend point it counts once (each segment's end belongs to the next one).
   */
  function stepCross(p, q, pts) {
    let net = 0;
    for (let k = 0; k + 1 < pts.length; k++) {
      const u = hit(p, q, pts[k], pts[k + 1]);
      if (u === null || (u >= 1 && k + 2 < pts.length)) continue;
      net += cross(pts[k], pts[k + 1], q) > 0 ? 1 : -1;
    }
    return Math.sign(net);
  }

  function segDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  }

  /** How far a point is from the line (share of the picture). */
  function dist(p, pts) {
    let m = Infinity;
    for (let k = 0; k + 1 < pts.length; k++) m = Math.min(m, segDist(p, pts[k], pts[k + 1]));
    return m;
  }

  /** A line as saved: 2 to 8 points inside the picture, out 1 or -1 - or null when it isn't one. */
  function clean(line) {
    if (!line || !Array.isArray(line.points)) return null;
    const pts = line.points.filter((p) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(Number(v))))
      .map((p) => p.map((v) => Math.round(Math.max(0, Math.min(1, Number(v))) * 1e4) / 1e4)).slice(0, 8);
    if (pts.length < 2) return null;
    let len = 0;
    for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    if (len < 0.05) return null;  // (a dot, not a line)
    return { points: pts, out: Number(line.out) < 0 ? -1 : 1 };
  }

  /**
   * Where the feet crossed the line: [{dir: "out"|"in", i}] - i the first frame on the new side. A crossing needs the feet
   * on each side for at least two frames, or one frame clearly (DEAD) off the line: a box's bottom jumping over the line
   * for a single frame and back is no crossing.
   */
  function crossings(feet, line, { dead = DEAD } = {}) {
    const L = clean(line);
    if (!L) return [];
    const pts = [];
    // (feet exactly on the line are on neither side: left out - the step over them counts once, or not at all)
    (feet || []).forEach((f, i) => { if (f && Number.isFinite(f[0]) && Number.isFinite(f[1]) && dist(f, L.points) > 1e-6) pts.push({ p: f, i }); });
    let ev = [];
    for (let k = 1; k < pts.length; k++) {
      const s = stepCross(pts[k - 1].p, pts[k].p, L.points);
      if (s) ev.push({ k, s });
    }
    // over for one frame and straight back: jitter, both gone
    for (let j = 0; j + 1 < ev.length;) {
      if (ev[j + 1].k === ev[j].k + 1 && ev[j + 1].s === -ev[j].s) { ev.splice(j, 2); j = Math.max(0, j - 1); } else j += 1;
    }
    const out = [];
    ev.forEach((e, j) => {
      const from = j ? ev[j - 1].k : 0, to = j + 1 < ev.length ? ev[j + 1].k : pts.length;
      const before = pts.slice(from, e.k), after = pts.slice(e.k, to);
      const clear = (list) => list.length >= 2 || list.some((x) => dist(x.p, L.points) >= dead);
      if (clear(before) && clear(after)) out.push({ dir: e.s === L.out ? "out" : "in", i: pts[e.k].i });
    });
    return out;
  }

  /** The share (0..1) of the line inside the picture once moved by d = [dx, dy] (the camera turned). */
  function visibleShare(pts, d) {
    const dx = (d && d[0]) || 0, dy = (d && d[1]) || 0;
    let n = 0, inside = 0;
    for (let k = 0; k + 1 < pts.length; k++) {
      for (let s = 0; s < 10; s++) {
        const f = (s + 0.5) / 10, x = pts[k][0] + f * (pts[k + 1][0] - pts[k][0]) + dx, y = pts[k][1] + f * (pts[k + 1][1] - pts[k][1]) + dy;
        n += 1;
        if (x >= 0 && x <= 1 && y >= 0 && y <= 1) inside += 1;
      }
    }
    return n ? inside / n : 0;
  }

  /**
   * A track's feet in the picture the line was drawn on: path [{box [y0, x0, y1, x1], off?}] - off [dx, dy]: how far the
   * camera's view had moved (the home position's picture shows up moved by it), null: not known on that frame. A frame
   * where the moved line is mostly outside the picture gives null (the line can't be used there).
   */
  function feetOf(path, line) {
    const L = clean(line);
    return (path || []).map((p) => {
      if (!p || !Array.isArray(p.box) || p.off === null) return null;
      const off = Array.isArray(p.off) ? p.off : [0, 0];
      if (L && (off[0] || off[1]) && visibleShare(L.points, off) < 0.5) return null;
      return [Math.round(((p.box[1] + p.box[3]) / 2 - off[0]) * 1e4) / 1e4, Math.round((p.box[2] - off[1]) * 1e4) / 1e4];
    });
  }

  /** Feet coming this close to the line, or crossing it: worth drawing while the line is placed. */
  function near(feet, line, r = 0.08) {
    const L = clean(line);
    if (!L) return false;
    if (crossings(feet, L).length) return true;
    return (feet || []).some((f) => f && dist(f, L.points) < r);
  }

  /** Paths [{feet}] against a line: how many times out and in - each path's crossings counted. */
  function summary(paths, line) {
    let outN = 0, inN = 0;
    for (const p of paths || []) for (const c of crossings(p.feet, line)) { if (c.dir === "out") outN += 1; else inN += 1; }
    return { out: outN, in: inN };
  }

  /** A path's feet without the frames that have none. */
  const footList = (p) => ((p && p.feet) || []).filter((f) => Array.isArray(f) && Number.isFinite(f[0]) && Number.isFinite(f[1]));

  /** The direction (unit, picture shares) of the line's out side: its segments' normals summed by length. */
  function outNormal(line) {
    const L = clean(line);
    if (!L) return [0, -1];
    let nx = 0, ny = 0;
    for (let k = 0; k + 1 < L.points.length; k++) {
      const a = L.points[k], b = L.points[k + 1];
      nx += -(b[1] - a[1]); ny += b[0] - a[0];  // (the + side of a -> b)
    }
    const n = Math.hypot(nx, ny) || 1;
    return [(nx / n) * L.out, (ny / n) * L.out];
  }

  /**
   * A walk that looks like leaving: from its first feet to its last it went at least `min` (share of the picture) and
   * clearly toward the out side - whether or not it reached the line.
   */
  function leaving(feet, line, { min = 0.15, n = outNormal(line) } = {}) {
    const f = footList({ feet });
    if (f.length < 2) return false;
    const a = f[0], b = f[f.length - 1], dx = b[0] - a[0], dy = b[1] - a[1];
    return Math.hypot(dx, dy) >= min && dx * n[0] + dy * n[1] >= min * 0.66;
  }

  /**
   * How good a line is on the last days' walks: {out, in, leaving (walks that look like leaving), caught (of those, the
   * ones crossing it outwards), reach (walks crossing it or coming within 0.04), warn} - warn the one thing worth saying:
   * "reach" (no feet get to the line), "edge" (the line hugs the picture's home-side edge, where the walks begin),
   * "few" (it catches less than half the walks leaving), or null.
   */
  function quality(paths, line) {
    const L = clean(line), q = { out: 0, in: 0, leaving: 0, caught: 0, reach: 0, warn: null };
    if (!L) return q;
    const n = outNormal(L), list = (paths || []).map((p) => footList(p)).filter((f) => f.length >= 2);
    for (const f of list) {
      const cr = crossings(f, L);
      for (const c of cr) { if (c.dir === "out") q.out += 1; else q.in += 1; }
      if (cr.length || f.some((x) => dist(x, L.points) < 0.04)) q.reach += 1;
      if (leaving(f, L, { n })) { q.leaving += 1; if (cr.some((c) => c.dir === "out")) q.caught += 1; }
    }
    // the edge the walks begin at: the one behind the home side
    const m = L.points.reduce((s, p) => [s[0] + p[0] / L.points.length, s[1] + p[1] / L.points.length], [0, 0]);
    const edge = Math.abs(n[1]) >= Math.abs(n[0]) ? (n[1] < 0 ? 1 - m[1] : m[1]) : (n[0] < 0 ? 1 - m[0] : m[0]);
    if (list.length && !q.reach) q.warn = "reach";
    else if (edge < 0.1) q.warn = "edge";
    else if (q.leaving >= 3 && q.caught < q.leaving / 2) q.warn = "few";
    return q;
  }

  /** How well a straight line catches walks: each crossing walk counts up to 1, less when it only just gets over it. */
  function catchScore(list, L, far = 0.08) {
    let s = 0;
    for (const f of list) {
      const cr = crossings(f, L);
      let w = 0;
      for (const c of cr) {
        const k = c.i;
        let b = 0, a = 0;
        for (let j = 0; j < f.length; j++) { const d = dist(f[j], L.points); if (j < k) b = Math.max(b, d); else a = Math.max(a, d); }
        w = Math.max(w, Math.min(1, b / far) * Math.min(1, a / far));
      }
      s += w;
    }
    return s;
  }

  /**
   * A good line from the last days' walks (at least `min` of them), or null: straight and across, tried at heights 0.2
   * to 0.8 and a few slants, as wide as the walks with a margin. The one catching the most walks well over it wins (a
   * walk only just over it - where tracks start or vanish - counts less); of the near-best the flattest, in the middle
   * of their band. Out: the side away from where most of the crossing walks begin. -> {points, out, caught, n}
   */
  function suggest(paths, { min = 5 } = {}) {
    const list = (paths || []).map((p) => footList(p)).filter((f) => f.length >= 2);
    if (list.length < min) return null;
    const xs = list.flat().map((f) => f[0]).sort((a, b) => a - b);
    const qt = (r) => xs[Math.min(xs.length - 1, Math.max(0, Math.round(r * (xs.length - 1))))];
    let x0 = Math.max(0.02, qt(0.05) - 0.1), x1 = Math.min(0.98, qt(0.95) + 0.1);
    if (x1 - x0 < 0.4) { const c = Math.min(0.78, Math.max(0.22, (x0 + x1) / 2)); x0 = c - 0.2; x1 = c + 0.2; }
    const xm = (x0 + x1) / 2, r4 = (v) => Math.round(v * 1e4) / 1e4, cand = [];
    for (const slope of [0, -0.1, 0.1, -0.2, 0.2, -0.3, 0.3]) {
      for (let c = 0.2; c <= 0.8001; c += 0.02) {
        const pts = [[r4(x0), r4(c + slope * (x0 - xm))], [r4(x1), r4(c + slope * (x1 - xm))]];
        if (pts.some((p) => p[1] < 0.05 || p[1] > 0.95)) continue;
        cand.push({ slope, c, pts, score: catchScore(list, { points: pts, out: 1 }) });
      }
    }
    const top = Math.max(0, ...cand.map((x) => x.score));
    if (top <= 0) return null;
    const good = cand.filter((x) => x.score >= top * 0.97);
    const flat = Math.min(...good.map((x) => Math.abs(x.slope)));
    const pickFrom = good.filter((x) => Math.abs(x.slope) === flat).sort((a, b) => a.c - b.c || a.slope - b.slope);
    const best = pickFrom[Math.floor((pickFrom.length - 1) / 2)];
    // (the points go left to right: the + side is down the picture - home there when it's a tie)
    let plus = 0, minus = 0;
    for (const f of list) {
      if (!crossings(f, { points: best.pts, out: 1 }).length) continue;
      if (cross(best.pts[0], best.pts[1], f[0]) > 0) plus += 1; else minus += 1;
    }
    const line = { points: best.pts, out: minus > plus ? 1 : -1 };
    return { ...line, caught: list.filter((f) => crossings(f, line).length).length, n: list.length };
  }

  /** From p along d (not 0) to the picture's edge. */
  function toEdge(p, d) {
    let t = Infinity;
    for (const ax of [0, 1]) {
      if (d[ax] > 1e-9) t = Math.min(t, (1 - p[ax]) / d[ax]);
      else if (d[ax] < -1e-9) t = Math.min(t, -p[ax] / d[ax]);
    }
    if (!Number.isFinite(t)) t = 0;
    return [Math.max(0, Math.min(1, p[0] + t * d[0])), Math.max(0, Math.min(1, p[1] + t * d[1]))];
  }

  function inPoly(p, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
  }

  /**
   * The picture split in two by the line, its ends carried straight on to the picture's edge: {plus, minus} - the
   * polygons (0..1) on the line's + and - side (cross > 0: plus), for tinting home and out.
   */
  function sides(points) {
    const P = points || [];
    if (P.length < 2) return null;
    const n = P.length, dir = (a, b) => [b[0] - a[0], b[1] - a[1]];
    const A = toEdge(P[0], dir(P[1], P[0])), B = toEdge(P[n - 1], dir(P[n - 2], P[n - 1]));
    const e = 1e-6;
    // the picture's edge as one loop 0..4, clockwise from the top left corner (corner k at k)
    const per = (q) => (q[1] <= e ? q[0] : q[0] >= 1 - e ? 1 + q[1] : q[1] >= 1 - e ? 3 - q[0] : 4 - q[1]);
    const C = [[0, 0], [1, 0], [1, 1], [0, 1]], ta = per(A), tb = per(B), fwd = (f, t) => (((t - f) % 4) + 4) % 4;
    const cw = [0, 1, 2, 3].filter((k) => fwd(tb, k) > 0 && fwd(tb, k) < fwd(tb, ta)).sort((x, y) => fwd(tb, x) - fwd(tb, y)).map((k) => C[k]);
    const ccw = [0, 1, 2, 3].filter((k) => fwd(k, tb) > 0 && fwd(k, tb) < fwd(ta, tb)).sort((x, y) => fwd(x, tb) - fwd(y, tb)).map((k) => C[k]);
    const line = [A, ...P, B], one = [...line, ...cw], two = [...line, ...ccw];
    // which is the + side: a point just off the longest segment's middle
    let k = 0, best = -1;
    for (let i = 0; i + 1 < n; i++) { const l = Math.hypot(...dir(P[i], P[i + 1])); if (l > best) { best = l; k = i; } }
    const a = P[k], b = P[k + 1], l = best || 1, m = [(a[0] + b[0]) / 2 + (-(b[1] - a[1]) / l) * 0.004, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / l) * 0.004];
    return inPoly(m, one) ? { plus: one, minus: two } : { plus: two, minus: one };
  }

  /** A polygon's area (0..1 picture) and centre. */
  function centroid(poly) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const f = poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
      a += f; cx += (poly[j][0] + poly[i][0]) * f; cy += (poly[j][1] + poly[i][1]) * f;
    }
    if (Math.abs(a) < 1e-9) return { area: 0, c: poly[0] || [0.5, 0.5] };
    return { area: Math.abs(a / 2), c: [cx / (3 * a), cy / (3 * a)] };
  }


  /** Where the step p -> q goes through the line: the point on it (the first segment it goes through), or null. */
  function crossPoint(p, q, pts) {
    for (let k = 0; k + 1 < pts.length; k++) {
      const u = hit(p, q, pts[k], pts[k + 1]);
      if (u !== null) return [pts[k][0] + u * (pts[k + 1][0] - pts[k][0]), pts[k][1] + u * (pts[k + 1][1] - pts[k][1])];
    }
    return null;
  }

  /** The nearest spot on the line to p. */
  function nearestOn(p, pts) {
    let best = null, m = Infinity;
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k], b = pts[k + 1], dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
      const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
      const q = [a[0] + t * dx, a[1] + t * dy], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (d < m) { m = d; best = q; }
    }
    return best;
  }

  /**
   * The editor's dots instead of whole paths: one where each walk crossed the line ({x, y, dir, at, id, name}), and a faint
   * one ({near: true}) where a walk came within `near` of it without crossing. A path's `t` (seconds per feet) times the
   * crossing; without it the walk's own start (`at`) is used.
   */
  function dots(paths, line, { near: r = 0.05 } = {}) {
    const L = clean(line), out = [];
    if (!L) return out;
    for (const p of paths || []) {
      const feet = (p && p.feet) || [];
      const cr = crossings(feet, L);
      const tOf = (i) => (Array.isArray(p.t) && Number.isFinite(p.t[i]) && Number.isFinite(p.t[0]) ? Math.round((p.at || 0) + (p.t[i] - p.t[0]) * 1000) : p.at || 0);
      for (const c of cr) {
        let j = c.i - 1;
        while (j >= 0 && !(feet[j] && Number.isFinite(feet[j][0]))) j -= 1;
        const pt = (j >= 0 && crossPoint(feet[j], feet[c.i], L.points)) || nearestOn(feet[c.i], L.points);
        out.push({ id: p.id, name: p.name || null, dir: c.dir, at: tOf(c.i), x: pt[0], y: pt[1] });
      }
      if (cr.length) continue;
      let best = null, m = Infinity;
      feet.forEach((f, i) => { if (f && Number.isFinite(f[0])) { const d = dist(f, L.points); if (d < m) { m = d; best = i; } } });
      if (best !== null && m < r) {
        const q = nearestOn(feet[best], L.points);
        out.push({ id: p.id, name: p.name || null, dir: null, near: true, at: tOf(best), x: (q[0] + feet[best][0]) / 2, y: (q[1] + feet[best][1]) / 2 });
      }
    }
    return out;
  }

  /** A walk's position at a share s (0..1) of its time, between its feet (frames without feet skipped). */
  function along(p, s) {
    const f = [], ts = [];
    ((p && p.feet) || []).forEach((x, i) => { if (x && Number.isFinite(x[0])) { f.push(x); ts.push(Array.isArray(p.t) && Number.isFinite(p.t[i]) ? p.t[i] : i); } });
    if (!f.length) return null;
    if (f.length === 1 || s <= 0) return f[0];
    if (s >= 1) return f[f.length - 1];
    const T = ts[0] + s * (ts[ts.length - 1] - ts[0]);
    for (let k = 1; k < f.length; k++) {
      if (ts[k] >= T) {
        const w = ts[k] === ts[k - 1] ? 1 : (T - ts[k - 1]) / (ts[k] - ts[k - 1]);
        return [f[k - 1][0] + w * (f[k][0] - f[k - 1][0]), f[k - 1][1] + w * (f[k][1] - f[k - 1][1])];
      }
    }
    return f[f.length - 1];
  }

  return { DEAD, cross, hit, stepCross, dist, clean, crossings, visibleShare, feetOf, near, summary, outNormal, leaving, quality, suggest,
           sides, centroid, inPoly, crossPoint, nearestOn, dots, along };
});
