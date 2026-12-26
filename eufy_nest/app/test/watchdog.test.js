"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { Watchdog } = require("../src/watchdog");

// A clock and timers we move by hand
function clock() {
  let t = 0; const timers = [];
  return {
    now: () => t,
    setTimer: (fn, ms) => { const h = { at: t + ms, fn }; timers.push(h); return h; },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const h = timers[0];
        if (!h || h.at > end) break;
        timers.shift(); t = h.at; await h.fn(); await new Promise(setImmediate);
      }
      t = end;
    },
  };
}

function bridge(answer) {
  return { answer, probes: 0, reconnects: 0, restarts: 0,
    stations: () => ["S1"],
    async probe() { this.probes += 1; return typeof this.answer === "function" ? this.answer() : this.answer; },
    async reconnectStation() { this.reconnects += 1; },
    async restartClient() { this.restarts += 1; } };
}

test("a station that answers stays ok, and is asked only every probe interval", async () => {
  const c = clock(); const b = bridge(true);
  const w = new Watchdog(b, { probeMs: 600e3, ...c });
  w.start();
  await c.advance(3600e3);
  assert.equal(w.status("S1").state, "ok");
  assert.ok(b.probes >= 5 && b.probes <= 7, `asked ${b.probes} times in an hour`);
  w.stop();
});

test("commands aging out (the 45-hour hang) make it reconnect at once, though it says connected", async () => {
  const c = clock(); const b = bridge(true);
  const w = new Watchdog(b, { ...c });
  const seen = []; w.on("status", (_sn, s) => seen.push(s.state));
  w.agedOut("S1");
  assert.equal(w.status("S1").state, "recovering");
  await c.advance(1);
  assert.equal(b.reconnects, 1);
  assert.equal(w.status("S1").state, "ok");
  assert.deepEqual(seen, ["recovering", "ok"]);
});

test("no answer: reconnect with growing pauses, then a client restart, then down - said once", async () => {
  const c = clock(); const b = bridge(false);
  const w = new Watchdog(b, { downAfterMs: 1800e3, ...c });
  const downs = []; w.on("status", (_sn, s) => { if (s.state === "down") downs.push(s); });
  await w.check("S1");
  await c.advance(3 * 3600e3);
  assert.ok(b.reconnects >= 2, "reconnected first");
  assert.ok(b.restarts >= 1, "then restarted the client");
  assert.equal(w.status("S1").state, "down");
  assert.equal(downs.length, 1, "down is said once");
  b.answer = true;
  await c.advance(3600e3);
  assert.equal(w.status("S1").state, "ok", "back when it answers again");
});

test("a one-off miss is mended by one reconnect", async () => {
  const c = clock(); let n = 0; const b = bridge(() => (n++ > 0));
  const w = new Watchdog(b, { ...c });
  await w.check("S1");
  await c.advance(1);
  assert.equal(w.status("S1").state, "ok");
  assert.equal(b.reconnects, 1);
  assert.equal(b.restarts, 0);
});
