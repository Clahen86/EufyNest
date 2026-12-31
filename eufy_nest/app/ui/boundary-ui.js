/* EufyNest - Grænser 2.0 on the page: several lines per camera, each for one thing (🏠 hjemme/ude, 🔔 besked, 🧒 børn,
 * 🚗 bil, 📦 tæl). Indstillinger → Grænser lists them (a small picture of each line, a switch), "Ny streg" asks what
 * it's for and on which camera, then opens the editor: full screen and dark, the picture edge to edge, a thin glass bar
 * (Foreslå, ▶ Afspil ugen, Mere, Gem). The line is white with small chevrons pointing to the out side; the sides are only
 * tinted near it (out orange, home green; tap a side to flip). Instead of every walk, a dot where each walk crossed
 * (orange out, green in) and a faint one for a near miss - tap one: "Bo · i går 14.03 · ud". "▶ Afspil ugen" plays the
 * week's walks as dots moving over the picture in ~10 s; a dot crossing the line flashes and says who.
 * Uses app.js's globals (S, t, lang, $, esc, fmt, api, toast, errText, load, closeSheet, dayLabel, hhmm). */
"use strict";

const BG = window.BoundaryGeo;
let BD = null;  // the line being edited (see bdOpen)
const BD_Z = 2.5, BD_R = 54;  // the loupe: how much bigger, its radius in px
const BD_KINDS = ["home", "alert", "kids", "car", "count"];
// each kind's icon (drawn - the same on every phone) and colour
const BD_ICO = {
  home: '<path d="M4 11.2 12 4.5l8 6.7V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z"/>',
  alert: '<path d="M12 4a5.5 5.5 0 0 0-5.5 5.5c0 4-1.8 5.6-2.3 6.3h15.6c-.5-.7-2.3-2.3-2.3-6.3A5.5 5.5 0 0 0 12 4zM9.8 19a2.3 2.3 0 0 0 4.4 0"/>',
  kids: '<circle cx="12" cy="6.2" r="2.4"/><path d="M8 11.5 12 10l4 1.5M12 10v5m0 0-2.6 4.8M12 15l2.6 4.8"/>',
  car: '<path d="M5 15.5h14l-1.6-5.3A2 2 0 0 0 15.5 8.8h-7a2 2 0 0 0-1.9 1.4zM4 15.5v3m16-3v3M7.6 15.6h.1m8.6 0h.1"/>',
  count: '<path d="M7 5v14M11.5 5v14M16 5v14M4.5 15.5 19 8.5"/>',
};
const bdIco = (k) => `<svg class="bdico" viewBox="0 0 24 24" aria-hidden="true">${BD_ICO[k] || ""}</svg>`;
const BD_PLAY_S = 10;  // "Afspil ugen": the week in about this many seconds

const BDT = {
  da: {
    sec: "Grænser", secTxt: "Streger på kameraernes billede – hver til én ting. Uden streger virker alt som før.",
    kinds: { home: "Hjemme/ude", alert: "Besked", kids: "Børn", car: "Bil", count: "Tæl" },
    kindTxt: { home: "Man er først ude, når fødderne krydser stregen – færre fejl", alert: "En besked, når nogen krydser stregen",
               kids: "En besked, når et af børnene går ud over stregen", car: "Ser når bilen kører ud – og kommer hjem",
               count: "Tæller hvor mange der går ind og ud hver dag" },
    none: "Ingen streger endnu", noneTxt: "Tegn en streg ved udkørslen, så ved EufyNest bedre, hvornår I er ude.",
    back: "Tilbage", add: "Ny streg", addOn: "Ny streg på {c}", what: "Hvad skal stregen bruges til?", which: "Hvilket kamera?", hasHome: "Har allerede en",
    camLines: "Grænser – {c}", off: "Slået fra", roles: "Kameraernes rolle", rolesTxt: "Hvad hvert kamera kigger på – bruges til hjemme/ude.",
    auto: "Automatisk", autoTxt: "Det, EufyNest selv klarer. Alt kan slås fra.",
    autoSuggest: ["Find udkørslen selv", "Efter en uge med ture: én besked med et forslag til stregen"],
    autoRecheck: ["Tjek stregen hver uge", "Fanger stregen under halvdelen af turene ud, foreslås en bedre her"],
    autoPtz: ["Find selv kameraer der drejer", "Stregen følger med, når et pan-tilt-kamera drejer"],
    sugBanner: "Jeg har fundet jeres udkørsel", sugBannerTxt: "Stregen fanger {n} af {m} ture – se forslaget", sugSee: "Se forslaget", sugNo: "Nej tak",
    better: "Bedre streg fundet", today: "I dag {i} ind · {o} ud", presenceOff: "Virker når Hjemme/ude er slået til",
    // the editor
    suggest: "Foreslå", play: "Afspil ugen", stop: "Stop", more: "Mere", save: "Gem", close: "Luk", help: "Hjælp",
    catch: "{n} af {m} ture ud", outIn: "{o} ud · {i} ind", alertN: "{n} beskeder i ugen", alertNight: "{n} krydsninger i ugen",
    kidsN: "{n} gange ud i ugen", kidsPick: "Vælg hvem under Mere", carN: "{o} kørte ud · {i} kom hjem", countN: "{i} ind · {o} ud i ugen",
    noPaths: "Ingen ture endnu", noCars: "Ingen biler endnu",
    warn: { reach: "Ingen når stregen", edge: "Tæt på kanten", few: "Fanger under halvdelen" },
    out: "Ude", home: "Hjemme", outS: "Ud", inS: "Ind", dirOut: "ud", dirIn: "ind", near: "tæt på", someone: "Nogen", aCar: "Bil",
    sugDone: "Streg foreslået ud fra ugens ture", sugFew: "Der skal flere ture til – prøv igen om et par dage", sugNone: "Fandt ingen god streg – tegn den selv",
    hints: [["↔", "Træk i punkterne"], ["+", "Tryk på stregen for et knæk"], ["⏱", "Hold på et punkt for at fjerne det"],
            ["⇅", "Tryk på en side for at vende ude og hjemme"], ["●", "Prikkerne: hvor ugens ture krydsede (orange ud, grøn ind)"], ["▶", "Afspil ugen viser turene"]],
    flipIO: "Tryk på en side for at vende ud og ind", removed: "Punktet er fjernet", saved: "Stregen er gemt", deleted: "Stregen er slettet", delAsk: "Slette stregen?",
    // the Mere sheet
    name: "Navn", namePh: "fx Indkørsel", dir: "Hvornår", dirs: { both: "Begge veje", out: "Kun ud", in: "Kun ind" },
    night: ["Kun om natten", "Når solen er nede"], to: "Besked til", toSame: "Samme telefoner som de andre beskeder",
    who: "Hvem", whoNone: "Tilføj navne under Personer først", carNotify: ["Besked når bilen kører eller kommer hjem", "Ellers står det kun på besøget"],
    notify: ["Send besked", "Til telefonerne herunder"], countTxt: "Nulstilles ved midnat · sensor i Home Assistant: {n}",
    homeTxt: "Bruges til hjemme/ude: man er først ude, når fødderne krydser stregen udad.",
    enabled: "Stregen er slået til", ptz: ["Kameraet drejer (pan-tilt)", "Tegn stregen i kameraets hjemmeposition – den flyttes med"],
    ptzAuto: "Fundet af sig selv", fresh: "Nyt billede", del: "Slet streg", done: "Færdig",
    crossedOut: "{n} krydsede grænsen – ude kl. {t}", crossedIn: "{n} krydsede grænsen – hjemme kl. {t}",
    carOut: "{c} kørte ud kl. {t}", carIn: "{c} kom hjem kl. {t}", theCar: "Bilen",
  },
  en: {
    sec: "Boundaries", secTxt: "Lines on the cameras' pictures – each for one thing. Without lines everything works as before.",
    kinds: { home: "Home/away", alert: "Alert", kids: "Kids", car: "Car", count: "Count" },
    kindTxt: { home: "Someone is only away once their feet cross the line – fewer mistakes", alert: "A notification when someone crosses the line",
               kids: "A notification when one of the kids goes out over the line", car: "Sees the car drive out – and come home",
               count: "Counts how many go in and out each day" },
    none: "No lines yet", noneTxt: "Draw a line at the end of the drive, so EufyNest knows better when you're out.",
    back: "Back", add: "New line", addOn: "New line on {c}", what: "What is the line for?", which: "Which camera?", hasHome: "Has one already",
    camLines: "Boundaries – {c}", off: "Off", roles: "What the cameras watch", rolesTxt: "What each camera looks at – used for home/away.",
    auto: "Automatic", autoTxt: "What EufyNest does by itself. All can be turned off.",
    autoSuggest: ["Find the way out by itself", "After a week of walks: one notification with a suggested line"],
    autoRecheck: ["Check the line every week", "If it catches under half the walks out, a better one is suggested here"],
    autoPtz: ["Find turning cameras by itself", "The line moves along when a pan-tilt camera turns"],
    sugBanner: "I found your way out", sugBannerTxt: "The line catches {n} of {m} walks – see the suggestion", sugSee: "See it", sugNo: "No thanks",
    better: "Better line found", today: "Today {i} in · {o} out", presenceOff: "Works when Home/away is on",
    suggest: "Suggest", play: "Play week", stop: "Stop", more: "More", save: "Save", close: "Close", help: "Help",
    catch: "{n} of {m} walks out", outIn: "{o} out · {i} in", alertN: "{n} alerts this week", alertNight: "{n} crossings this week",
    kidsN: "{n} times out this week", kidsPick: "Pick who under More", carN: "{o} drove out · {i} came home", countN: "{i} in · {o} out this week",
    noPaths: "No walks yet", noCars: "No cars yet",
    warn: { reach: "Nobody reaches the line", edge: "Close to the edge", few: "Catches under half" },
    out: "Out", home: "Home", outS: "Out", inS: "In", dirOut: "out", dirIn: "in", near: "close", someone: "Someone", aCar: "Car",
    sugDone: "Line suggested from this week's walks", sugFew: "Needs more walks – try again in a few days", sugNone: "Found no good line – draw it yourself",
    hints: [["↔", "Drag the points"], ["+", "Tap the line for a bend"], ["⏱", "Hold a point to remove it"],
            ["⇅", "Tap a side to swap out and home"], ["●", "The dots: where this week's walks crossed (orange out, green in)"], ["▶", "Play week shows the walks"]],
    flipIO: "Tap a side to swap out and in", removed: "Point removed", saved: "Line saved", deleted: "Line deleted", delAsk: "Delete the line?",
    name: "Name", namePh: "e.g. Driveway", dir: "When", dirs: { both: "Both ways", out: "Only out", in: "Only in" },
    night: ["Only at night", "When the sun is down"], to: "Notify", toSame: "The same phones as the other notifications",
    who: "Who", whoNone: "Add names under People first", carNotify: ["Notify when the car leaves or comes home", "Otherwise it's only on the visit"],
    notify: ["Send a notification", "To the phones below"], countTxt: "Resets at midnight · sensor in Home Assistant: {n}",
    homeTxt: "Used for home/away: someone is only away once their feet cross the line outwards.",
    enabled: "The line is on", ptz: ["The camera turns (pan-tilt)", "Draw the line in the camera's home position – it moves along"],
    ptzAuto: "Found by itself", fresh: "New picture", del: "Delete line", done: "Done",
    crossedOut: "{n} crossed the boundary – out at {t}", crossedIn: "{n} crossed the boundary – home at {t}",
    carOut: "{c} drove out at {t}", carIn: "{c} came home at {t}", theCar: "The car",
  },
};
const bt = () => BDT[lang] || BDT.en;

const BDI = {
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
  spark: '<svg viewBox="0 0 24 24"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM18.5 15l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" fill="currentColor"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect x="7" y="6" width="3.6" height="12" rx="1" fill="currentColor"/><rect x="13.4" y="6" width="3.6" height="12" rx="1" fill="currentColor"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5.5" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="18.5" cy="12" r="2" fill="currentColor"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
  chev: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warn: '<svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 10v4.5M12 17.3v.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
};

const bdVibe = (ms = 10) => { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (_e) { /* not here */ } };
const bdReduced = () => { try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_e) { return false; } };
const bdCam = (sn) => (S.cameras || []).find((c) => c.sn === sn) || null;
const bdLines = () => S.lines || [];
const bdName = (l) => l.name || bt().kinds[l.kind];

/* ---------- Indstillinger → Grænser ---------- */

/** A line drawn small on its camera's picture (the list's cards, the camera's lines). */
function bdThumb(l) {
  const pts = (l.points || []).map((p) => `${(p[0] * 160).toFixed(1)},${(p[1] * 90).toFixed(1)}`).join(" ");
  return `<span class="bdlthumb"><img alt="" loading="lazy" src="api/boundary/${esc(l.sn)}.jpg"><svg viewBox="0 0 160 90" preserveAspectRatio="none">
    <polyline class="bdtl" points="${pts}"/></svg><i class="k-${l.kind}">${bdIco(l.kind)}</i></span>`;
}

function bdStatus(l) {
  const b = bt(), cam = bdCam(l.sn);
  const what = !l.enabled ? b.off : l.kind === "count" && l.count ? fmt(b.today, { i: l.count.in, o: l.count.out })
    : l.kind === "home" && !S.settings.presence ? b.presenceOff : l.name ? b.kinds[l.kind] : "";
  return [cam ? esc(cam.name) : "", what].filter(Boolean).join(" · ");
}

function bdCard(l) {
  return `<div class="bdlc ${l.enabled ? "" : "off"}" data-bdedit="${esc(l.id)}" role="button" tabindex="0">${bdThumb(l)}
    <div class="grow"><b>${esc(bdName(l))}</b><div class="muted small">${bdStatus(l)}</div>
      ${l.better ? `<span class="bdbadge">${esc(bt().better)}</span>` : ""}</div>
    <label class="tg" data-bdstop><input type="checkbox" data-bdon="${esc(l.id)}" ${l.enabled ? "checked" : ""} aria-label="${esc(bt().enabled)}"><span></span></label></div>`;
}

/** The section itself (Indstillinger): the suggestion waiting, the lines, the cameras' roles, the automatic parts. */
function bdSection() {
  if (!(S.cameras || []).length) return "";
  const b = bt(), lines = bdLines(), a = S.lines_auto || {}, sug = S.lines_suggest;
  const sw = (k, [h, txt]) => `<label class="switch"><div class="txt"><b>${h}</b><span class="muted small">${txt}</span></div>
    <span class="tg"><input type="checkbox" data-bdauto="${k}" ${a[k] ? "checked" : ""}><span></span></span></label>`;
  const roles = S.settings.presence ? `<div class="card"><b>${b.roles}</b><p class="muted small" style="margin:2px 0 8px">${b.rolesTxt}</p>
    ${S.cameras.map((c) => `<div class="bdrole"><span>${esc(c.name)}</span><select data-role="${esc(c.sn)}">${Object.entries(t.s.roles).map(([k, l]) => `<option value="${k}" ${(S.roles[c.sn] || "none") === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>`).join("")}</div>` : "";
  const banner = sug ? `<div class="card bdsugb"><span class="bdsugi">${BDI.spark}</span><div class="grow"><b>${b.sugBanner}</b>
      <div class="muted small">${fmt(b.sugBannerTxt, { n: sug.caught, m: sug.n })}</div>
      <div class="actions"><button class="primary" data-bdsug="see">${b.sugSee}</button><button data-bdsug="no">${b.sugNo}</button></div></div></div>` : "";
  return `<h2 id="lines">${b.sec}</h2>${banner}<div class="card bdlist">
      ${lines.length ? lines.map(bdCard).join("") : `<div class="bdempty k-home"><span class="bdke">${bdIco("home")}</span><b>${b.none}</b><p class="muted small">${b.noneTxt}</p></div>`}
      <button class="primary bdnewbtn" data-bdnew="">${BDI.plus}${b.add}</button></div>
    ${roles}
    <div class="card"><b>${b.auto}</b><p class="muted small" style="margin:2px 0 4px">${b.autoTxt}</p>
      ${sw("suggest", b.autoSuggest)}${sw("recheck", b.autoRecheck)}${sw("ptz", b.autoPtz)}</div>`;
}

/** The camera tile's Grænse pill: that camera's lines (none yet: straight to "Ny streg" on it). */
function openCamLines(sn) {
  const c = bdCam(sn), b = bt();
  if (!c) return;
  const mine = bdLines().filter((l) => l.sn === sn);
  if (!mine.length) { bdNew(sn); return; }
  $("#sheet").innerHTML = `<div class="panel"><h3>${fmt(b.camLines, { c: c.name })}</h3><div class="card bdlist">${mine.map(bdCard).join("")}
    <button class="primary bdnewbtn" data-bdnew="${esc(sn)}">${BDI.plus}${fmt(b.addOn, { c: c.name })}</button></div>
    <div class="actions"><button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
}

/** "Ny streg": first what it's for (five big choices), then the camera (skipped with one, or when given). */
function bdNew(sn = "", kind = "") {
  const b = bt();
  if (!kind) {
    $("#sheet").innerHTML = `<div class="panel bdchoose"><h3>${b.what}</h3>
      ${BD_KINDS.map((k) => `<button class="bdkind k-${k}" data-bdkind="${k}" data-bdsn="${esc(sn)}"><span class="bdke">${bdIco(k)}</span>
        <span class="grow"><b>${b.kinds[k]}</b><span>${b.kindTxt[k]}</span></span>${BDI.chev}</button>`).join("")}
      <div class="actions"><button data-close>${t.cancel || t.close}</button></div></div>`;
    $("#sheet").hidden = false;
    return;
  }
  const cams = S.cameras || [];
  const hasHome = (x) => kind === "home" && bdLines().some((l) => l.sn === x.sn && l.kind === "home");
  if (sn || cams.length === 1) {
    const c = bdCam(sn) || cams[0];
    const own = hasHome(c) && bdLines().find((l) => l.sn === c.sn && l.kind === "home");
    if (own) { bdOpen({ id: own.id }); return; }
    bdOpen({ sn: c.sn, kind });
    return;
  }
  $("#sheet").innerHTML = `<div class="panel bdchoose"><h3><span class="bdke sm k-${kind}">${bdIco(kind)}</span>${b.which}</h3><div class="bdcams">
    ${cams.map((c) => `<button class="bdcamc" data-bdkind="${kind}" data-bdsn="${esc(c.sn)}"><img alt="" src="api/snapshot/${esc(c.sn)}.jpg?t=${c.snapshot_at || 0}">
      <span>${esc(c.name)}${hasHome(c) ? `<small>${b.hasHome}</small>` : ""}</span></button>`).join("")}</div>
    <div class="actions"><button data-bdnew="">${bt().back}</button><button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
}

/* ---------- the editor ---------- */

/**
 * The full-screen editor: {id} an existing line, {sn, kind} a new one, {sn, kind, points, out} a suggested one (the
 * notification's "se forslaget"), {id, better: true} an existing one with the weekly re-check's line in it.
 */
async function bdOpen(o) {
  const was = o.id ? bdLines().find((l) => l.id === o.id) : null;
  const sn = was ? was.sn : o.sn, kind = was ? was.kind : o.kind || "home";
  const c = bdCam(sn);
  if (!c) return;
  let r;
  try { r = await api(`api/boundary/${encodeURIComponent(sn)}`); } catch (e) { toast(errText(e)); return; }
  const src = was || {};
  BD = { id: was ? was.id : null, sn, kind, cam: c.name, fresh: !r.picture, v: Date.now(), sel: -1, hi: null, drag: null, play: null,
         paths: kind === "car" ? r.car_paths || [] : r.paths || [], score: null, hint: true,
         line: src.points ? { points: src.points.map((p) => [...p]), out: src.out } : { points: [[0.22, 0.74], [0.78, 0.74]], out: -1 },
         d: { name: src.name || "", enabled: src.enabled !== false, dir: src.dir || (kind === "kids" ? "out" : "both"), night_only: !!src.night_only,
              notify: { on: src.notify ? !!src.notify.on : kind === "alert" || kind === "kids", targets: [...((src.notify || {}).targets || [])] },
              persons: [...(src.persons || [])], ptz: was ? !!was.ptz : !!r.ptz },
         ptzBy: was ? was.ptz_by : null, count: was && was.count };
  if (o.points) BD.line = { points: o.points.map((p) => [...p]), out: o.out };
  else if (o.better && was && was.better) BD.line = { points: was.better.points.map((p) => [...p]), out: was.better.out };
  else if (!was) { const s = BG.suggest(BD.paths); if (s) BD.line = { points: s.points, out: s.out }; }
  const b = bt();
  $("#sheet").classList.add("bdfs");
  $("#sheet").innerHTML = `<div class="bde" id="bde">
    <div class="bdstage" id="bdstage">
      <img id="bdimg" alt="" draggable="false" src="${bdPic()}">
      <svg id="bdsvg" aria-hidden="true"><g id="bdsides"></g><g id="bdlinegrp"></g><g id="bddots"></g></svg>
      <canvas id="bdcv" aria-hidden="true"></canvas>
      <div id="bdui"></div>
      <div class="bdprog" id="bdprog" hidden><i></i></div>
    </div>
    <div class="bdloupe" id="bdloupe" hidden><svg id="bdloupesvg"><image id="bdloupeimg" preserveAspectRatio="none"/><g id="bdloupeline"></g></svg></div>
    <div class="bdtop">
      <button class="bdg bdround" id="bdclose" aria-label="${b.close}">${BDI.close}</button>
      <div class="bdg bdtitle k-${kind}"><span class="bdke">${bdIco(kind)}</span><span class="grow"><b id="bdtname">${esc(BD.d.name || b.kinds[kind])}</b><small>${esc(c.name)}</small></span></div>
      <button class="bdg bdround" id="bdhelpbtn" aria-label="${b.help}">?</button>
    </div>
    <div class="bdchips"><span class="bdg bdcount" id="bdsum" aria-live="polite"></span><span class="bdwarnc" id="bdwarn" hidden></span></div>
    <div class="bdunder" id="bdunder"><div class="bdg bdinfo" id="bdpick" hidden></div><div class="bdlegend" id="bdlegend"></div><div class="bdhint" id="bdhint">${esc(b.hints[0][1])} · ${esc((kind === "home" ? b.hints[3][1] : b.flipIO).toLowerCase())}</div></div>
    <div class="bdg bdbar">
      <button id="bdsuggest">${BDI.spark}<span>${b.suggest}</span></button>
      <button id="bdplaybtn">${BDI.play}<span>${b.play}</span></button>
      <button id="bdmore">${BDI.more}<span>${b.more}</span></button>
      <button class="bdsave" id="bdsave">${b.save}</button>
    </div>
    <div class="bdsheet" id="bdmoresheet" hidden></div>
    <div class="bdhelp" id="bdhelp" hidden><div class="bdg bdhelpc">${b.hints.map(([i, h]) => `<div class="bdhr"><span>${i}</span>${esc(h)}</div>`).join("")}
      <button class="bdsave" id="bdhelpok">OK</button></div></div>
  </div>`;
  $("#sheet").hidden = false;
  bdWire();
  const img = $("#bdimg");
  const ready = () => { bdFit(); bdDraw(); };
  if (img.complete && img.naturalWidth) ready(); else img.addEventListener("load", ready, { once: true });
  bdFit();
  bdDraw();
}

function bdPic() { return `api/boundary/${encodeURIComponent(BD.sn)}.jpg?v=${BD.v}${BD.fresh ? "&fresh=1" : ""}`; }

/** The picture as large as it fits (contain), between the top chips and the bar - letterboxed black. */
function bdFit() {
  const st = $("#bdstage"), img = $("#bdimg");
  if (!st) return;
  const W = window.innerWidth, H = window.innerHeight, top = 112, bottom = 128;
  const ar = img && img.naturalWidth ? img.naturalWidth / img.naturalHeight : 16 / 9;
  let w = W, h = w / ar;
  if (h > H - top - bottom) { h = Math.max(120, H - top - bottom); w = h * ar; }
  const y = top + Math.max(0, (H - top - bottom - h) / 2) - Math.min(40, Math.max(0, (H - top - bottom - h) / 4));
  st.style.cssText = `width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;left:${((W - w) / 2).toFixed(1)}px;top:${y.toFixed(1)}px`;
  const u = $("#bdunder");
  if (u) u.style.top = `${(y + h + 14).toFixed(1)}px`;
  const cv = $("#bdcv"), dpr = window.devicePixelRatio || 1;
  if (cv) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
}

/** The stage's size in px (the picture as shown). */
function bdBox() { const st = $("#bdstage"); return st ? st.getBoundingClientRect() : { width: 1, height: 1, left: 0, top: 0 }; }

/** The chevrons pointing to the out side: one every ~58 px along the line, just off it on the out side. */
function bdMarks(pts, out, W, H) {
  const marks = [];
  let n = 0;
  for (let k = 0; k + 1 < pts.length; k++) {
    const ax = pts[k][0] * W, ay = pts[k][1] * H, bx = pts[k + 1][0] * W, by = pts[k + 1][1] * H, len = Math.hypot(bx - ax, by - ay);
    if (len < 34) continue;
    const ang = (Math.atan2(((by - ay) / len) * out, ((bx - ax) / len) * out) * 180) / Math.PI;  // (local +y turned to the out side)
    const cnt = Math.max(1, Math.floor(len / 58));
    for (let j = 0; j < cnt; j++) {
      const f = (j + 0.5) / cnt, x = ax + f * (bx - ax), y = ay + f * (by - ay);
      marks.push(`<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${ang.toFixed(1)})"><path class="bdchev" style="animation-delay:${((n++ % 4) * 0.35).toFixed(2)}s" d="M-5,9 L0,14 L5,9"/></g>`);
    }
  }
  return marks.join("");
}

/** The count chip's text and colour: what the line would have done this week, by its kind. */
function bdScore() {
  const b = bt(), L = BD.line, P = BD.paths || [];
  if (!P.length) return { txt: BD.kind === "car" ? b.noCars : b.noPaths, cls: "", n: 0, warn: null };
  const q = BG.quality(P, L);
  if (BD.kind === "home") {
    if (q.leaving) {
      const cls = q.caught >= q.leaving * 0.75 ? "good" : q.caught >= q.leaving / 2 ? "mid" : "bad";
      return { txt: fmt(b.catch, { n: "\u0001", m: q.leaving }).replace("\u0001", `<b>${q.caught}</b>`), cls, n: q.caught, warn: q.warn };
    }
    return { txt: fmt(b.outIn, { o: q.out, i: q.in }), cls: "", n: q.out, warn: q.warn };
  }
  const warn = q.warn === "reach" ? "reach" : null;
  if (BD.kind === "alert") {
    const n = BD.d.dir === "out" ? q.out : BD.d.dir === "in" ? q.in : q.out + q.in;
    return { txt: fmt(BD.d.night_only ? b.alertNight : b.alertN, { n: "\u0001" }).replace("\u0001", `<b>${n}</b>`), cls: n ? "good" : "", n, warn };
  }
  if (BD.kind === "kids") {
    if (!BD.d.persons.length) return { txt: b.kidsPick, cls: "mid", n: 0, warn };
    const n = BG.dots(P, L).filter((d) => d.dir === "out" && BD.d.persons.includes(d.name)).length;
    return { txt: fmt(b.kidsN, { n: "\u0001" }).replace("\u0001", `<b>${n}</b>`), cls: n ? "good" : "", n, warn };
  }
  if (BD.kind === "car") return { txt: fmt(b.carN, { o: q.out, i: q.in }), cls: q.out + q.in ? "good" : "", n: q.out + q.in, warn };
  return { txt: fmt(b.countN, { i: q.in, o: q.out }), cls: q.out + q.in ? "good" : "", n: q.out + q.in, warn };
}

function bdDraw() {
  if (!BD || !$("#bdstage")) return;
  const b = bt(), L = BD.line, pts = L.points;
  const box = bdBox(), W = Math.max(1, box.width), H = Math.max(1, box.height);
  const P = (p) => `${(p[0] * W).toFixed(1)},${(p[1] * H).toFixed(1)}`;
  $("#bdsvg").setAttribute("viewBox", `0 0 ${W.toFixed(1)} ${H.toFixed(1)}`);
  // the two sides, tinted only near the line: out orange, home green - each fading out within ~60 px
  const sd = BG.sides(pts);
  const outPoly = L.out > 0 ? sd.plus : sd.minus, homePoly = L.out > 0 ? sd.minus : sd.plus;
  const px = pts.map((p) => [p[0] * W, p[1] * H]);
  let nx = 0, ny = 0;
  for (let k = 0; k + 1 < px.length; k++) { nx += -(px[k + 1][1] - px[k][1]); ny += px[k + 1][0] - px[k][0]; }
  const nl = Math.hypot(nx, ny) || 1, npx = [(nx / nl) * L.out, (ny / nl) * L.out];
  const mid = px[Math.floor((px.length - 1) / 2)], mid2 = px[Math.ceil((px.length - 1) / 2)];
  const cx = (mid[0] + mid2[0]) / 2, cy = (mid[1] + mid2[1]) / 2, reach = 56;
  // (the tint: a band on each side of each segment, fading out within ~56 px - only along the line as drawn; the whole
  // sides stay as invisible tap targets for flipping)
  let defs = "", bands = "";
  for (let k = 0; k + 1 < px.length; k++) {
    const a = px[k], c = px[k + 1], len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (len < 1) continue;
    const n = [(-(c[1] - a[1]) / len) * L.out, ((c[0] - a[0]) / len) * L.out], m = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
    for (const [sgn, rgb, cls] of [[1, "255,149,0", "o"], [-1, "48,209,88", "h"]]) {
      const id = `bdg${cls}${k}`, e = [n[0] * sgn * reach, n[1] * sgn * reach];
      defs += `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${m[0].toFixed(1)}" y1="${m[1].toFixed(1)}" x2="${(m[0] + e[0]).toFixed(1)}" y2="${(m[1] + e[1]).toFixed(1)}">
        <stop offset="0" stop-color="rgb(${rgb})" stop-opacity=".38"/><stop offset=".5" stop-color="rgb(${rgb})" stop-opacity=".1"/><stop offset="1" stop-color="rgb(${rgb})" stop-opacity="0"/></linearGradient>`;
      bands += `<polygon class="bdband" fill="url(#${id})" points="${[a, c, [c[0] + e[0], c[1] + e[1]], [a[0] + e[0], a[1] + e[1]]].map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(" ")}"/>`;
    }
  }
  $("#bdsides").innerHTML = `<defs>${defs}</defs>
    <polygon class="bdside" data-bdside="1" fill="transparent" points="${homePoly.map(P).join(" ")}"/>
    <polygon class="bdside" data-bdside="1" fill="transparent" points="${outPoly.map(P).join(" ")}"/>${bands}`;
  const line = pts.map(P).join(" ");
  $("#bdlinegrp").innerHTML = `<polyline class="bdshadow" points="${line}"/><g class="bdchevs">${bdMarks(pts, L.out, W, H)}</g>
    <polyline class="bdline" points="${line}"/><polyline class="bdhitline" id="bdhitline" points="${line}"/>`;
  // a dot where each walk crossed (orange out, green in), faint ones for the near misses - none while playing
  const dots = BD.play ? [] : BG.dots(BD.paths, L);
  BD.dots = dots;
  $("#bddots").innerHTML = dots.map((d, i) => {
    const x = (d.x * W).toFixed(1), y = (d.y * H).toFixed(1), hi = BD.hi === i;
    return `<circle class="bddot ${d.near ? "near" : d.dir}${hi ? " hi" : ""}" cx="${x}" cy="${y}" r="${hi ? 6.5 : d.near ? 3 : 4.2}"/>
      <circle class="bddothit" data-bddot="${i}" cx="${x}" cy="${y}" r="13"/>`;
  }).join("");
  // the handles and the side labels: moved in place while one is dragged (rebuilt only when their number changes)
  const ui = $("#bdui");
  const pos = (x, y, m = 4) => `left:${Math.max(m, Math.min(W - m, x)).toFixed(1)}px;top:${Math.max(m, Math.min(H - m, y)).toFixed(1)}px`;
  if (ui.querySelectorAll(".bdh").length !== pts.length || !ui.querySelector(".bdlab")) {
    ui.innerHTML = `<span class="bdlab out" id="bdlabout"></span><span class="bdlab home" id="bdlabhome"></span>
      ${pts.map((_p, i) => `<div class="bdh" data-bdh="${i}" role="button" aria-label="${i + 1}"><i></i></div>`).join("")}
      <button class="bdx" id="bdx" aria-label="−" hidden>${BDI.close}</button>`;
  }
  $("#bdlabout").textContent = BD.kind === "home" ? b.out : b.outS;
  $("#bdlabhome").textContent = BD.kind === "home" ? b.home : b.inS;
  ui.querySelectorAll(".bdh").forEach((h, i) => {
    h.style.left = `${pts[i][0] * 100}%`;
    h.style.top = `${pts[i][1] * 100}%`;
    h.classList.toggle("sel", i === BD.sel);
    h.classList.toggle("drag", !!BD.drag && BD.drag.i === i);
  });
  // each side's label: in its side near the line's middle - never on the line, never cut off
  const fits = (q) => q[0] >= 30 && q[0] <= W - 30 && q[1] >= 12 && q[1] <= H - 12 && BG.dist(q, px) >= 18;
  for (const [id, poly, sgn] of [["#bdlabout", outPoly, 1], ["#bdlabhome", homePoly, -1]]) {
    const c = BG.centroid(poly), el = $(id);
    const tries = [38, 30, 48].map((o) => [cx + sgn * npx[0] * o, cy + sgn * npx[1] * o]).concat([[c.c[0] * W, c.c[1] * H]]);
    const at = c.area >= 0.006 && tries.find(fits);
    el.hidden = !at || !!BD.play;
    if (at) el.setAttribute("style", pos(at[0], at[1]));
  }
  const x = $("#bdx");
  if (BD.sel >= 0 && pts[BD.sel] && pts.length > 2 && !BD.drag) {
    x.hidden = false;
    x.setAttribute("style", pos(pts[BD.sel][0] * W + 30, pts[BD.sel][1] * H - 30, 18));
  } else x.hidden = true;
  bdLoupe(W, H, line);
  // the count chip: live as the line moves - a little tick on the phone when it catches one more
  const sc = bdScore();
  if (BD.drag && BD.score !== null && sc.n > BD.score) bdVibe(10);
  BD.score = sc.n;
  const sum = $("#bdsum");
  sum.className = `bdg bdcount ${sc.cls}`;
  sum.innerHTML = sc.txt;
  const w = $("#bdwarn"), wt = sc.warn && b.warn[sc.warn];
  w.hidden = !wt;
  w.innerHTML = wt ? `${BDI.warn}${esc(wt)}` : "";
  const hi = BD.hi !== null && dots[BD.hi];
  const pk = $("#bdpick");
  pk.hidden = !hi;
  if (hi) {
    const who = BD.kind === "car" ? b.aCar : hi.name || b.someone;
    pk.innerHTML = `<span class="bdpd ${hi.near ? "near" : hi.dir}"></span>${esc(who)} · ${esc(dayLabel(hi.at).toLowerCase() === t.today.toLowerCase() ? t.today.toLowerCase() : dayLabel(hi.at).toLowerCase())} ${esc(hhmm(hi.at))} · ${hi.near ? b.near : hi.dir === "out" ? b.dirOut : b.dirIn}`;
  }
  $("#bdhint").hidden = !BD.hint || !!hi;
  // the dots' legend: how many crossed out, in, and came close
  const no = dots.filter((x) => x.dir === "out").length, ni = dots.filter((x) => x.dir === "in").length, nn = dots.filter((x) => x.near).length;
  $("#bdlegend").innerHTML = dots.length ? `<span><i class="out"></i>${no} ${b.dirOut}</span><span><i class="in"></i>${ni} ${b.dirIn}</span>${nn ? `<span><i class="near"></i>${nn} ${b.near}</span>` : ""}` : "";
}

/** The loupe: the spot under the finger 2.5 x bigger, just above it (beside it near the top), while a point is dragged. */
function bdLoupe(W, H, line) {
  const lp = $("#bdloupe");
  if (!lp) return;
  const d = BD.drag;
  if (!d || !d.moved || !BD.line.points[d.i]) { lp.hidden = true; return; }
  const box = bdBox(), p = BD.line.points[d.i], px = p[0] * W, py = p[1] * H, R = BD_R, gap = 40;
  let cx = box.left + px, cy = box.top + py - R - gap;
  if (cy - R < 8) { cx = box.left + px + (px < W / 2 ? 1 : -1) * (R + gap); cy = box.top + Math.max(R, Math.min(H - R, py)); }
  lp.hidden = false;
  lp.setAttribute("style", `left:${(cx - R).toFixed(1)}px;top:${(cy - R).toFixed(1)}px;width:${2 * R}px;height:${2 * R}px`);
  const r = R / BD_Z;
  $("#bdloupesvg").setAttribute("viewBox", `${(px - r).toFixed(2)} ${(py - r).toFixed(2)} ${(2 * r).toFixed(2)} ${(2 * r).toFixed(2)}`);
  const im = $("#bdloupeimg"), src = $("#bdimg").getAttribute("src");
  if (im.getAttribute("href") !== src) im.setAttribute("href", src);
  im.setAttribute("width", W.toFixed(1));
  im.setAttribute("height", H.toFixed(1));
  $("#bdloupeline").innerHTML = `<polyline class="bdline" points="${line}"/><circle class="bdldot" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${(6 / BD_Z).toFixed(2)}"/>`;
}

let bdRaf = 0;
function bdSoon() { if (!bdRaf) bdRaf = requestAnimationFrame(() => { bdRaf = 0; bdDraw(); }); }

/** A pointer's spot on the picture, 0..1. */
function bdAt(ev) {
  const r = bdBox();
  return [Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height))];
}

function bdSuggest() {
  const s = BG.suggest(BD.paths);
  if (!s) { toast((BD.paths || []).length < 5 ? bt().sugFew : bt().sugNone); return; }
  BD.line = { points: s.points, out: s.out };
  BD.sel = -1;
  BD.hi = null;
  bdVibe(10);
  bdDraw();
  toast(bt().sugDone);
}

function bdWire() {
  const st = $("#bdstage");
  let tap = null;  // a tap on a side: swaps out and home when the finger doesn't move
  const endDrag = () => { if (BD.drag && BD.drag.timer) clearTimeout(BD.drag.timer); BD.drag = null; st.classList.remove("dragging"); };
  st.addEventListener("pointerdown", (ev) => {
    tap = null;
    const h = ev.target.closest(".bdh");
    if (ev.target.closest("#bdx")) { ev.preventDefault(); bdRemove(BD.sel); return; }
    let i = h ? Number(h.dataset.bdh) : -1;
    if (i < 0 && ev.target.id === "bdhitline") {
      // a tap on the line: a bend point there (and it can be dragged at once)
      const p = bdAt(ev), pts = BD.line.points;
      let k = 0, m = Infinity;
      for (let j = 0; j + 1 < pts.length; j++) { const d = BG.dist(p, [pts[j], pts[j + 1]]); if (d < m) { m = d; k = j; } }
      if (pts.length >= 8) return;
      pts.splice(k + 1, 0, p);
      i = k + 1;
      BD.sel = i;
      bdDraw();
    }
    if (i >= 0) {
      ev.preventDefault();
      st.setPointerCapture(ev.pointerId);
      BD.drag = { i, x: ev.clientX, y: ev.clientY, moved: false, timer: null };
      BD.hint = false;
      st.classList.add("dragging");
      bdVibe(10);
      bdDraw();
      // hold still on a point: it goes (a line keeps at least two)
      BD.drag.timer = setTimeout(() => { if (BD.drag && !BD.drag.moved) { const k = BD.drag.i; endDrag(); bdRemove(k); } }, 600);
      return;
    }
    const dot = ev.target.closest("[data-bddot]");
    if (dot) { const k = Number(dot.dataset.bddot); BD.hi = BD.hi === k ? null : k; BD.sel = -1; bdVibe(6); bdDraw(); return; }
    if (ev.target.closest("[data-bdside]")) tap = { x: ev.clientX, y: ev.clientY };
  });
  st.addEventListener("pointermove", (ev) => {
    const d = BD.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(ev.clientX - d.x, ev.clientY - d.y) < 6) return;
    if (!d.moved) { d.moved = true; clearTimeout(d.timer); BD.sel = d.i; }
    BD.line.points[d.i] = bdAt(ev);
    bdSoon();
  });
  st.addEventListener("pointerup", (ev) => {
    if (BD.drag) { if (!BD.drag.moved) BD.sel = BD.drag.i; endDrag(); bdDraw(); return; }
    if (tap && Math.hypot(ev.clientX - tap.x, ev.clientY - tap.y) < 10) {
      // a side tapped: with a point or a dot picked that only lets go of it; else out and home swap
      if (BD.sel >= 0 || BD.hi !== null) { BD.sel = -1; BD.hi = null; } else { BD.line.out = -BD.line.out; BD.hint = false; bdVibe(10); }
      bdDraw();
    }
    tap = null;
  });
  st.addEventListener("pointercancel", () => { tap = null; endDrag(); bdDraw(); });
  st.addEventListener("contextmenu", (ev) => ev.preventDefault());  // (a long press is ours, not the phone's menu)
  $("#bdclose").addEventListener("click", () => { bdStopPlay(); closeSheet(); });
  $("#bdsuggest").addEventListener("click", bdSuggest);
  $("#bdplaybtn").addEventListener("click", () => (BD.play ? bdStopPlay() : bdPlay()));
  $("#bdmore").addEventListener("click", bdMore);
  $("#bdsave").addEventListener("click", bdSave);
  $("#bdhelpbtn").addEventListener("click", () => { $("#bdhelp").hidden = false; });
  $("#bdhelpok").addEventListener("click", () => { $("#bdhelp").hidden = true; });
  $("#bdhelp").addEventListener("click", (ev) => { if (ev.target.id === "bdhelp") $("#bdhelp").hidden = true; });
  if (!bdWire.resize) { bdWire.resize = true; window.addEventListener("resize", () => { if (BD && $("#bdstage")) { bdFit(); bdSoon(); } }); }
}

function bdRemove(i) {
  const pts = BD.line.points;
  if (i < 0 || pts.length <= 2 || !pts[i]) return;
  pts.splice(i, 1);
  BD.sel = -1;
  bdVibe(15);
  toast(bt().removed);
  bdDraw();
}

/* ---------- ▶ Afspil ugen ---------- */

/**
 * The week's walks as small dots moving over the picture in about 10 s: each starts at its place in the week (oldest
 * first) and keeps its own shape and pace (time-compressed). A dot going over the line flashes in its colour and says
 * who ("Bo · ud") - against the line as it is now: moving it while playing changes what flashes. With reduced motion:
 * the crossings one by one instead.
 */
function bdPlay() {
  const P = (BD.paths || []).filter((p) => (p.feet || []).filter(Boolean).length >= 2).slice().sort((a, b) => a.at - b.at);
  if (!P.length) { toast(BD.kind === "car" ? bt().noCars : bt().noPaths); return; }
  const t0 = P[0].at, span = Math.max(1, P[P.length - 1].at - t0), reduced = bdReduced();
  const walks = P.map((p) => {
    const f = (p.feet || []).filter(Boolean), ts = Array.isArray(p.t) ? p.t.filter((x) => Number.isFinite(x)) : [];
    const real = ts.length >= 2 ? Math.max(0.5, ts[ts.length - 1] - ts[0]) : f.length;
    return { p, start: ((p.at - t0) / span) * (BD_PLAY_S - 2.2), dur: Math.max(0.9, Math.min(2.2, real * 0.3)), prev: null, trail: [] };
  });
  BD.play = { walks, flashes: [], t: 0, at0: performance.now(), t0, span, reduced, step: -1, last: 0 };
  BD.hi = null;
  BD.sel = -1;
  $("#bdplaybtn").innerHTML = `${BDI.stop}<span>${bt().stop}</span>`;
  $("#bdplaybtn").classList.add("on");
  $("#bdprog").hidden = false;
  bdDraw();
  const tick = (now) => {
    if (!BD || !BD.play) return;
    const pl = BD.play;
    pl.t = (now - pl.at0) / 1000;
    bdPlayFrame(pl);
    if (pl.t >= BD_PLAY_S + 1.2) { bdStopPlay(); return; }
    pl.raf = requestAnimationFrame(tick);
  };
  BD.play.raf = requestAnimationFrame(tick);
}

function bdPlayFrame(pl) {
  const cv = $("#bdcv");
  if (!cv) return;
  const ctx = cv.getContext("2d"), dpr = window.devicePixelRatio || 1, W = cv.width / dpr, H = cv.height / dpr, b = bt();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const L = BD.line, col = (dir) => (dir === "out" ? "255,149,0" : "48,209,88");
  if (pl.reduced) {
    // (reduced motion: the week's crossings one by one, each held ~1 s - nothing moves)
    const dots = BG.dots(BD.paths, L).filter((d) => !d.near).sort((a, c) => a.at - c.at);
    const k = Math.min(dots.length - 1, Math.floor((pl.t / BD_PLAY_S) * dots.length));
    for (let j = 0; j <= k; j++) {
      const d = dots[j];
      ctx.beginPath(); ctx.arc(d.x * W, d.y * H, j === k ? 7 : 4, 0, 7); ctx.fillStyle = `rgba(${col(d.dir)},${j === k ? 1 : 0.55})`; ctx.fill();
    }
    if (dots[k]) bdTag(ctx, dots[k].x * W, dots[k].y * H, `${BD.kind === "car" ? b.aCar : dots[k].name || b.someone} · ${dots[k].dir === "out" ? b.dirOut : b.dirIn}`, col(dots[k].dir), 1);
    bdPlayClock(pl, dots[k] ? dots[k].at : pl.t0);
    return;
  }
  for (const w of pl.walks) {
    const s = (pl.t - w.start) / w.dur;
    if (s < 0) continue;
    if (s > 1) { if (w.trail.length) w.trail.shift(); else continue; }
    const pos = s <= 1 ? BG.along(w.p, s) : null;
    if (pos) {
      if (w.prev) {
        const sg = BG.stepCross(w.prev, pos, L.points);
        if (sg) {
          const dir = sg === L.out ? "out" : "in", at = BG.crossPoint(w.prev, pos, L.points) || pos;
          pl.flashes.push({ x: at[0], y: at[1], dir, t: pl.t, who: BD.kind === "car" ? b.aCar : w.p.name || b.someone });
        }
      }
      w.prev = pos;
      w.trail.push(pos);
      if (w.trail.length > 9) w.trail.shift();
    }
    // the trail fading behind it, then the dot
    for (let j = 1; j < w.trail.length; j++) {
      ctx.beginPath();
      ctx.moveTo(w.trail[j - 1][0] * W, w.trail[j - 1][1] * H);
      ctx.lineTo(w.trail[j][0] * W, w.trail[j][1] * H);
      ctx.strokeStyle = `rgba(255,255,255,${(0.35 * j) / w.trail.length})`;
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.stroke();
    }
    if (pos) {
      ctx.beginPath(); ctx.arc(pos[0] * W, pos[1] * H, 4.5, 0, 7);
      ctx.fillStyle = "#fff"; ctx.shadowColor = "rgba(0,0,0,.6)"; ctx.shadowBlur = 4; ctx.fill(); ctx.shadowBlur = 0;
    }
  }
  pl.flashes = pl.flashes.filter((f) => pl.t - f.t < 1.4);
  const taken = [];
  for (const f of pl.flashes.slice().reverse()) {  // (the newest tag gets its place first)
    const a = (pl.t - f.t) / 1.4, x = f.x * W, y = f.y * H;
    ctx.beginPath(); ctx.arc(x, y, 5 + a * 18, 0, 7); ctx.strokeStyle = `rgba(${col(f.dir)},${1 - a})`; ctx.lineWidth = 2.5; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 5, 0, 7); ctx.fillStyle = `rgba(${col(f.dir)},${Math.max(0.5, 1 - a)})`; ctx.fill();
    if (a < 0.85) bdTag(ctx, x, y, `${f.who} · ${f.dir === "out" ? b.dirOut : b.dirIn}`, col(f.dir), Math.min(1, (0.85 - a) * 4), taken);
  }
  bdPlayClock(pl, pl.t0 + (Math.min(1, pl.t / (BD_PLAY_S - 1)) * pl.span));
}

/**
 * A small name tag over a flash ("Bo · ud"), kept inside the picture and off the tags already drawn this frame
 * (`taken`: their boxes) - above the flash, else below, else further up; no room: none.
 */
function bdTag(ctx, x, y, text, rgb, alpha, taken = []) {
  ctx.font = "600 12px system-ui,-apple-system,Segoe UI,Roboto,sans-serif";
  const w = ctx.measureText(text).width + 18, h = 22, dpr = window.devicePixelRatio || 1, W = ctx.canvas.width / dpr, H = ctx.canvas.height / dpr;
  let bx = Math.max(4, Math.min(W - w - 4, x - w / 2)), by = null;
  const free = (yy) => yy >= 2 && yy + h <= H - 2 && !taken.some((r) => bx < r[0] + r[2] + 4 && bx + w + 4 > r[0] && yy < r[1] + r[3] + 3 && yy + h + 3 > r[1]);
  for (const yy of [y - h - 12, y + 12, y - 2 * h - 16, y + h + 16, y - 3 * h - 20]) if (free(yy)) { by = yy; break; }
  if (by === null) return;
  taken.push([bx, by, w, h]);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = "rgba(20,20,24,.78)";
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(bx, by, w, h, 11); else ctx.rect(bx, by, w, h);
  ctx.fill();
  ctx.fillStyle = `rgb(${rgb})`;
  ctx.beginPath(); ctx.arc(bx + 10, by + h / 2, 3.5, 0, 7); ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.fillText(text, bx + 17, by + 15.5);
  ctx.globalAlpha = 1;
  bx = by = 0;
}

/** The playback's clock (the day and time in the week where it is) and its progress line. */
function bdPlayClock(pl, at) {
  const share = Math.min(1, pl.t / BD_PLAY_S);
  const pr = $("#bdprog");
  if (pr) pr.firstElementChild.style.width = `${(share * 100).toFixed(1)}%`;
  const sum = $("#bdsum");
  if (sum && (!pl.lastClock || Math.abs(pl.lastClock - at) > 60e3)) {
    pl.lastClock = at;
    const d = new Date(at), wd = d.toLocaleDateString(lang === "da" ? "da-DK" : "en-GB", { weekday: "short" });
    sum.className = "bdg bdcount play";
    sum.innerHTML = `<span class="bdrec"></span>${esc(wd.charAt(0).toUpperCase() + wd.slice(1))} ${esc(hhmm(at))}`;
  }
}

function bdStopPlay() {
  if (!BD || !BD.play) return;
  cancelAnimationFrame(BD.play.raf);
  BD.play = null;
  const cv = $("#bdcv");
  if (cv) cv.getContext("2d").clearRect(0, 0, cv.width, cv.height);
  const pb = $("#bdplaybtn");
  if (pb) { pb.innerHTML = `${BDI.play}<span>${bt().play}</span>`; pb.classList.remove("on"); }
  const pr = $("#bdprog");
  if (pr) pr.hidden = true;
  bdDraw();
}

/** (app.js closeSheet) the editor closed: playback stopped, the sheet back to normal. */
function bdClosed() {
  if (BD && BD.play) { cancelAnimationFrame(BD.play.raf); BD.play = null; }
  BD = null;
  $("#sheet").classList.remove("bdfs");
}

/* ---------- Mere ---------- */

/** "Mere": the line's own settings, only those its kind has - and the camera's pan-tilt, a new picture, delete. */
function bdMore() {
  const b = bt(), d = BD.d, k = BD.kind, sh = $("#bdmoresheet");
  const sw = (id, [h, txt], on, extra = "") => `<label class="bdsw"><span class="grow"><b>${h}</b>${txt ? `<small>${txt}</small>` : ""}${extra}</span>
    <span class="tg"><input type="checkbox" id="${id}" ${on ? "checked" : ""}><span></span></span></label>`;
  const phones = (S.phones || []);
  const targets = () => `<div class="bdsub">${b.to}</div><div class="bdchipset">${phones.map((p) => `<button class="${d.notify.targets.includes(p.service) ? "on" : ""}" data-bdphone="${esc(p.service)}">${esc(p.name)}</button>`).join("")}</div>
    <small class="bdnote">${d.notify.targets.length ? "" : b.toSame}</small>`;
  const dirs = () => `<div class="bdsub">${b.dir}</div><div class="bdseg">${["both", "out", "in"].map((x) => `<button class="${d.dir === x ? "on" : ""}" data-bddir="${x}">${b.dirs[x]}</button>`).join("")}</div>`;
  let own = "";
  if (k === "home") own = `<p class="bdnote">${b.homeTxt}${S.settings.presence ? "" : `<br><b>${b.presenceOff}</b>`}</p>`;
  if (k === "alert") own = `${dirs()}${sw("bdnight", b.night, d.night_only)}${targets()}`;
  if (k === "kids") {
    const names = S.settings.household || [];
    own = `<div class="bdsub">${b.who}</div>${names.length ? `<div class="bdchipset">${names.map((n) => `<button class="${d.persons.includes(n) ? "on" : ""}" data-bdperson="${esc(n)}">${esc(n)}</button>`).join("")}</div>` : `<p class="bdnote">${b.whoNone}</p>`}
      ${sw("bdnight", b.night, d.night_only)}${targets()}`;
  }
  if (k === "car") own = `${sw("bdnotify", b.carNotify, d.notify.on)}${d.notify.on ? `${dirs()}${targets()}` : ""}`;
  if (k === "count") {
    const c = BD.count || { in: 0, out: 0 };
    own = `<div class="bdtoday"><span><b>${c.in}</b>${b.inS}</span><span><b>${c.out}</b>${b.outS}</span></div>
      <p class="bdnote">${fmt(b.countTxt, { n: `EufyNest ${d.name || `${b.kinds.count} – ${BD.cam}`}` })}</p>`;
  }
  sh.innerHTML = `<div class="bdsheetc bdg"><div class="bdgrab"></div>
    <label class="bdfield"><span>${b.name}</span><input id="bdnamein" maxlength="40" placeholder="${esc(b.namePh)}" value="${esc(d.name)}"></label>
    ${own}
    <div class="bdsep"></div>
    ${BD.id ? sw("bdenabled", [b.enabled, ""], d.enabled) : ""}
    ${sw("bdptz", b.ptz, d.ptz, BD.ptzBy === "auto" ? `<em class="bdauto">${b.ptzAuto}</em>` : "")}
    <div class="bdrowbtns"><button id="bdfresh">${b.fresh}</button>${BD.id ? `<button class="danger" id="bddel">${b.del}</button>` : ""}</div>
    <button class="bdsave bdwide" id="bdmoredone">${b.done}</button></div>`;
  sh.hidden = false;
  const close = () => { sh.hidden = true; bdDraw(); };
  sh.onclick = (ev) => {
    const el = ev.target.closest("button");
    if (ev.target === sh) { close(); return; }
    if (!el) return;
    const ds = el.dataset;
    if (ds.bdphone) { const s = new Set(d.notify.targets); s.has(ds.bdphone) ? s.delete(ds.bdphone) : s.add(ds.bdphone); d.notify.targets = [...s]; bdMore(); return; }
    if (ds.bdperson) { const s = new Set(d.persons); s.has(ds.bdperson) ? s.delete(ds.bdperson) : s.add(ds.bdperson); d.persons = [...s]; bdMore(); return; }
    if (ds.bddir) { d.dir = ds.bddir; bdMore(); return; }
    if (el.id === "bdfresh") { BD.fresh = true; BD.v = Date.now(); $("#bdimg").src = bdPic(); close(); return; }
    if (el.id === "bddel") { bdDelete(); return; }
    if (el.id === "bdmoredone") close();
  };
  sh.onchange = (ev) => {
    const el = ev.target;
    if (el.id === "bdnight") d.night_only = el.checked;
    if (el.id === "bdnotify") { d.notify.on = el.checked; bdMore(); }
    if (el.id === "bdenabled") d.enabled = el.checked;
    if (el.id === "bdptz") d.ptz = el.checked;
  };
  sh.oninput = (ev) => { if (ev.target.id === "bdnamein") { d.name = ev.target.value; $("#bdtname").textContent = d.name || b.kinds[k]; } };
}

async function bdSave() {
  const d = BD.d;
  const body = { points: BD.line.points, out: BD.line.out, name: d.name.trim(), enabled: d.enabled, dir: d.dir, night_only: d.night_only,
                 notify: d.notify, persons: d.persons, ptz: d.ptz, fresh: BD.fresh };
  try {
    if (BD.id) await api(`api/lines/${encodeURIComponent(BD.id)}`, { method: "PUT", body: JSON.stringify(body) });
    else await api("api/lines", { method: "POST", body: JSON.stringify({ ...body, sn: BD.sn, kind: BD.kind }) });
  } catch (e) { toast(errText(e)); return; }
  bdVibe(12);
  toast(bt().saved);
  closeSheet();
  load();
}

async function bdDelete() {
  if (!confirm(bt().delAsk)) return;
  try { await api(`api/lines/${encodeURIComponent(BD.id)}`, { method: "DELETE" }); } catch (e) { toast(errText(e)); return; }
  toast(bt().deleted);
  closeSheet();
  load();
}

/* ---------- the list's taps, switches and the notification's link ---------- */

document.addEventListener("click", async (ev) => {
  const el = ev.target.closest("[data-bdedit],[data-bdnew],[data-bdkind],[data-bdsug]");
  if (!el || ev.target.closest("[data-bdstop]")) return;
  const d = el.dataset;
  if (d.bdkind) { bdNew(d.bdsn || "", d.bdkind); return; }
  if (d.bdnew !== undefined) { bdNew(d.bdnew); return; }
  if (d.bdedit) { const l = bdLines().find((x) => x.id === d.bdedit); bdOpen({ id: d.bdedit, better: !!(l && l.better) }); return; }
  if (d.bdsug === "see" && S.lines_suggest) { const s = S.lines_suggest; bdOpen({ sn: s.sn, kind: "home", points: s.points, out: s.out }); return; }
  if (d.bdsug === "no") { try { await api("api/lines/suggestion", { method: "POST", body: JSON.stringify({ answer: "refuse" }) }); } catch (e) { toast(errText(e)); } load(); }
});

document.addEventListener("change", async (ev) => {
  const el = ev.target, d = el.dataset || {};
  if (d.bdon) {
    try { await api(`api/lines/${encodeURIComponent(d.bdon)}`, { method: "PUT", body: JSON.stringify({ enabled: el.checked }) }); } catch (e) { toast(errText(e)); }
    load();
    return;
  }
  if (d.bdauto) {
    try { await api("api/lines/auto", { method: "PUT", body: JSON.stringify({ [d.bdauto]: el.checked }) }); } catch (e) { toast(errText(e)); }
    load();
  }
});

/** ?eufynest_line=<camera> in Home Assistant's address (the suggestion's notification): its editor, with the suggestion. */
function bdRoute() {
  const read = (loc) => { try { return new URLSearchParams(loc.search).get("eufynest_line"); } catch (_e) { return null; } };
  let sn = null;
  try { sn = window.parent && window.parent !== window ? read(window.parent.location) : null; } catch (_e) { sn = null; }
  sn = sn || read(window.location);
  if (!sn || bdRoute.done || !S) return;
  bdRoute.done = true;
  const s = S.lines_suggest;
  if (s) { bdOpen({ sn: s.sn, kind: "home", points: s.points, out: s.out }); return; }
  const own = bdLines().find((l) => l.sn === sn && l.kind === "home");
  if (own) bdOpen({ id: own.id });
}

/**
 * The visit sheet: "Anna krydsede grænsen – ude kl. 14.03" for each person whose feet crossed a home line on it (their
 * last crossing), with a small drawing of their walk - and "Familiebilen kørte ud kl. 08.12" for a car over a car line.
 */
function bdVisitLines(v) {
  const b = bt();
  const sure = [...new Set((v.people || []).filter((p) => p && p.name && !p.maybe).map((p) => p.name))];
  const byWho = new Map();
  for (const tr of v.person_tracks || []) {
    if (!tr.crossed) continue;
    const who = tr.name || tr.like || (sure.length === 1 ? sure[0] : b.someone);
    const was = byWho.get(who);
    if (!was || tr.crossed.at > was.crossed.at) byWho.set(who, tr);
  }
  const rows = [...byWho].map(([who, tr]) => {
    const L = (bdLines().find((l) => l.sn === tr.sn && l.kind === "home") || null);
    const line = L ? L.points.map((p) => `${p[0] * 1000},${p[1] * 1000}`).join(" ") : "";
    const runs = [];
    let cur = [];
    for (const f of tr.feet || []) { if (f) cur.push(`${f[0] * 1000},${f[1] * 1000}`); else if (cur.length) { runs.push(cur.join(" ")); cur = []; } }
    if (cur.length) runs.push(cur.join(" "));
    const thumb = L ? `<span class="bdthumb"><img alt="" src="api/boundary/${esc(tr.sn)}.jpg"><svg viewBox="0 0 1000 1000" preserveAspectRatio="none">
        ${runs.map((r) => `<polyline class="bdvp ${tr.crossed.dir}" points="${r}"/>`).join("")}<polyline class="bdtl" points="${line}"/></svg></span>` : "";
    const txt = fmt(tr.crossed.dir === "out" ? b.crossedOut : b.crossedIn, { n: who, t: hhmm(tr.crossed.at) });
    return `<div class="bdrow ${tr.crossed.dir}">${thumb}<span>${txt}</span></div>`;
  });
  for (const m of v.car_moves || []) {
    const car = (m.plate && (S.cars || []).find((c) => c.plate === m.plate) || {}).name || b.theCar;
    rows.push(`<div class="bdrow ${m.dir}"><span class="bdcarem k-car"><span class="bdke sm">${bdIco("car")}</span></span><span>${fmt(m.dir === "out" ? b.carOut : b.carIn, { c: car, t: hhmm(m.at) })}</span></div>`);
  }
  return rows.length ? `<div class="bdvisit">${rows.join("")}</div>` : "";
}
