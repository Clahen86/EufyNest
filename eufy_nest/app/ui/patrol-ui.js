/* EufyNest - "Natpatrulje" on the page (Indstillinger → Natpatrulje): the switch (off by default), the battery note, the
 * night window, the interval, "kun når alle er hjemme", each turning camera's positions and the last round. Uses app.js's
 * globals (S, lang, esc, fmt, act, toast). */
"use strict";

const PTT = {
  da: {
    sec: "Natpatrulje", on: "Natpatrulje", onTxt: "Om natten drejer kameraet rundt og kigger efter noget usædvanligt.",
    battery: "Bruger kameraets batteri: hver runde vækker kameraet og drejer det. Under 30 % springes runden over.",
    tells: "Giver kun besked ved en ukendt person eller en bil, der mangler på sin faste plads. Kameraet drejer altid hjem igen bagefter.",
    from: "Fra", to: "Til", every: "Hvor tit", min: "hvert {n}. min", allHome: "Kun når alle er hjemme", allHomeTxt: "Efter EufyNests hjemme/ude.",
    positions: "Positioner", presets: "Gemte", steps: "Trin", preset: "Position {n}",
    presetTxt: "Gem positionerne i Eufy-appen. Position 1 er hjem – dertil drejer kameraet tilbage.",
    stepsTxt: "Kameraet drejer i trin fra sin hjemposition – og samme vej tilbage.", left: "◀ {n}", right: "{n} ▶",
    pick: "Vælg mindst én position", now: "Prøv nu", started: "Runden er startet – det tager et minuts tid", running: "Runde i gang …",
    last: "Sidste runde", never: "Ingen runde endnu",
    res: { ok: "Alt som det plejer", alert: "Noget usædvanligt", skipped: "Sprunget over", error: "Fejlede" },
    why: { battery: "batteri {b} %", live: "kameraet streamer", recording: "kameraet optager", visit: "et besøg var i gang",
           not_home: "ikke alle var hjemme", home_unknown: "vidste ikke, om alle var hjemme", detect_off: "genkendelse er slået fra", error: "fejl" },
    kind: { person: "ukendt person", car: "bil mangler" }, looks: "{n} kig", homeFailed: "Kameraet kunne ikke drejes hjem – tjek Eufy-appen",
  },
  en: {
    sec: "Night patrol", on: "Night patrol", onTxt: "At night the camera turns around and looks for anything unusual.",
    battery: "Uses the camera's battery: each round wakes the camera and turns it. Below 30 % the round is skipped.",
    tells: "Only tells you about an unknown person or a car missing from its usual spot. The camera always turns home again afterwards.",
    from: "From", to: "To", every: "How often", min: "every {n} min", allHome: "Only when everyone is home", allHomeTxt: "By EufyNest's home/away.",
    positions: "Positions", presets: "Saved", steps: "Steps", preset: "Position {n}",
    presetTxt: "Save the positions in the Eufy app. Position 1 is home – the camera turns back there.",
    stepsTxt: "The camera turns in steps from its home position – and the same way back.", left: "◀ {n}", right: "{n} ▶",
    pick: "Pick at least one position", now: "Try now", started: "The round has started – it takes about a minute", running: "Round running …",
    last: "Last round", never: "No round yet",
    res: { ok: "All as usual", alert: "Something unusual", skipped: "Skipped", error: "Failed" },
    why: { battery: "battery {b} %", live: "the camera was streaming", recording: "the camera was recording", visit: "a visit was going on",
           not_home: "not everyone was home", home_unknown: "didn't know whether everyone was home", detect_off: "detection is off", error: "error" },
    kind: { person: "unknown person", car: "car missing" }, looks: "{n} looks", homeFailed: "The camera couldn't be turned home – check the Eufy app",
  },
};
const ptt = () => PTT[lang] || PTT.en;
const PT_EVERY = [15, 20, 30, 45, 60, 90, 120];

function ptWhen(ms) {
  try { return new Date(ms).toLocaleString(lang === "da" ? "da-DK" : "en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" }); } catch (_e) { return ""; }
}

/** The last round in one line: when, what came of it, and why when it was skipped. */
function ptLast(r) {
  const x = ptt();
  if (!r) return `<span class="muted">${x.never}</span>`;
  let what = x.res[r.result] || r.result;
  if (r.result === "skipped" && r.why) what += ` – ${fmt(x.why[r.why] || r.why, { b: r.battery ?? "?" })}`;
  if (r.result === "alert") what += ` – ${(r.findings || []).map((f) => x.kind[f.kind] || f.kind).join(", ")}`;
  const warn = r.result === "alert" || r.result === "error" ? ' style="color:var(--warn)"' : "";
  return `<b${warn}>${esc(what)}</b><span class="muted small">${esc(ptWhen(r.at))}${r.name ? ` · ${esc(r.name)}` : ""}${r.looks ? ` · ${fmt(x.looks, { n: r.looks })}` : ""}</span>
    ${r.home_failed ? `<div class="small" style="color:var(--warn);margin-top:4px">${x.homeFailed}</div>` : ""}`;
}

/** One turning camera: saved positions or steps (when it has both), the positions as chips, "Prøv nu". */
function ptCam(P, c) {
  const x = ptt(), cc = (P.cams || {})[c.sn] || {};
  const mode = cc.mode || (c.presets ? "presets" : "steps"), on = cc.positions || [];
  const chips = mode === "presets"
    ? ["p1", "p2", "p3"].map((p) => [p, fmt(x.preset, { n: Number(p.slice(1)) + 1 })])
    : ["l3", "l2", "l1", "r1", "r2", "r3"].map((p) => [p, fmt(p[0] === "l" ? x.left : x.right, { n: p.slice(1) })]);
  return `<div class="switch" style="display:block"><div class="txt"><b>${esc(c.name)}</b>
      ${c.battery != null && c.power !== "mains" ? `<span class="muted small">🔋 ${c.battery} %</span>` : ""}</div>
    ${c.presets && c.pan ? `<div class="filters" style="margin-top:8px">${["presets", "steps"].map((m) => `<button class="${mode === m ? "on" : ""}" data-ptmode="${m}" data-ptsn="${esc(c.sn)}">${x[m]}</button>`).join("")}</div>` : ""}
    <div class="muted small" style="margin:6px 0">${x.positions} · ${mode === "presets" ? x.presetTxt : x.stepsTxt}</div>
    <div class="filters" style="flex-wrap:wrap">${chips.map(([p, label]) => `<button class="${on.includes(p) ? "on" : ""}" data-ptpos="${p}" data-ptsn="${esc(c.sn)}" data-ptm="${mode}">${esc(label)}</button>`).join("")}</div>
    ${on.length ? `<div class="actions"><button data-ptnow="${esc(c.sn)}" ${P.running ? "disabled" : ""}>${P.running === c.sn ? x.running : x.now}</button></div>`
      : `<div class="muted small">${x.pick}</div>`}</div>`;
}

function ptSection() {
  const P = S.patrol;
  if (!P || !(P.cameras || []).length) return "";
  const x = ptt();
  const time = (k) => `<input type="time" data-ptt="${k}" value="${esc(P[k])}" style="width:auto">`;
  return `<h2 id="patrol">${x.sec}</h2><div class="card">
    <label class="switch"><div class="txt"><b>${x.on}</b><span class="muted small">${x.onTxt}</span></div>
      <span class="tg"><input type="checkbox" data-pton="on" ${P.on ? "checked" : ""}><span></span></span></label>
    <div class="small" style="color:var(--warn);margin:0 0 8px">🔋 ${x.battery}</div>
    ${P.on ? `<p class="muted small" style="margin:0 0 6px">${x.tells}</p>
      <div class="switch mid"><div class="txt"><b>${x.from}</b></div>${time("start")}</div>
      <div class="switch mid"><div class="txt"><b>${x.to}</b></div>${time("end")}</div>
      <div class="switch mid"><div class="txt"><b>${x.every}</b></div><select data-ptevery style="width:auto">${[...new Set([...PT_EVERY, P.every])].sort((a, b) => a - b)
        .map((n) => `<option value="${n}" ${P.every === n ? "selected" : ""}>${fmt(x.min, { n })}</option>`).join("")}</select></div>
      <label class="switch"><div class="txt"><b>${x.allHome}</b><span class="muted small">${x.allHomeTxt}</span></div>
        <span class="tg"><input type="checkbox" data-pton="all_home" ${P.all_home ? "checked" : ""}><span></span></span></label>
      ${P.cameras.map((c) => ptCam(P, c)).join("")}` : ""}
    <div class="switch" style="display:block"><div class="txt"><span class="muted small">${x.last}</span> ${ptLast(P.last)}</div></div>
  </div>`;
}

async function ptSet(changes) { return act("patrol", changes); }

document.addEventListener("change", async (ev) => {
  const d = ev.target.dataset || {};
  if (d.pton !== undefined) await ptSet({ [d.pton]: ev.target.checked });
  else if (d.ptt !== undefined && ev.target.value) await ptSet({ [d.ptt]: ev.target.value });
  else if (d.ptevery !== undefined) await ptSet({ every: Number(ev.target.value) });
});

document.addEventListener("click", async (ev) => {
  const el = ev.target.closest("[data-ptpos],[data-ptmode],[data-ptnow]");
  if (!el || !S.patrol) return;
  const d = el.dataset, cc = (S.patrol.cams || {})[d.ptsn || d.ptnow] || {};
  if (d.ptmode !== undefined) { await ptSet({ cams: { [d.ptsn]: { mode: d.ptmode, positions: [] } } }); return; }
  if (d.ptpos !== undefined) {
    const had = cc.mode === d.ptm ? cc.positions || [] : [];
    let next = had.includes(d.ptpos) ? had.filter((p) => p !== d.ptpos) : [...had, d.ptpos];
    if (next.length > 3) next = next.slice(-3);  // (three at the most: a round stays short)
    await ptSet({ cams: { [d.ptsn]: { mode: d.ptm, positions: next } } });
    return;
  }
  if (d.ptnow !== undefined && await act("patrol_now", { sn: d.ptnow })) {
    toast(ptt().started);
    setTimeout(() => { if (typeof load === "function") load(); }, 60e3);
  }
});
