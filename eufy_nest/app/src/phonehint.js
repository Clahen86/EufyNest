"use strict";
/**
 * "Telefonen kom lige hjem": a visit with nobody surely named, and a household person's phone came home within minutes of
 * it (the integration knows the phones and works it out: mirror.phone_hints = {visit id: name}). That person is given as
 * "sandsynligvis" (maybe, source "phone") - it never changes home/away. A face always wins: a visit with a sure name, or a
 * face's own guess, is left alone. Each visit once (a name taken away on the page doesn't come back).
 */
const done = new Set();

/** The visit's people with the phone's name added, or null when it is left alone. */
function withPhone(people, name, sawPerson) {
  const list = Array.isArray(people) ? people : [];
  if (list.some((p) => p && p.name && (!p.maybe || p.name === name))) return null;   // a sure name, or already this name
  if (list.some((p) => p && p.name && p.maybe && p.source !== "hints")) return null;   // a face's own guess wins
  const hint = { name, maybe: true, source: "phone", confidence: 0, why: ["phone"] };
  const i = list.findIndex((p) => !p || !p.name || p.source === "hints");
  if (i >= 0) return list.map((p, k) => (k === i ? hint : p));
  return sawPerson ? [...list, hint] : null;
}

/** mirror.phone_hints applied to the visits still kept. -> the visit ids that got a name */
function applyPhoneHints(visits, hints) {
  const out = [];
  if (!visits || !hints || typeof hints !== "object") return out;
  for (const [id, name] of Object.entries(hints)) {
    if (!name || typeof name !== "string" || done.has(id)) continue;
    const v = visits.raw(id);
    if (!v) continue;
    const saw = (v.kinds || []).includes("person") || !!v.rang || !!(v.best && v.best.person);
    const next = withPhone(v.people, name, saw);
    if (!next && !(v.people || []).some((p) => p && p.name)) continue;  // (nobody seen on it yet: asked again with the next mirror)
    done.add(id);
    if (done.size > 200) done.delete(done.values().next().value);
    if (!next) continue;
    visits.people(id, next);
    out.push(id);
  }
  return out;
}

module.exports = { applyPhoneHints, withPhone, _done: done };
