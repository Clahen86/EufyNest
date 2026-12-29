// The household layer on top of the body prints (household.js, hints.js body()): WCCN learnt from sure visits, a threshold
// from the household's own prints, sure names only from SigLIP2 under the strict rule, corrections taking prints back,
// prints of two models never compared - and SigLIP2 never run on Let. Made-up prints only (household-fake.js).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { EventEmitter } = require("node:events");
const { Layer, fit, apply, eigen, limits } = require("../src/household");
const { Hints, STRONG_MODEL, REID_MODEL, LOOK } = require("../src/hints");
const { household } = require("./household-fake");

const NOW = new Date(2026, 11, 28, 16, 0).getTime();
const NAMES = ["Anna", "Bo", "Cy", "Di"];
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

test("eigen: a small symmetric matrix's values and vectors", () => {
  const { values, vectors } = eigen([[4, 1, 0], [1, 3, 1], [0, 1, 2]]);
  assert.deepEqual(values.map((v) => Math.round(v * 1e4) / 1e4), [4.7321, 3, 1.2679]);
  const m = [[4, 1, 0], [1, 3, 1], [0, 1, 2]];
  for (let k = 0; k < 3; k++) {
    const mv = m.map((r) => dot(r, vectors[k]));
    mv.forEach((x, i) => assert.ok(Math.abs(x - values[k] * vectors[k][i]) < 1e-9));
  }
});

test("WCCN: what varies within a person counts less - same and different people further apart than raw", () => {
  const hh = household(3);
  const items = [];
  for (const name of NAMES) for (let v = 0; v < 3; v++) items.push({ name, p: hh.sample(name), visit: `${name}-${v}` });
  const layer = fit(items);
  assert.ok(layer.dirs.length > 0 && layer.lambda > 0);
  const gap = (how) => {
    let same = 0, diff = 0;
    for (const name of NAMES) {
      const q = apply(layer, hh.sample(name), how);
      for (const x of items) { const c = dot(apply(layer, x.p, how), q); if (x.name === name) same += c / 3; else diff += c / 9; }
    }
    return (same - diff) / NAMES.length;
  };
  assert.ok(gap("wccn") > gap("raw") + 0.1, `wccn ${gap("wccn")} raw ${gap("raw")}`);
  assert.equal(Math.round(Math.hypot(...apply(layer, items[0].p)) * 1e6) / 1e6, 1);  // (unit length)
  // a person seen only once says nothing about how people vary: no directions, only centred
  const once = fit(NAMES.map((name) => ({ name, p: hh.sample(name) })));
  assert.equal(once.dirs.length, 0);
});

test("the threshold: above the highest likeness of two different people, and ahead by 0.67 x their spread", () => {
  const e = (i) => Array.from({ length: 4 }, (_v, k) => (k === i ? 1 : 0));
  const mix = (a, b, t) => { const v = a.map((x, i) => x * Math.cos(t) + b[i] * Math.sin(t)); return v; };
  // Anna and Bo: two prints each, 0.3 apart; different people 0.2-0.5 alike
  const items = [{ name: "Anna", p: e(0), visit: "1" }, { name: "Anna", p: mix(e(0), e(2), 0.5), visit: "2" },
                 { name: "Bo", p: e(1), visit: "3" }, { name: "Bo", p: mix(e(1), e(3), 0.5), visit: "4" }];
  const L = new Layer(items, { floor: 0.1, minLead: 0.05, minPairs: 3 });
  const sp = L._space("raw");
  const lim = limits(sp.gallery);
  assert.equal(lim.pairs, 4);
  assert.ok(Math.abs(sp.top - lim.top) < 1e-12);
  assert.equal(L.decide(e(0), "raw").name, "Anna");
  // halfway between Anna and Bo: no lead, no answer
  assert.equal(L.decide(mix(e(0), e(1), Math.PI / 4), "raw"), null);
  // too few different-person pairs: nothing said
  assert.equal(new Layer(items.slice(0, 3), { minPairs: 3 }).decide(e(0), "raw"), null);
  // only one person known: never an answer (nobody to be ahead of)
  assert.equal(new Layer(items.slice(0, 2), { minPairs: 0 }).decide(e(0), "raw"), null);
});

test("SigLIP2: from 1 sure visit a person it says 'sandsynligvis'; sure only with 2+ visits, both views and the plain cosine", () => {
  const h1 = new Hints({ now: () => NOW });
  const a = household(5, { id: 0.15 });
  a.teach(h1, [...NAMES, "Ed"], { visits: 1, at: NOW });
  assert.ok(LOOK.minPairs <= 10);
  let named = 0;
  for (const name of NAMES) { const b = h1.body(NAMES, { strong: a.sample(name) }); if (b) { assert.equal(b.name, name); assert.equal(b.sure, false); named += 1; } }
  assert.ok(named >= 3, `named ${named}`);
  const h2 = new Hints({ now: () => NOW });
  a.teach(h2, NAMES, { visits: 3, at: NOW });
  const b = h2.body(NAMES, { strong: a.sample("Bo") });
  assert.deepEqual([b.name, b.sure, b.model], ["Bo", true, STRONG_MODEL]);
  // the plain cosine too low (people in very different light): only "sandsynligvis"
  const h3 = new Hints({ now: () => NOW });
  const c = household(5, { id: 0.06 });
  c.teach(h3, NAMES, { visits: 3, at: NOW });
  const d = h3.body(NAMES, { strong: c.sample("Cy") });
  assert.equal(d.name, "Cy");
  assert.equal(d.sure, false);
  // suggest() carries it: a sure body answer is marked sure, else not
  assert.equal(h2.suggest(NAMES, { strong: a.sample("Di") }).sure, true);
  assert.equal(h3.suggest(NAMES, { strong: c.sample("Di") }).sure, undefined);
  // someone the layer knows but not in the household asked about: nobody of these
  assert.equal(h2.body(["Anna", "Cy"], { strong: a.sample("Bo") }), null);
});

test("OSNet (Let): never sure, and only for a person with prints from 2+ visits", () => {
  const h = new Hints({ now: () => NOW });
  const a = household(9, { id: 0.15 });
  a.teach(h, NAMES, { visits: 1, at: NOW, kind: "look" });
  assert.equal(h.body(NAMES, { look: a.sample("Anna") }), null);  // (1 visit each: no better than raw - test 3)
  const h2 = new Hints({ now: () => NOW });
  a.teach(h2, NAMES, { visits: 3, at: NOW, kind: "look" });
  const b = h2.body(NAMES, { look: a.sample("Anna") });
  assert.deepEqual([b.name, b.sure, b.model], ["Anna", false, REID_MODEL]);
  assert.equal(h2.suggest(NAMES, { look: a.sample("Anna") }).sure, undefined);
});

test("a correction ('Ikke Bo?') takes the visit's prints back and the layer is fitted again", () => {
  const h = new Hints({ now: () => NOW });
  const a = household(11, { id: 0.15 });
  a.teach(h, NAMES, { visits: 3, at: NOW });
  const before = h._layer("strong");
  assert.equal(h.body(NAMES, { strong: a.sample("Bo") }).name, "Bo");
  assert.equal(h.unlearn("Bo-0", "Bo"), true);
  assert.equal(h.d.strong.Bo.length, 2);
  assert.ok(!h.d.strong.Bo.some((l) => l.visit === "Bo-0"));
  assert.notEqual(h._layer("strong"), before);  // (fitted again without them)
  h.unlearn("Bo-1", "Bo");
  h.unlearn("Bo-2", "Bo");
  assert.equal(h.d.strong.Bo, undefined);
  const b = h.body(NAMES, { strong: a.sample("Bo") });
  assert.ok(!b || b.name !== "Bo");
});

test("prints of two models are never compared: kept apart, and another model's prints let go at start", () => {
  const h = new Hints({ now: () => NOW });
  const a = household(13, { id: 0.15 });
  a.teach(h, NAMES, { visits: 3, at: NOW });  // (SigLIP2 prints only)
  assert.equal(h.body(NAMES, { look: a.sample("Anna") }), null);  // (an OSNet print isn't held against SigLIP2's)
  assert.ok(Object.values(h.d.strong).flat().every((l) => l.m === STRONG_MODEL));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hh-")), "hints.json");
  const p = a.sample("Anna");
  fs.writeFileSync(file, JSON.stringify({ strong: { Anna: [{ p, day: "2026-12-1", visit: "v0", m: "siglip2_reid_fp32" }], Bo: [{ p, day: "2026-12-1", visit: "v1", m: STRONG_MODEL }] },
                                          byVisit: { v0: { Anna: { done: true, strong: true } } } }));
  const h2 = new Hints({ file });
  assert.equal(h2.d.strong.Anna, undefined);
  assert.equal(h2.d.strong.Bo.length, 1);
  assert.equal(h2.d.byVisit.v0.Anna.strong, undefined);  // (so it can be learnt again)
});

test("caps: at most 2 SigLIP2 and 3 OSNet prints a person a day, 30 in all, newest kept", () => {
  const h = new Hints({ now: () => NOW });
  const a = household(17);
  assert.equal(h.wantsStrong("Anna", NOW), true);
  for (let v = 0; v < 4; v++) h.learn("Anna", { sn: "A", at: NOW, visit: `s${v}`, strong: a.sample("Anna"), look: a.sample("Anna") });
  assert.equal(h.d.strong.Anna.length, 2);
  assert.equal(h.d.look.Anna.length, 3);
  assert.equal(h.wantsStrong("Anna", NOW), false);
  assert.equal(h.wantsStrong("Anna", NOW + 86400e3), true);
  for (let v = 0; v < 40; v++) h.learn("Anna", { sn: "A", at: NOW + (v + 1) * 86400e3, visit: `d${v}`, strong: a.sample("Anna") });
  assert.equal(h.d.strong.Anna.length, 30);
  assert.equal(h.d.strong.Anna[29].visit, "d39");
  // learnStrong: only for a visit already learnt under that name, once
  assert.equal(h.learnStrong("nope", "Anna", a.sample("Anna"), NOW + 99 * 86400e3), false);
  h.learn("Bo", { sn: "A", at: NOW, visit: "b1" });
  assert.equal(h.learnStrong("b1", "Bo", a.sample("Bo"), NOW), true);
  assert.equal(h.learnStrong("b1", "Bo", a.sample("Bo"), NOW), false);
  h.unlearn("b1", "Bo");
  assert.equal(h.d.strong.Bo, undefined);
  assert.equal(h.learnStrong("b1", "Bo", a.sample("Bo"), NOW), false);  // (taken back: not learnt after all)
});

// ---- the pipeline: SigLIP2 only on Normal/Høj, only without a face, learnt on at most 2 sure visits a person a day ----

function pipelineWith({ strongOn, hints, print }) {
  const { Pipeline } = require("../src/pipeline");
  const bridge = new EventEmitter();
  const visits = new EventEmitter();
  const all = new Map();
  Object.assign(visits, { recent: [], raw: (id) => all.get(id) || null, people: (id, ps) => { all.get(id).people = ps; }, picture() {} });
  const calls = [];
  const detector = { strongPrint: async (clip, body) => { calls.push([clip, body.at]); return print(); } };
  const p = new Pipeline({ bridge, visits, detector, store: null });
  p.hints = hints;
  p.strongOn = strongOn;
  p.context = () => ({ household: NAMES, saved: [] });
  const clip = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hh-clip-")), "c.mp4");
  fs.writeFileSync(clip, "x");
  const add = (id, people = []) => { const v = { id, start: NOW, cameras: ["A"], people, crowd: 1 }; all.set(id, v); return v; };
  return { p, add, calls, clip };
}
const tick = () => new Promise((ok) => setImmediate(ok));

test("Let: SigLIP2 never runs - not for a visit without a face, not to learn", async () => {
  const h = new Hints({ now: () => NOW });
  const a = household(19, { id: 0.15 });
  const { p, add, calls, clip } = pipelineWith({ strongOn: () => false, hints: h, print: () => a.sample("Anna") });
  await p._clues(add("v1"), "A", { box: [0.1, 0.1, 0.9, 0.5], area: 0.3 }, { clip, body: { at: 2, box: [0.1, 0.1, 0.9, 0.5], area: 0.3 } });
  await p._clues(add("v2", [{ name: "Anna", maybe: false, source: "builtin" }]), "A", { box: [0.1, 0.1, 0.9, 0.5], area: 0.3 }, { clip, body: { at: 2, box: [0.1, 0.1, 0.9, 0.5], area: 0.3 } });
  await tick();
  assert.equal(calls.length, 0);
  assert.equal(h.d.strong.Anna, undefined);
});

test("Normal: a visit without a face asks SigLIP2 once, and a clear household answer is a sure name (never learnt from)", async () => {
  const h = new Hints({ now: () => NOW });
  const a = household(23, { id: 0.15 });
  a.teach(h, NAMES, { visits: 3, at: NOW });
  const { p, add, calls, clip } = pipelineWith({ strongOn: () => true, hints: h, print: () => a.sample("Cy") });
  const v = add("v9");
  const body = { at: 1.5, box: [0.2, 0.3, 0.9, 0.5], area: 0.14 };
  await p._clues(v, "A", { box: body.box, area: 0.14 }, { clip, body });
  assert.deepEqual(calls, [[clip, 1.5]]);
  assert.equal(v.people[0].name, "Cy");
  assert.equal(v.people[0].maybe, false);
  assert.equal(v.people[0].source, "hints");
  await p._clues(v, "A", { box: body.box, area: 0.14 }, { clip, body });  // (a second clip of the visit: read once)
  assert.equal(calls.length, 1);
  await tick();
  assert.equal(h.d.strong.Cy.length, 3);  // (a body answer teaches nothing)
});

test("Normal: sure visits teach SigLIP2 prints - at most 2 a person a day", async () => {
  const h = new Hints({ now: () => NOW });
  const a = household(29);
  const { p, add, calls, clip } = pipelineWith({ strongOn: () => true, hints: h, print: () => a.sample("Bo") });
  for (let i = 0; i < 4; i++) {
    await p._clues(add(`s${i}`, [{ name: "Bo", maybe: false, source: "builtin" }]), "A", { box: [0.1, 0.1, 0.9, 0.5], area: 0.3 },
                   { clip, body: { at: 1, box: [0.1, 0.1, 0.9, 0.5], area: 0.3 } });
    await tick();
  }
  assert.equal(calls.length, 2);
  assert.equal(h.d.strong.Bo.length, 2);
});

test("the best crop: the largest box away from the edge, unless it's much smaller than the largest", () => {
  const { bodyCrop } = require("../src/detect");
  const P = (box) => ({ label: "person", box, area: (box[2] - box[0]) * (box[3] - box[1]) });
  const hits = [[P([0.2, 0.2, 0.6, 0.4])], [P([0.3, 0.0, 0.99, 0.4]), { label: "car", box: [0, 0, 1, 1], area: 1 }], [P([0.2, 0.2, 0.8, 0.45])]];
  assert.deepEqual(bodyCrop(hits, [0, 1, 2]).box, [0.2, 0.2, 0.8, 0.45]);  // (0.15 against the edge one's 0.28: kept)
  const close = [[P([0.1, 0.1, 0.3, 0.2])], [P([0.0, 0.0, 1.0, 0.8])]];
  assert.deepEqual(bodyCrop(close, [0, 1]).at, 1);  // (a doorbell's close-up: the edge one, much larger)
  assert.equal(bodyCrop([[]], [0]), null);
});

test("SigLIP2's input: NaFlex size, at most 256 patches, and a PPM read", () => {
  const { naflexSize, inputs, parsePpm, MAX_PATCHES } = require("../src/siglip");
  for (const [h, w] of [[300, 120], [700, 300], [64, 30], [1000, 100], [100, 100]]) {
    const [th, tw] = naflexSize(h, w);
    assert.ok(th % 16 === 0 && tw % 16 === 0);
    assert.ok((th / 16) * (tw / 16) <= MAX_PATCHES);
    assert.ok((th / 16) * (tw / 16) > MAX_PATCHES * 0.8, `${h}x${w} -> ${th}x${tw}`);
  }
  assert.ok(naflexSize(300, 120)[0] > naflexSize(300, 120)[1]);  // (tall stays tall)
  const ppm = Buffer.concat([Buffer.from("P6\n4 2\n255\n"), Buffer.alloc(4 * 2 * 3, 200)]);
  const c = parsePpm(ppm);
  assert.deepEqual([c.w, c.h, c.rgb.length], [4, 2, 24]);
  assert.equal(parsePpm(Buffer.from("nope")), null);
  const ort = { Tensor: class { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } } };
  const feed = inputs(ort, [{ rgb: Buffer.alloc(40 * 100 * 3, 255), w: 40, h: 100 }]);
  assert.deepEqual(feed.pixel_values.dims, [1, 256, 768]);
  const [r, q] = Array.from(feed.spatial_shapes.data, Number);
  assert.equal(feed.pixel_attention_mask.data.filter((x) => x === 1n).length, r * q);
  assert.ok(Math.abs(feed.pixel_values.data[0] - 1) < 1e-6);  // (white -> +1 after mean/std 0.5)
  assert.equal(feed.pixel_values.data[r * q * 768], 0);         // (padding)
});

test("the quantiser: a small model's MatMul made int8 per token gives the same answer as fp32", async () => {
  const q = require("../src/quantize");
  const { fields } = q;
  const pb = q._pb;
  const K = 96, N = 40;
  let r = 7;
  const rnd = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5);
  const w = Float32Array.from({ length: K * N }, rnd);
  const model = pb.model({ inputs: [["x", [2, 5, K]]], outputs: [["y", [2, 5, N]]],
                           initializers: [pb.tensor("w", [K, N], 1, Buffer.from(w.buffer))], nodes: [pb.node("MatMul", ["x", "w"], ["y"], "mm")] });
  const { model: out, count } = q.quantize(model, { skip: () => false });
  assert.equal(count, 1);
  const g = fields(out).find((f) => f.no === 7);
  const ops = fields(out, g.vs, g.ve).filter((f) => f.no === 1).map((f) => {
    const n = fields(out, f.vs, f.ve).find((x) => x.no === 4);
    return out.toString("utf8", n.vs, n.ve);
  });
  assert.ok(ops.includes("MatMulInteger") && !ops.includes("MatMul"));
  const ort = require("onnxruntime-web");
  ort.env.wasm.numThreads = 1;
  const x = Float32Array.from({ length: 2 * 5 * K }, (_v, i) => rnd() * (i % 17 === 0 ? 20 : 1));  // (some outliers, as a ViT has)
  const run = async (m) => (await (await ort.InferenceSession.create(m, { logSeverityLevel: 3 })).run({ x: new ort.Tensor("float32", x, [2, 5, K]) })).y.data;
  const [a, b] = [await run(model), await run(out)];
  for (let t = 0; t < 10; t++) {
    const ra = a.subarray(t * N, (t + 1) * N), rb = b.subarray(t * N, (t + 1) * N);
    const cos = dot(Array.from(ra), Array.from(rb)) / Math.hypot(...ra) / Math.hypot(...rb);
    assert.ok(cos > 0.99, `row ${t}: cos ${cos}`);
  }
  // 7-bit weights: never beyond ±63
  const { q: wq } = q.quantizeWeight(w, K, N);
  assert.ok(wq.every((v) => v >= -63 && v <= 63) && wq.some((v) => Math.abs(v) === 63));
});
