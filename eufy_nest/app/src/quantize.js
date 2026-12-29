"use strict";
/**
 * SigLIP2 person re-ID (occurra/person_reid_siglip2_naflex_512d, Apache-2.0) made small at the image's build: its fp32
 * ONNX (378 MB) -> int8 (107 MB), torch-free and without the onnx package - a plain rewrite of the model's protobuf.
 *
 * Every MatMul with a weight matrix (X·W, 75 of them: the 12 layers' q/k/v/out and MLP, the head's MLP) becomes
 *   q = round(X / s) + 128 as uint8, s = max|X| of the ROW / 127   (one scale per token - the ViT's activations have large
 *                                                                    outliers: one scale per tensor gave AUC 0.65)
 *   Y = MatMulInteger(q, Wq, 128) · s · ws                           (Wq int8 in ±63, one scale per output column)
 * The weights are 7-bit (±63), not ±127: with full 8-bit, x86's u8·s8 kernel (vpmaddubsw) saturates and the prints come
 * out random. Test 3 (2026-12-29): AUC 0.844 against fp32's 0.849, 1.1 s per crop on 1 thread, +0.28 GB RAM.
 * The positional table's MatMul (16 x 12288, before the first layer) stays fp32: tiny, and it isn't an activation.
 *
 *   node src/quantize.js <fp32.onnx> <int8.onnx> [--check]   (--check: prints of both models compared, cos >= 0.98)
 */
const fs = require("node:fs");

// ---- protobuf wire format (only what an ONNX model needs) ----
function varint(b, p) {
  let v = 0n, s = 0n;
  for (;;) { const c = b[p++]; v |= BigInt(c & 127) << s; s += 7n; if (c < 128) break; }
  return [v, p];
}

/** The fields of one message: [{no, wt, s, e, vs, ve, val}] (s..e the whole field, vs..ve its value). */
function fields(b, start = 0, end = b.length) {
  const out = [];
  let p = start;
  while (p < end) {
    const s = p;
    let k;
    [k, p] = varint(b, p);
    const no = Number(k >> 3n), wt = Number(k & 7n);
    let vs = p, val = null;
    if (wt === 0) [val, p] = varint(b, p);
    else if (wt === 1) p += 8;
    else if (wt === 5) p += 4;
    else if (wt === 2) { let l; [l, p] = varint(b, p); vs = p; p += Number(l); }
    else throw new Error(`protobuf: wire type ${wt} at ${s}`);
    out.push({ no, wt, s, e: p, vs, ve: p, val });
  }
  return out;
}

function encVarint(v) {
  let x = BigInt.asUintN(64, BigInt(v));
  const out = [];
  do { let c = Number(x & 127n); x >>= 7n; if (x) c |= 128; out.push(c); } while (x);
  return Buffer.from(out);
}
const key = (no, wt) => encVarint((no << 3) | wt);
const fInt = (no, v) => Buffer.concat([key(no, 0), encVarint(v)]);
const fBytes = (no, buf) => { const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, "utf8"); return Buffer.concat([key(no, 2), encVarint(b.length), b]); };

// ONNX: TensorProto dims 1, data_type 2, name 8, raw_data 9 | NodeProto input 1, output 2, name 3, op_type 4, attribute 5
// | AttributeProto name 1, i 3, ints 8, type 20 | GraphProto node 1, initializer 5 | ModelProto graph 7
const FLOAT = 1, UINT8 = 2, INT8 = 3;
function tensor(name, dims, type, raw) {
  return Buffer.concat([...dims.map((d) => fInt(1, d)), fInt(2, type), fBytes(8, name), fBytes(9, raw)]);
}
const attrInt = (name, i) => Buffer.concat([fBytes(1, name), fInt(3, i), fInt(20, 2)]);
const attrInts = (name, list) => Buffer.concat([fBytes(1, name), ...list.map((v) => fInt(8, v)), fInt(20, 7)]);
function node(op, inputs, outputs, name, attrs = []) {
  return Buffer.concat([...inputs.map((x) => fBytes(1, x)), ...outputs.map((x) => fBytes(2, x)), fBytes(3, name), fBytes(4, op),
                        ...attrs.map((a) => fBytes(5, a))]);
}

/** A float32 matrix [K, N] -> int8 in ±63 per output column, and the columns' scales. */
function quantizeWeight(w, K, N, levels = 63) {
  const scale = new Float32Array(N), q = new Int8Array(K * N);
  for (let n = 0; n < N; n++) {
    let m = 0;
    for (let k = 0; k < K; k++) m = Math.max(m, Math.abs(w[k * N + n]));
    scale[n] = m > 0 ? m / levels : 1;
  }
  for (let k = 0; k < K; k++) for (let n = 0; n < N; n++) {
    const v = Math.round(w[k * N + n] / scale[n]);
    q[k * N + n] = Math.max(-levels, Math.min(levels, v));
  }
  return { q, scale };
}

/** The model's bytes -> the int8 model's bytes, and how many MatMuls were rewritten. */
function quantize(b, { skip = (dims) => dims[0] < 64 } = {}) {
  const str = (f) => b.toString("utf8", f.vs, f.ve);
  const top = fields(b);
  const g = top.find((f) => f.no === 7);
  if (!g) throw new Error("no graph");
  const gf = fields(b, g.vs, g.ve);
  const inits = new Map();
  for (const f of gf.filter((x) => x.no === 5)) {
    const t = fields(b, f.vs, f.ve);
    const name = t.find((x) => x.no === 8);
    inits.set(name ? str(name) : "", { f, dims: t.filter((x) => x.no === 1).map((x) => Number(x.val)), type: Number((t.find((x) => x.no === 2) || {}).val || 0),
                                       raw: t.find((x) => x.no === 9) });
  }
  const nodes = gf.filter((x) => x.no === 1).map((f) => {
    const n = fields(b, f.vs, f.ve);
    return { f, op: str(n.find((x) => x.no === 4)), ins: n.filter((x) => x.no === 1).map(str), outs: n.filter((x) => x.no === 2).map(str) };
  });
  const uses = new Map();
  for (const n of nodes) for (const i of n.ins) uses.set(i, (uses.get(i) || 0) + 1);
  const P = "q8";  // (a prefix no name in the model has)
  const extra = [
    tensor(`${P}_eps`, [], FLOAT, Buffer.from(new Float32Array([1e-8]).buffer)),
    tensor(`${P}_inv127`, [], FLOAT, Buffer.from(new Float32Array([1 / 127]).buffer)),
    tensor(`${P}_zp`, [], UINT8, Buffer.from([128])),
    tensor(`${P}_128`, [], FLOAT, Buffer.from(new Float32Array([128]).buffer)),
  ];
  const replace = new Map(), drop = new Set();
  let k = 0;
  for (const n of nodes) {
    if (n.op !== "MatMul") continue;
    const w = inits.get(n.ins[1]);
    if (!w || w.type !== FLOAT || w.dims.length !== 2 || !w.raw || skip(w.dims)) continue;
    const [K, N] = w.dims;
    const raw = b.subarray(w.raw.vs, w.raw.ve);
    const wf = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    const { q, scale } = quantizeWeight(wf, K, N);
    const id = `${P}_${k++}`, x = n.ins[0], y = n.outs[0];
    extra.push(tensor(`${id}_w`, [K, N], INT8, Buffer.from(q.buffer)), tensor(`${id}_ws`, [N], FLOAT, Buffer.from(scale.buffer)));
    replace.set(n.f, Buffer.concat([
      node("Abs", [x], [`${id}_abs`], `${id}/abs`),
      node("ReduceMax", [`${id}_abs`], [`${id}_max`], `${id}/max`, [attrInts("axes", [-1]), attrInt("keepdims", 1)]),
      node("Max", [`${id}_max`, `${P}_eps`], [`${id}_maxe`], `${id}/maxe`),
      node("Mul", [`${id}_maxe`, `${P}_inv127`], [`${id}_s`], `${id}/s`),
      node("Div", [x, `${id}_s`], [`${id}_xs`], `${id}/xs`),
      node("Round", [`${id}_xs`], [`${id}_xr`], `${id}/xr`),
      node("Add", [`${id}_xr`, `${P}_128`], [`${id}_xa`], `${id}/xa`),
      node("Cast", [`${id}_xa`], [`${id}_xq`], `${id}/xq`, [attrInt("to", UINT8)]),
      node("MatMulInteger", [`${id}_xq`, `${id}_w`, `${P}_zp`], [`${id}_yi`], `${id}/mm`),
      node("Cast", [`${id}_yi`], [`${id}_yf`], `${id}/yf`, [attrInt("to", FLOAT)]),
      node("Mul", [`${id}_yf`, `${id}_s`], [`${id}_ys`], `${id}/ys`),
      node("Mul", [`${id}_ys`, `${id}_ws`], [y], `${id}/y`),
    ].map((nb) => fBytes(1, nb))));
    if ((uses.get(n.ins[1]) || 0) <= 1) drop.add(w.f);
  }
  const parts = [];
  for (const f of gf) {
    if (replace.has(f)) parts.push(replace.get(f));
    else if (!drop.has(f)) parts.push(b.subarray(f.s, f.e));
  }
  for (const t of extra) parts.push(fBytes(5, t));
  const graph = Buffer.concat(parts);
  const out = [];
  for (const f of top) out.push(f === g ? fBytes(7, graph) : b.subarray(f.s, f.e));
  return { model: Buffer.concat(out), count: k };
}

/** A made-up person-like picture (soft blobs and stripes, no camera data) -> the model's inputs (siglip.js). */
function samplePicture(seed, w = 120, h = 300) {
  let r = seed >>> 0;
  const rnd = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const rgb = Buffer.alloc(w * h * 3);
  const blobs = Array.from({ length: 6 }, () => ({ x: rnd() * w, y: rnd() * h, s: 10 + rnd() * 60, c: [rnd() * 255, rnd() * 255, rnd() * 255] }));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = [60, 60, 60];
    for (const bl of blobs) {
      const a = Math.exp(-((x - bl.x) ** 2 + (y - bl.y) ** 2) / (2 * bl.s * bl.s));
      for (let c = 0; c < 3; c++) px[c] = px[c] * (1 - a) + bl.c[c] * a;
    }
    const stripe = (Math.sin(y / (4 + seed % 5)) + 1) * 12;
    for (let c = 0; c < 3; c++) rgb[(y * w + x) * 3 + c] = Math.max(0, Math.min(255, px[c] + stripe + (rnd() - 0.5) * 20));
  }
  return { rgb, w, h };
}

/** Both models on a few made-up pictures: the lowest cosine between their prints (onnxruntime-web, as the app). */
async function check(fp32File, int8File, n = 3) {
  const ort = require("onnxruntime-web");
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = "error";
  const { inputs } = require("./siglip");
  const a = await ort.InferenceSession.create(fs.readFileSync(fp32File), { logSeverityLevel: 3 });
  const q = await ort.InferenceSession.create(fs.readFileSync(int8File), { logSeverityLevel: 3 });
  let low = 1;
  for (let i = 0; i < n; i++) {
    const p = samplePicture(7 + i * 31, 80 + i * 40, 200 + i * 50);
    const feed = inputs(ort, [p]);
    const ea = (await a.run(feed)).embedding.data, eq = (await q.run(feed)).embedding.data;
    let c = 0;
    for (let j = 0; j < ea.length; j++) c += ea[j] * eq[j];
    low = Math.min(low, c);
  }
  return low;
}

if (require.main === module) {
  (async () => {
    const [src, dst] = process.argv.slice(2);
    const t0 = Date.now();
    const { model, count } = quantize(fs.readFileSync(src));
    if (count < 70) throw new Error(`only ${count} MatMuls rewritten - not the model this was made for`);
    fs.writeFileSync(dst, model);
    console.log(`quantize: ${count} MatMuls -> int8, ${Math.round(model.length / 1e6)} MB, ${Date.now() - t0} ms`);
    if (process.argv.includes("--check")) {
      const low = await check(src, dst);
      console.log(`quantize: prints against fp32, lowest cosine ${low.toFixed(4)}`);
      if (!(low >= 0.98)) throw new Error(`the int8 model's prints are off (cos ${low.toFixed(4)} < 0.98)`);
    }
  })().catch((e) => { console.error(e.message || e); process.exit(1); });
}

/** A small ONNX model from parts (the tests build one to quantise): float32 inputs/outputs [[name, dims]], opset 17. */
function model({ inputs, outputs, initializers = [], nodes = [] }) {
  const info = ([name, dims]) => Buffer.concat([fBytes(1, name),
    fBytes(2, fBytes(1, Buffer.concat([fInt(1, FLOAT), fBytes(2, Buffer.concat(dims.map((d) => fBytes(1, fInt(1, d)))))])))]);
  const graph = Buffer.concat([...nodes.map((n) => fBytes(1, n)), fBytes(2, "g"), ...initializers.map((t) => fBytes(5, t)),
                               ...inputs.map((i) => fBytes(11, info(i))), ...outputs.map((o) => fBytes(12, info(o)))]);
  return Buffer.concat([fInt(1, 8), fBytes(8, fInt(2, 17)), fBytes(7, graph)]);
}

module.exports = { quantize, quantizeWeight, fields, varint, encVarint, check, samplePicture, _pb: { tensor, node, model } };
