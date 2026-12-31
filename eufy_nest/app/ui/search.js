/* EufyNest page: free-text search over the kept visits, Danish and English. Every term must match (AND):
 *   a name ("Cy"), a car's name or colour ("hvid bil", "Familiebilen"), a camera ("Baghave"),
 *   a time ("i dag", "i går", "denne uge" / "today", "yesterday", "this week"),
 *   a kind ("dyr", "pakke", "ukendt", "ringede", "gæst" / "animal", "package", "unknown", "rang", "guest"). */
"use strict";

const SEARCH_PHRASES = { "i dag": "@today", "i går": "@yesterday", "i gaar": "@yesterday", "denne uge": "@week", "this week": "@week" };
const SEARCH_WORDS = {
  today: "@today", idag: "@today", yesterday: "@yesterday", igår: "@yesterday",
  dyr: "#animal", animal: "#animal", animals: "#animal", pakke: "#package", pakker: "#package", package: "#package", packages: "#package",
  ukendt: "#unknown", ukendte: "#unknown", unknown: "#unknown", ringede: "#rang", ring: "#rang", rang: "#rang", ringet: "#rang",
  bil: "#car", biler: "#car", car: "#car", cars: "#car", person: "#person", personer: "#person", people: "#person",
  cykel: "#bicycle", bicycle: "#bicycle",
  gæst: "#guest", gæster: "#guest", gaest: "#guest", guest: "#guest", guests: "#guest",
};
// colour words in both languages -> the add-on's colour names (and how the car lookups write them)
const SEARCH_COLOURS = { hvid: "white", white: "white", sort: "black", black: "black", grå: "grey", graa: "grey", grey: "grey", gray: "grey", sølv: "grey",
  silver: "grey", rød: "red", red: "red", blå: "blue", blue: "blue", grøn: "green", green: "green", gul: "yellow", yellow: "yellow", brun: "brown", brown: "brown" };

/** "hvid bil i går" -> ["=white", "#car", "@yesterday"] */
function searchTerms(q) {
  let s = ` ${String(q || "").toLowerCase().trim()} `;
  for (const [p, tok] of Object.entries(SEARCH_PHRASES)) s = s.split(` ${p} `).join(` ${tok} `);
  return s.split(/\s+/).filter(Boolean).map((w) => SEARCH_WORDS[w] || (SEARCH_COLOURS[w] ? `=${SEARCH_COLOURS[w]}` : w));
}

function dayStart(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); }

function visitUnknown(v) {
  return (v.people || []).some((p) => !p.name || p.maybe)
    || (!(v.people || []).length && ((v.kinds || []).includes("person") || (v.labels || []).includes("person") || v.rang));
}

/** Does one visit match every term? (`cars` - the saved cars, for their names and colours; `guests` - who doesn't live here) */
function visitMatchesSearch(v, terms, { now = Date.now(), cars = [], guests = [] } = {}) {
  const labels = new Set([...(v.labels || []), ...((v.kinds || []).includes("person") ? ["person"] : [])]);
  const vcars = (v.cars || []).map((c) => ({ ...c, ...(cars.find((s) => s.plate && s.plate === c.plate) || {}) }));
  const hay = [...(v.people || []).map((p) => p.name || ""), ...(v.animals || []).map((a) => a.name || ""), ...(v.cameras || []).map((c) => c.name || ""),
    ...vcars.map((c) => `${c.name || ""} ${c.make || ""} ${c.model || ""} ${c.colour || ""}`)].join(" ").toLowerCase();
  const today = dayStart(now);
  return terms.every((t) => {
    if (t === "@today") return v.start >= today;
    if (t === "@yesterday") return v.start >= today - 864e5 && v.start < today;
    if (t === "@week") return v.start >= today - 6 * 864e5;
    if (t === "#unknown") return visitUnknown(v);
    if (t === "#rang") return !!v.rang;
    if (t === "#guest") return (v.people || []).some((p) => p.name && !p.maybe && guests.includes(p.name));
    if (t === "#package") return (v.kinds || []).some((k) => k.startsWith("package_"));
    if (t === "#car") return labels.has("car") || vcars.length > 0;
    if (t[0] === "#") return labels.has(t.slice(1));
    if (t[0] === "=") {
      // a colour: a car of that colour (its own read colour, or the saved car's - "Hvid" from the lookup)
      const want = t.slice(1);
      return vcars.some((c) => c.colour && (String(c.colour).toLowerCase() === want || SEARCH_COLOURS[String(c.colour).toLowerCase()] === want));
    }
    return hay.includes(t);
  });
}

if (typeof module !== "undefined") module.exports = { searchTerms, visitMatchesSearch };
