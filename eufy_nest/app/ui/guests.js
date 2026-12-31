/* EufyNest page: who lives here ("Bor her") and who visits ("Gæster" - grandparents, friends). A guest is named and
 * recognised like everyone, but never home/away: a visit says "Besøg af Mormor", a notification "Mormor (gæst)".
 * settings.guests is a subset of settings.household; everyone else in it lives here. */
"use strict";

/** The guests that are still among the household's names. */
function guestsOf(settings) {
  const s = settings || {}, house = new Set(s.household || []);
  return new Set((s.guests || []).filter((n) => house.has(n)));
}

/** The household's names in two lists: {home: [lives here], guests: [visits]} - each in its own order. */
function splitPeople(settings) {
  const g = guestsOf(settings), names = (settings && settings.household) || [];
  return { home: names.filter((n) => !g.has(n)), guests: names.filter((n) => g.has(n)) };
}

/** The names with those who live here first (the kids line's person picker, "Hvem er det?"). */
function residentsFirst(names, settings) {
  const g = guestsOf(settings);
  return [...(names || []).filter((n) => !g.has(n)), ...(names || []).filter((n) => g.has(n))];
}

/** "Besøg af Mormor" / "Besøg af Mormor og Morfar" ("Visit from …" in English). */
function visitFrom(names, lang) {
  const and = lang === "da" ? "og" : "and";
  const who = names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`;
  return `${lang === "da" ? "Besøg af" : "Visit from"} ${who}`;
}

if (typeof module !== "undefined") module.exports = { guestsOf, splitPeople, residentsFirst, visitFrom };
