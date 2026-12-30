"use strict";
/**
 * The one place ONNX models are opened (every InferenceSession.create goes through here).
 *
 * Native first: onnxruntime-node, its binding over Alpine's own libonnxruntime (musl - the official prebuilt library needs
 * glibc), 2-7x faster than WebAssembly with the same numbers for fp32 models. When it can't load (another machine, a base
 * image bumped without the library - docs/maintenance.md) or one model won't open on it: onnxruntime-web (WebAssembly,
 * one thread), as before 0.28.0, with one clear log line. EUFY_NEST_ORT=wasm (or {wasm: true} for one model) forces it.
 *
 * Native sessions: intraOpNumThreads as asked (the recognition level: 1 on Let, 2 on Normal/Høj), one inter-op thread,
 * sequential, and the thread pool never spinning when idle (allow_spinning 0: no CPU burnt between frames).
 */
const fs = require("node:fs");

const SPIN_OFF = { session: { intra_op: { allow_spinning: "0" }, inter_op: { allow_spinning: "0" } } };

/** A session and the runtime it belongs to (its own Tensor class: one runtime's tensor can't feed the other's session). */
class Model {
  constructor(session, ort, runtime, threads) { Object.assign(this, { session, ort, runtime, threads }); }
  get inputNames() { return this.session.inputNames; }
  get outputNames() { return this.session.outputNames; }
  tensor(type, data, dims) { return new this.ort.Tensor(type, data, dims); }
  run(feeds) { return this.session.run(feeds); }
  release() { try { return this.session.release && this.session.release(); } catch (_e) { return null; } }
}

/**
 * The runtimes of one process. `requireFn`/`env` are for tests. -> {native() -> module|null, why, kind, session(), create()}
 */
function makeRuntime({ requireFn = require, env = process.env, log = () => {} } = {}) {
  let native, web = null;
  const rt = {
    why: null,         // why native isn't used (null: it is)
    fallbacks: [],     // models that wouldn't open natively: [{name, error}]
    cache: new Map(),  // name -> Model
    version: null,
    /** onnxruntime-node, or null (forced off, or it won't load) - tried once a process. */
    native() {
      if (native !== undefined) return native;
      if (String(env.EUFY_NEST_ORT || "").toLowerCase() === "wasm") {
        rt.why = "EUFY_NEST_ORT=wasm"; native = null;
        log("EUFY_NEST_ORT=wasm - using onnxruntime-web (WebAssembly)");
        return native;
      }
      try {
        native = requireFn(env.EUFY_NEST_ORT_NODE || "onnxruntime-node");
        if (!native || !native.InferenceSession) throw new Error("no InferenceSession in it");
        rt.version = (native.env && native.env.versions && native.env.versions.node) || null;
      } catch (e) {
        native = null;
        rt.why = String((e && e.message) || e).split("\n")[0].slice(0, 200);
        log(`native onnxruntime not available (${rt.why}) - using onnxruntime-web (WebAssembly, slower)`);
      }
      return native;
    },
    web() {
      if (!web) {
        web = requireFn("onnxruntime-web");
        web.env.wasm.numThreads = 1;  // (WebAssembly stays at one thread, as always)
        web.env.logLevel = "error";
      }
      return web;
    },
    /** "native" or "wasm": what new sessions get. */
    get kind() { return rt.native() ? "native" : "wasm"; },
    /**
     * Open a model. `threads`: native intra-op threads; `wasm`: this one on WebAssembly. A model that fails natively is
     * opened on WebAssembly (logged once, kept in `fallbacks`). -> Model
     */
    async create(file, { threads = 1, wasm = false, name = file } = {}) {
      // (logSeverityLevel 3: errors only - SFace and others print hundreds of harmless "initializer in graph inputs" warnings)
      const ort = wasm ? null : rt.native();
      if (ort) {
        const n = Math.max(1, Math.min(4, threads | 0 || 1));
        try {
          const s = await ort.InferenceSession.create(file, { logSeverityLevel: 3, intraOpNumThreads: n, interOpNumThreads: 1,
                                                              executionMode: "sequential", extra: SPIN_OFF });
          return new Model(s, ort, "native", n);
        } catch (e) {
          const error = String((e && e.message) || e).split("\n")[0].slice(0, 200);
          rt.fallbacks.push({ name, error });
          log(`model ${name} won't open on native onnxruntime (${error}) - using onnxruntime-web (WebAssembly) for it`);
        }
      }
      const w = rt.web();
      return new Model(await w.InferenceSession.create(fs.readFileSync(file), { logSeverityLevel: 3 }), w, "wasm", 1);
    },
    /** A cached session per name; opened again when the threads asked for change (native only). -> Model */
    async session(name, file, opts = {}) {
      const threads = Math.max(1, Math.min(4, opts.threads | 0 || 1));
      const have = rt.cache.get(name);
      if (have) {
        const m = await have;  // (a second ask while it opens: the same promise)
        if (m.runtime === "wasm" || m.threads === threads) return m;
      }
      const p = rt.create(file, { ...opts, threads, name });
      rt.cache.set(name, p);
      try {
        const m = await p;
        if (have) (await have).release();
        return m;
      } catch (e) { rt.cache.delete(name); throw e; }
    },
  };
  return rt;
}

let shared = null;
/** This process's runtimes (a worker's). */
function runtime(opts) { if (!shared) shared = makeRuntime(opts); return shared; }

module.exports = { makeRuntime, runtime, Model, SPIN_OFF };
