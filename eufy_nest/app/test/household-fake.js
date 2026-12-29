"use strict";
// A made-up household of body prints (no camera data): each person has their own look, and every print also carries a
// lot of the "nuisance" everybody shares (light, which side, distance) plus a little noise - like re-ID prints, where the
// same person on another visit can be less alike than two people in the same light.
function household(seed = 1, { d = 512, names = ["Anna", "Bo", "Cy", "Di", "Ed"], id = 0.06, nuisance = 0.8, noise = 0.03 } = {}) {
  let r = seed >>> 0 || 1;
  const rnd = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const g = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
  const unit = (v) => { const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };
  const dirs = Array.from({ length: 8 }, () => unit(Array.from({ length: d }, g)));
  const looks = Object.fromEntries(names.map((n) => [n, Array.from({ length: d }, g)]));
  const sample = (name) => unit(looks[name].map((x, i) => id * x + dirs.reduce((s, v) => s + v[i] * g() * nuisance, 0) + noise * g()));
  /** Sure visits taught to a Hints: `visits` each (on different days), one print of `kind` ("look" or "strong") each. */
  function teach(h, who, { visits = 2, at = Date.now(), kind = "strong" } = {}) {
    for (const name of who) for (let v = 0; v < visits; v++) {
      h.learn(name, { sn: "A", at: at - (v + 1) * 86400e3, visit: `${name}-${v}`, [kind]: sample(name) });
    }
  }
  return { sample, teach, unit, g };
}

module.exports = { household };
