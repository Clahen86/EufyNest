"use strict";
/** "Stemme" (voice.js), with made-up voice prints (random 512-number directions - no real voices anywhere): the front end,
 *  speech stretches, several voices split, the learning rules (alone vs several, the owner's name, co-occurrence over
 *  time), the lift that never names alone and never goes against a face, and what is kept in /data. Names: Anna, Bo, Cy. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const V = require("../src/voice");
const { Voices, voicesOf, segmentsOf, windowsOf, fbank, fft, cos, norm } = V;
const { Visits } = require("../src/visits");
const { Pipeline } = require("../src/pipeline");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-vc-"));
const DAY = 24 * 3600e3;
// a seeded random voice: a direction in 512 numbers; the same voice again = that direction plus a little noise
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const voiceOf = () => norm(Float32Array.from({ length: 512 }, rnd));
const again = (v, noise = 0.35) => norm(Float32Array.from(v, (x) => x + rnd() * noise * 0.09));
const mix = (a, b, w) => norm(Float32Array.from(a, (x, i) => x * (1 - w) + b[i] * w));
const ANNA = voiceOf(), BO = voiceOf(), CY = voiceOf();
const res = (...voices) => ({ speech_s: 4, voices: voices.map((e) => ({ e, sec: 2.5, n: 2, amb: false })) });

test("the synthetic voices: the same voice again is alike, two people aren't", () => {
  assert.ok(cos(ANNA, again(ANNA)) > 0.8);
  assert.ok(Math.abs(cos(ANNA, BO)) < 0.2);
});

test("the front end: the FFT is right, a 1 kHz tone lands in its mel bin, frames every 10 ms, the mean taken off", () => {
  const re = Float64Array.from({ length: 512 }, (_v, i) => Math.sin((2 * Math.PI * 8 * i) / 512)), im = new Float64Array(512);
  fft(re, im);
  const mag = Array.from(re, (r, i) => Math.hypot(r, im[i]));
  assert.equal(mag.indexOf(Math.max(...mag.slice(0, 256))), 8);
  const pcm = Float32Array.from({ length: 16000 }, (_v, i) => 0.3 * Math.sin((2 * Math.PI * 1000 * i) / 16000));
  const { data, T } = fbank(pcm);
  assert.equal(T, 1 + Math.floor((16000 - 400) / 160));
  // (before the mean is taken off every frame is alike: the mean per bin is 0 after)
  let s = 0;
  for (let t = 0; t < T; t++) s += data[t * 80 + 20];
  assert.ok(Math.abs(s / T) < 1e-4);
  // the tone's bin: loudest in a short stretch with silence around it (mean off makes the tone's bin stand out)
  const half = Float32Array.from({ length: 16000 }, (_v, i) => (i > 8000 ? 0.3 * Math.sin((2 * Math.PI * 1000 * i) / 16000) : 0));
  const f = fbank(half), last = f.data.slice((f.T - 1) * 80, f.T * 80);
  const mel = (x) => 1127 * Math.log(1 + x / 700), lo = mel(20), d = (mel(8000) - lo) / 81;
  const want = Math.round((mel(1000) - lo) / d) - 1;
  assert.ok(Math.abs(last.indexOf(Math.max(...last)) - want) <= 1, "the 1 kHz bin");
});

test("speech stretches: on at 0.5, off under 0.35, short gaps joined, short bits dropped - only 2 s or more make prints", () => {
  const fps = 16000 / 512;  // windows a second
  const p = new Float32Array(Math.round(10 * fps));
  const on = (a, b, v = 0.9) => { for (let k = Math.round(a * fps); k < Math.round(b * fps); k++) p[k] = v; };
  on(1, 2.2); on(2.4, 3.5);   // 1.0-3.5 s with a 0.2 s gap: one stretch
  on(5, 5.1);                 // too short
  on(6, 7.5);                 // 1.5 s: speech, but under 2 s
  const segs = segmentsOf(p);
  assert.equal(segs.length, 2);
  assert.ok(Math.abs(segs[0][0] - 1) < 0.05 && Math.abs(segs[0][1] - 3.5) < 0.05);
  const wins = windowsOf(segs);
  assert.ok(wins.length >= 1 && wins.every((w) => w.s >= 1 - 0.05 && w.e <= 3.55), "only the 2.5 s stretch");
});

test("several voices in a clip are split; two too alike to tell are ambiguous", () => {
  const wins = [ANNA, again(ANNA), BO, again(BO), again(BO)].map((p, i) => ({ s: i, e: i + 2, p }));
  const vs = voicesOf(wins);
  assert.equal(vs.length, 2);
  assert.ok(vs.every((v) => !v.amb));
  assert.ok(cos(vs[0].e, BO) > 0.9 && vs[0].n === 3, "the longer voice first");
  const near = mix(ANNA, BO, 0.68);  // (something between: ~0.42 alike to Anna)
  assert.ok(cos(near, ANNA) > V.AMB && cos(near, ANNA) < V.SAME);
  const amb = voicesOf([{ s: 0, e: 2, p: ANNA }, { s: 3, e: 5, p: near }]);
  assert.equal(amb.length, 2);
  assert.ok(amb.every((v) => v.amb), "can't tell: never learnt from");
});

test("(a) one person and one clear voice: learnt - several voices, several people or an unclear voice: never", () => {
  const vc = new Voices({});
  vc.setOn(true);
  vc.add("v1", "BELL", res(ANNA));
  assert.deepEqual(vc.closed("v1", ["Anna"], 1).learnt, ["Anna"]);
  vc.add("v2", "BELL", res(again(BO), again(CY)));
  assert.deepEqual(vc.closed("v2", ["Bo"], 1).learnt, [], "two voices: whose?");
  vc.add("v3", "BELL", res(again(BO)));
  assert.deepEqual(vc.closed("v3", ["Bo"], 2).learnt, [], "two people at the door: whose?");
  vc.add("v4", "BELL", { voices: [{ e: again(BO), sec: 3, amb: true }] });
  assert.deepEqual(vc.closed("v4", ["Bo"], 1).learnt, [], "an unclear voice");
  vc.add("v5", "BELL", res(again(BO)));
  assert.deepEqual(vc.closed("v5", ["Bo", "Cy"], 1).learnt, [], "two names: whose?");
  // a voice that sounds like Anna is never learnt as Bo's
  vc.add("v6", "BELL", res(again(ANNA)));
  assert.deepEqual(vc.closed("v6", ["Bo"], 1).learnt, []);
  assert.deepEqual(vc.summary().people, { Anna: 1 });
  // off: nothing at all
  vc.setOn(false);
  vc.add("v7", "BELL", res(again(CY)));
  assert.deepEqual(vc.closed("v7", ["Cy"], 1).learnt, []);
});

test("(b) a visit the owner names: the same rule", () => {
  const vc = new Voices({});
  vc.setOn(true);
  vc.add("v1", "BELL", res(CY));
  assert.equal(vc.learnNamed("v1", "Cy", 1), true);
  assert.equal(vc.learnNamed("v1", "Cy", 1), false, "once per visit");
  vc.add("v2", "BELL", res(again(CY), again(ANNA)));
  assert.equal(vc.learnNamed("v2", "Anna", 1), false, "two voices");
  // "Ikke Cy?": what the visit taught taken back
  assert.equal(vc.unlearn("v1", "Cy"), 1);
  assert.deepEqual(vc.summary().people, {});
});

test("(c) a voice seen again and again only when Bo is there: Bo's - after enough visits on enough days, never sooner", () => {
  let now = Date.UTC(2026, 11, 1, 9);
  const vc = new Voices({ now: () => now });
  vc.setOn(true);
  const visit = (id, names, crowd = 3) => { vc.add(id, "BELL", res(again(BO))); return vc.closed(id, names, crowd); };
  for (let i = 0; i < V.VOICE_N - 1; i++) { assert.deepEqual(visit(`a${i}`, ["Bo", i % 2 ? "Anna" : "Cy"]).assigned, []); if (i % 2) now += DAY; }
  assert.deepEqual(vc.summary().people, {}, "not yet");
  now += DAY;
  assert.deepEqual(visit("a9", ["Bo"]).assigned, ["Bo"]);
  assert.equal(vc.match(again(BO)).name, "Bo");
});

test("(c) never when the person was once absent, or when two people were always there together", () => {
  let now = Date.UTC(2026, 11, 1, 9);
  const vc = new Voices({ now: () => now });
  vc.setOn(true);
  vc.add("x0", "BELL", res(again(CY)));
  vc.closed("x0", ["Anna"], 3);  // (the voice once without Bo)
  for (let i = 1; i < 12; i++) { vc.add(`x${i}`, "BELL", res(again(CY))); vc.closed(`x${i}`, ["Bo"], 3); now += DAY; }
  assert.deepEqual(vc.summary().people, {}, "Bo absent once, Anna there only once: nobody's");
  const vc2 = new Voices({ now: () => now });
  vc2.setOn(true);
  for (let i = 0; i < 12; i++) { vc2.add(`y${i}`, "BELL", res(again(CY))); vc2.closed(`y${i}`, ["Anna", "Bo"], 3); now += DAY; }
  assert.deepEqual(vc2.summary().people, {}, "always the two together: can't tell");
});

test("the lift: a voice makes 'måske Anna' sure (🎤) - never names anyone alone, never goes against a face", () => {
  const vc = new Voices({});
  vc.setOn(true);
  vc.add("t", "BELL", res(ANNA));
  vc.closed("t", ["Anna"], 1);
  vc.add("v1", "BELL", res(again(ANNA)));
  const lifted = vc.lift("v1", [{ name: "Anna", source: "hints", maybe: true }], 1);
  assert.equal(lifted[0].maybe, false);
  assert.equal(lifted[0].voice, true);
  assert.equal(vc.lift("v1", [{ name: null, source: "builtin", maybe: false }], 1), null, "nobody named: the voice names no one");
  assert.equal(vc.lift("v1", [{ name: "Bo", source: "hints", maybe: true }], 1), null, "the voice says Anna: Bo stays maybe");
  assert.equal(vc.lift("v1", [{ name: "Bo", source: "builtin", maybe: false }, { name: "Anna", source: "hints", maybe: true }], 1), null,
               "one person, the face says Bo: the face wins");
  const two = vc.lift("v1", [{ name: "Bo", source: "builtin", maybe: false }, { name: "Anna", source: "hints", maybe: true }], 2);
  assert.equal(two[1].voice, true, "two people: Bo's face and Anna's voice agree with each other");
  // a voice too alike two people: no match at all
  vc.add("t2", "BELL", res(BO));
  vc.closed("t2", ["Bo"], 1);
  assert.equal(vc.match(mix(ANNA, BO, 0.5)), null);
});

test("kept in /data: prints only, off by default, 'Slet stemme' deletes a person's", () => {
  const dir = tmp();
  const vc = new Voices({ dataDir: dir });
  assert.equal(vc.on(), false, "off by default");
  vc.setOn(true);
  vc.add("v1", "BELL", res(ANNA));
  vc.closed("v1", ["Anna"], 1);
  vc.stop();
  const raw = JSON.parse(fs.readFileSync(path.join(dir, "voices.json"), "utf8"));
  assert.equal(raw.people.Anna.prints[0].e.length, 512);
  assert.equal(Object.keys(raw).sort().join(","), "clusters,on,people,recent,v", "no sound anywhere - prints and the visits' prints");
  const back = new Voices({ dataDir: dir });
  assert.equal(back.on(), true);
  assert.deepEqual(back.summary().people, { Anna: 1 });
  assert.equal(back.forget("Anna"), true);
  assert.deepEqual(new Voices({ dataDir: dir }).summary().people, {});
});

test("the pipeline: only doorbell clips, the time logged, the lift on the visit, learnt when the visit closes", async () => {
  const bridge = new EventEmitter(); bridge.snapshotFile = () => null;
  const visits = new Visits({ setTimer: () => 0, clearTimer: () => {}, info: (x) => ({ name: x }) });
  const p = new Pipeline({ bridge, visits });
  const asked = [];
  p.detector = { voicePrints: async (f) => { asked.push(f); return { ...res(again(ANNA)), ms: 120, vad_ms: 40, spk_ms: 80 }; } };
  p.voices = new Voices({});
  p.voices.setOn(true);
  p.isBell = (sn) => sn === "BELL";
  const v = visits.event({ sn: "BELL", kind: "person", state: true, at: 1e12 });
  await p._voice(v, { sn: "BELL" }, "clip.mp4");
  assert.deepEqual(asked, ["clip.mp4"]);
  visits.people(v.id, [{ name: "Anna", source: "builtin", confidence: 0.9, maybe: false }]);
  p._voiceClosed(v.id);  // (still open: nothing)
  assert.deepEqual(p.voices.summary().people, {});
  visits.raw(v.id).open = false;
  p._voiceClosed(v.id);
  assert.deepEqual(p.voices.summary().people, { Anna: 1 }, "(a): Anna alone, one voice");
  // the next visit: "sandsynligvis Anna" from the clues - the voice agrees
  const w = visits.event({ sn: "BELL", kind: "person", state: true, at: 2e12 });
  await p._voice(w, { sn: "BELL" }, "clip2.mp4");
  visits.people(w.id, [{ name: "Anna", source: "hints", confidence: 0, maybe: true }]);
  p._voiceLift(w.id);
  const view = visits.view(visits.raw(w.id));
  assert.equal(view.people[0].maybe, false);
  assert.equal(view.people[0].voice, true, "🎤 on the visit");
  visits.stop();
});
