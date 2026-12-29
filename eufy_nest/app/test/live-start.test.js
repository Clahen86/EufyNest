"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { Live } = require("../src/live");

// ffmpeg looks only briefly at each input: Home Assistant's player gives up after ~5 s, and ffmpeg's own 5 s look
// (with the camera's wake) made the first bytes come too late - "the camera didn't answer"
test("live: ffmpeg starts quickly (short look at video and sound, packets flushed)", () => {
  const bridge = new EventEmitter();
  let args = null;
  const spawnFn = (_bin, a) => {
    args = a;
    const p = new EventEmitter();
    p.stdio = [null, new PassThrough(), new PassThrough(), new PassThrough(), new PassThrough()];
    p.stdout = p.stdio[1]; p.stderr = p.stdio[2]; p.kill = () => {};
    return p;
  };
  const live = new Live(bridge, { spawnFn, setTimer: () => 0, clearTimer: () => {} });
  live.runs.set("T8210ABCD", { readers: new Set(), waiting: [] });
  bridge.emit("live_start", "T8210ABCD", { videoCodec: 0, audioCodec: 1, videoFPS: 15 }, new PassThrough(), new PassThrough());
  assert.ok(args, "ffmpeg was started");
  const inputs = args.reduce((l, x, i) => (x === "-i" ? [...l, i] : l), []);
  assert.strictEqual(inputs.length, 2);
  for (const i of inputs) {
    const before = args.slice(0, i);
    const at = before.lastIndexOf("-analyzeduration");
    assert.ok(at >= 0 && Number(before[at + 1]) <= 500000, "short look before each input");
  }
  assert.ok(args.includes("-flush_packets"));
  assert.deepStrictEqual(args.slice(-2), ["mpegts", "pipe:1"]);
});
