"use strict";
/**
 * Keeps the connection to each station alive - and says so when it can't.
 *
 * Eufy's own client can say "connected" for days while every command ages out of its queue unanswered (seen: 45 hours,
 * motion, pictures and commands all lost). So "connected" is never trusted on its own:
 *  - a cheap question the station must answer (its latest-events summary - answered by the HomeBase itself, never wakes
 *    a camera), every `probeMs`
 *  - and the client's own "Command aged out" warning, the moment it is logged
 * Either one failing: the station is reconnected, then the whole client restarted, with growing pauses. Only when that
 * hasn't helped for `downAfterMs` is the station "down" - said once, so Home Assistant can raise one repair.
 */
const { EventEmitter } = require("node:events");

const BACKOFF_MS = [0, 30e3, 120e3, 600e3, 1800e3];  // reconnect now, then after 30 s, 2 min, 10 min, every 30 min
const CLIENT_RESTART_AFTER = 2;  // station reconnects that didn't help before the whole client is restarted

class Watchdog extends EventEmitter {
  /**
   * @param {object} bridge  probe(sn) -> Promise<boolean>, reconnectStation(sn) -> Promise, restartClient() -> Promise,
   *                         stations() -> string[]
   */
  constructor(bridge, { probeMs = 600e3, answerMs = 30e3, downAfterMs = 1800e3, now = Date.now,
                        setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    super();
    this.bridge = bridge;
    this.probeMs = probeMs;
    this.answerMs = answerMs;
    this.downAfterMs = downAfterMs;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.st = new Map();  // sn -> {state, lastAnswer, problemSince, problem, tries, timer, busy, down}
    this.loop = null;
    this.stopped = false;
  }

  _s(sn) {
    if (!this.st.has(sn)) this.st.set(sn, { state: "ok", lastAnswer: null, problemSince: null, problem: null, tries: 0, timer: null, busy: false, down: false });
    return this.st.get(sn);
  }

  /** Hears the bridge: its "aged out" warnings and a station's link closing. */
  attach(bridge) {
    bridge.on("aged_out", (sn) => this.agedOut(sn));
    bridge.on("station_link", (sn, up) => { if (!up) this.closed(sn); });
    return this;
  }

  start() {
    this.stopped = false;
    const tick = async () => {
      if (this.stopped) return;
      for (const sn of this.bridge.stations()) {
        const s = this._s(sn);
        if (s.state === "ok" && !s.busy) await this.check(sn);
      }
      this.loop = this.setTimer(tick, this.probeMs);
    };
    this.loop = this.setTimer(tick, Math.min(this.probeMs, 60e3));  // the first look a minute after start
  }

  stop() {
    this.stopped = true;
    if (this.loop) this.clearTimer(this.loop);
    for (const s of this.st.values()) if (s.timer) this.clearTimer(s.timer);
  }

  /** One question to the station. True: it answered. */
  async check(sn) {
    const s = this._s(sn);
    s.busy = true;
    let ok = false;
    try {
      ok = await this.bridge.probe(sn, this.answerMs);
    } catch (_e) {
      ok = false;
    }
    s.busy = false;
    if (ok) this._healthy(sn);
    else this.problem(sn, "no_answer");
    return ok;
  }

  /** The client logged that a command aged out for this station - it is stuck, whatever it says. */
  agedOut(sn) {
    this.problem(sn, "aged_out");
  }

  /** The station's connection closed or errored. */
  closed(sn) {
    this.problem(sn, "closed");
  }

  problem(sn, why) {
    if (this.stopped) return;
    const s = this._s(sn);
    if (s.state === "ok") {
      s.state = "recovering";
      s.problemSince = this.now();
      s.problem = why;
      s.tries = 0;
      this.emit("status", sn, this.status(sn));
      this._next(sn);
    }
  }

  _next(sn) {
    const s = this._s(sn);
    if (s.timer || this.stopped) return;
    const wait = BACKOFF_MS[Math.min(s.tries, BACKOFF_MS.length - 1)];
    s.timer = this.setTimer(() => { s.timer = null; this._recover(sn); }, wait);
  }

  async _recover(sn) {
    const s = this._s(sn);
    if (s.state === "ok" || this.stopped) return;
    s.tries += 1;
    try {
      if (s.tries > CLIENT_RESTART_AFTER && (s.tries - CLIENT_RESTART_AFTER) % 2 === 1) await this.bridge.restartClient();
      else await this.bridge.reconnectStation(sn);
    } catch (_e) { /* the next question tells */ }
    let ok = false;
    try { ok = await this.bridge.probe(sn, this.answerMs); } catch (_e) { ok = false; }
    if (ok) { this._healthy(sn); return; }
    if (!s.down && this.now() - s.problemSince >= this.downAfterMs) {
      s.down = true;
      s.state = "down";
      this.emit("status", sn, this.status(sn));
    }
    this._next(sn);
  }

  _healthy(sn) {
    const s = this._s(sn);
    const was = s.state;
    s.lastAnswer = this.now();
    if (was !== "ok") {
      if (s.timer) { this.clearTimer(s.timer); s.timer = null; }
      Object.assign(s, { state: "ok", problemSince: null, problem: null, tries: 0, down: false });
      this.emit("status", sn, this.status(sn));
    }
  }

  status(sn) {
    const s = this._s(sn);
    return { state: s.state, last_answer: s.lastAnswer, problem: s.problem, since: s.problemSince, tries: s.tries };
  }

  all() {
    return Object.fromEntries([...this.st.keys()].map((sn) => [sn, this.status(sn)]));
  }
}

module.exports = { Watchdog, BACKOFF_MS, CLIENT_RESTART_AFTER };
