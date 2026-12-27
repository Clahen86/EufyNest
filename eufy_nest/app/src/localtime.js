"use strict";
/**
 * The HomeBase keeps its clip times as its own wall-clock time ("2026-12-25 21:50:44", no zone). eufy-security-client
 * reads that in the process's time zone - in the add-on that is UTC (Alpine has no time zones, TZ is ignored), so on a
 * Danish system every clip came out one hour late and none matched its event. Here such a time is read again in the
 * home's real zone (Home Assistant's, from Supervisor), with Node's own time-zone data (Intl), whatever the container has.
 */

/** The zone's offset from UTC at that moment, in ms (Copenhagen in winter: +3600000). */
function offsetAt(ms, zone) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}

/** A wall-clock time in `zone` -> the real moment (ms). Two passes: right across a summer-time change too. */
function wallToUtc(y, mo, d, h, mi, s, zone) {
  const guess = Date.UTC(y, mo, d, h, mi, s);
  let t = guess - offsetAt(guess, zone);
  t = guess - offsetAt(t, zone);
  return t;
}

function validZone(zone) {
  if (!zone) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true; } catch (_e) { return false; }
}

/**
 * A row time the library made (a Date, or its ISO text) from the HomeBase's wall clock, read in the process's zone ->
 * the real moment in the home's zone, as ISO text. Unchanged when the zone is unknown.
 */
function fixRowTime(v, zone) {
  const dt = v instanceof Date ? v : new Date(v);
  if (!Number.isFinite(dt.getTime()) || !validZone(zone)) return v;
  // the wall clock the HomeBase wrote = this Date's components in the process's own zone
  return new Date(wallToUtc(dt.getFullYear(), dt.getMonth(), dt.getDate(), dt.getHours(), dt.getMinutes(), dt.getSeconds(), zone)).toISOString();
}

function fixRows(rows, zone) {
  if (!validZone(zone)) return rows;
  return rows.map((r) => ({ ...r, start_time: fixRowTime(r.start_time, zone), end_time: fixRowTime(r.end_time, zone) }));
}

/** The home's calendar date of a moment: {y, m (1-12), d}. Unknown zone: the process's own. */
function localDate(ms, zone) {
  if (!validZone(zone)) { const t = new Date(ms); return { y: t.getFullYear(), m: t.getMonth() + 1, d: t.getDate() }; }
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day };
}

/**
 * The home's dates a window spans (one, or two across midnight - more for a long one), oldest first. Each as a Date that the
 * library writes as that date (it formats YYYYMMDD in the process's own zone: noon there is safely that day).
 */
function localDays(from, to, zone) {
  const out = [], seen = new Set();
  for (let t = from; ; t = Math.min(t + 6 * 3600e3, to)) {
    const { y, m, d } = localDate(t, zone);
    const key = `${y}-${m}-${d}`;
    if (!seen.has(key)) { seen.add(key); out.push({ key, date: new Date(y, m - 1, d, 12, 0, 0) }); }
    if (t >= to) break;
  }
  return out;
}

module.exports = { offsetAt, wallToUtc, fixRowTime, fixRows, validZone, localDate, localDays };
