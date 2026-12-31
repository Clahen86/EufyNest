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

  return { DEAD, cross, hit, stepCross, dist, clean, crossings, visibleShare, feetOf, near, summary };
});
