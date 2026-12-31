"use strict";
/** "Bor her" and "Gæster": guests are named and recognised like everyone, but don't live here (no home/away, "Besøg af"). */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { make } = require("./fake-ui");
const { Settings } = require("../src/settings");
const { guestsOf, splitPeople, residentsFirst, visitFrom } = require("../ui/guests");
const { searchTerms, visitMatchesSearch } = require("../ui/search");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "en-guests-"));

async function serve() {
  const f = make({ dir: tmp() });
  const port = await f.ui.listen(0, "127.0.0.1");
  const act = (action, args) => fetch(`http://127.0.0.1:${port}/api/action`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, args }) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  return { ...f, act };
}

test("settings: no guests by default - everyone lives here; a guest is always one of the household's names", () => {
  const s = new Settings(tmp(), {});
  assert.deepEqual(s.get().guests, [], "an existing install: everyone lives here, nothing to migrate");
  s.set({ household: ["Anna", "Bo", "Cy"], guests: [" Cy ", "Cy"] });
  assert.deepEqual(s.get().guests, ["Cy"], "trimmed, once each");
  s.set({ guests: ["Cy", "Nobody"] });
  assert.deepEqual(s.get().guests, ["Cy"], "a name not in the household is never a guest");
  s.set({ household: ["Anna", "Bo"] });
  assert.deepEqual(s.get().guests, [], "removed from the household: gone from the guests too");
  assert.throws(() => s.set({ guests: ["x".repeat(41)] }), (e) => e.code === "invalid");
});

test("the page: a new name as Bor her or Gæst, one tap moves a person, rename and delete follow", async () => {
  const s = await serve();
  await s.act("add_person", { name: "Cy", guest: true });
  await s.act("add_person", { name: "Rex" });
  assert.ok(s.settings.get().household.includes("Cy") && s.settings.get().household.includes("Rex"));
  assert.deepEqual(s.settings.get().guests, ["Cy"], "added as a guest; the other one lives here (the default)");
  await s.act("set_guest", { name: "Bo", guest: true });
  assert.deepEqual(s.settings.get().guests, ["Cy", "Bo"]);
  await s.act("set_guest", { name: "Cy", guest: false });
  assert.deepEqual(s.settings.get().guests, ["Bo"], "moved back to Bor her");
  assert.ok(s.settings.get().household.includes("Cy"), "moving never removes the name (faces, learning keep working)");
  const bad = await s.act("set_guest", { name: "Nobody", guest: true });
  assert.equal(bad.status, 400);
  await s.act("rename_person", { from: "Bo", to: "Bob" });
  assert.deepEqual(s.settings.get().guests, ["Bob"], "renamed: still a guest");
  await s.act("forget_person", { name: "Bob" });
  assert.deepEqual(s.settings.get().guests, []);
  await s.ui.close();
});

test("wording: Bor her / Gæster split, residents first, 'Besøg af …'", () => {
  const st = { household: ["Anna", "Cy", "Bo", "Rex"], guests: ["Cy", "Rex", "Gone"] };
  assert.deepEqual([...guestsOf(st)], ["Cy", "Rex"]);
  assert.deepEqual(splitPeople(st), { home: ["Anna", "Bo"], guests: ["Cy", "Rex"] });
  assert.deepEqual(residentsFirst(["Cy", "Anna", "Rex", "Bo"], st), ["Anna", "Bo", "Cy", "Rex"]);
  assert.deepEqual(splitPeople({ household: ["Anna"] }), { home: ["Anna"], guests: [] }, "no guests setting: everyone lives here");
  assert.equal(visitFrom(["Cy"], "da"), "Besøg af Cy");
  assert.equal(visitFrom(["Cy", "Rex"], "da"), "Besøg af Cy og Rex");
  assert.equal(visitFrom(["Anna", "Cy", "Rex"], "en"), "Visit from Anna, Cy and Rex");
});

test("the page shows guests in their own section and 'Besøg af' on a visit with a guest", () => {
  const src = fs.readFileSync(path.join(__dirname, "../ui/app.js"), "utf8");
  assert.match(src, /splitPeople\(S\.settings\)/, "People: Bor her and Gæster");
  assert.match(src, /guestChip\(/, "a guest's visit: Besøg af …");
  assert.match(src, /"add_person", \{ name: v, guest: newKind === "guest" \}/, "a new name: Bor her or Gæst");
  assert.match(fs.readFileSync(path.join(__dirname, "../ui/index.html"), "utf8"), /guests\.js/);
});

test("search: 'gæst' finds the visits of guests", () => {
  const V = [{ id: "a", start: 1, people: [{ name: "Cy" }] }, { id: "b", start: 1, people: [{ name: "Anna" }] },
    { id: "c", start: 1, people: [{ name: "Cy", maybe: true }] }];
  const find = (q) => V.filter((v) => visitMatchesSearch(v, searchTerms(q), { guests: ["Cy"] })).map((v) => v.id);
  assert.deepEqual(find("gæst"), ["a"]);
  assert.deepEqual(find("guests"), ["a"]);
  assert.deepEqual(find("anna"), ["b"]);
});
