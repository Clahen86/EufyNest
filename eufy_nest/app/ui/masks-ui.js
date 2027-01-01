/* EufyNest - "Ignorer områder" on the page: areas painted on a camera's picture where nothing counts (the road far off,
 * the neighbour's drive, a tree in the wind). Indstillinger → Ignorer områder lists them (a small picture of each, a
 * switch), "Nyt område" asks which camera and opens the editor - the boundary editor's full-screen picture: draw round the
 * area with a finger (or tap its corners), drag a corner to move it, tap the edge for one more, tap a corner and × to
 * take it away. An area EufyNest found by itself waits at the top: "Brug det" / "Nej tak" - nothing is ignored until then.
 * Uses app.js's globals (S, t, lang, $, esc, fmt, api, toast, errText, load, closeSheet) and boundary-ui.js's (bdFit,
 * bdBox, bdAt, bdVibe, bdCam, BDI). */
"use strict";

let MK = null;  // the area being edited (see mkOpen)
const MK_MAX = 16;

const MKT = {
  da: {
    sec: "Ignorer områder", secTxt: "Mal et område på kameraets billede – alt der sker dér tæller ikke: ingen besøg, ingen beskeder, ingen streger.",
    none: "Ingen områder endnu", noneTxt: "Fx vejen langt væk, hvor biler kører forbi hele dagen.", add: "Nyt område", which: "Hvilket kamera?",
    unnamed: "Område", off: "Slået fra", on: "Området er slået til", sugBanner: "Jeg har fundet et område, ingen bruger",
    sugBannerTxt: "{n} ting set her på {d} dage – uden at nogen var interesseret", sugSee: "Se det", sugUse: "Brug det", sugNo: "Nej tak",
    auto: ["Foreslå områder selv", "Kun et forslag – intet ignoreres, før du siger ja"],
    draw: "Tegn rundt om området med fingeren", drawTap: "… eller tryk på hjørnerne", redraw: "Tegn igen", more: "Mere", save: "Gem", close: "Luk",
    help: "Hjælp", hints: [["✍", "Tegn rundt om området med fingeren"], ["•", "Eller tryk på hjørnerne ét ad gangen"], ["↔", "Træk i et hjørne for at flytte det"],
      ["+", "Tryk på kanten for et hjørne mere"], ["×", "Tryk på et hjørne og så på × for at fjerne det"]],
    ptz: "Kameraet drejer: tegn i hjemmepositionen – området flytter med. Kan det ikke placeres, bruges det ikke på det billede.",
    name: "Navn", namePh: "fx Vejen", enabled: "Slået til", fresh: "Nyt billede", del: "Slet område", delAsk: "Slette området?", done: "Færdig",
    saved: "Området er gemt", deleted: "Området er slettet", few: "Mindst 3 hjørner", used: "Området bruges nu", refused: "Fint – jeg foreslår det ikke igen",
  },
  en: {
    sec: "Ignore areas", secTxt: "Paint an area on the camera's picture – nothing that happens there counts: no visits, no notifications, no lines.",
    none: "No areas yet", noneTxt: "E.g. the road far away, where cars pass all day.", add: "New area", which: "Which camera?",
    unnamed: "Area", off: "Off", on: "The area is on", sugBanner: "I found an area nobody uses",
    sugBannerTxt: "{n} things seen here on {d} days – nobody was interested", sugSee: "See it", sugUse: "Use it", sugNo: "No thanks",
    auto: ["Suggest areas by itself", "Only a suggestion – nothing is ignored until you say yes"],
    draw: "Draw round the area with your finger", drawTap: "… or tap its corners", redraw: "Draw again", more: "More", save: "Save", close: "Close",
    help: "Help", hints: [["✍", "Draw round the area with your finger"], ["•", "Or tap its corners one by one"], ["↔", "Drag a corner to move it"],
      ["+", "Tap the edge for one more corner"], ["×", "Tap a corner and then × to remove it"]],
    ptz: "The camera turns: draw at its home position – the area moves along. Where it can't be placed, it isn't used on that picture.",
    name: "Name", namePh: "e.g. The road", enabled: "On", fresh: "New picture", del: "Delete area", delAsk: "Delete the area?", done: "Done",
    saved: "The area is saved", deleted: "The area is deleted", few: "At least 3 corners", used: "The area is in use now", refused: "Fine – I won't suggest it again",
  },
};
const mt = () => MKT[lang] || MKT.en;
const mkList = () => S.masks || [];
const mkPts = (pts, w, h) => pts.map((p) => `${(p[0] * w).toFixed(1)},${(p[1] * h).toFixed(1)}`).join(" ");

/* ---------- Indstillinger → Ignorer områder ---------- */

function mkThumb(m) {
  return `<span class="bdlthumb"><img alt="" loading="lazy" src="api/boundary/${esc(m.sn)}.jpg"><svg viewBox="0 0 160 90" preserveAspectRatio="none">
    <polygon class="mkpoly" points="${mkPts(m.points, 160, 90)}"/></svg></span>`;
}

function mkCard(m) {
  const cam = bdCam(m.sn), x = mt();
  return `<div class="bdlc ${m.enabled ? "" : "off"}" data-mkedit="${esc(m.id)}" role="button" tabindex="0">${mkThumb(m)}
    <div class="grow"><b>${esc(m.name || x.unnamed)}</b><div class="muted small">${[cam ? esc(cam.name) : "", m.enabled ? "" : x.off].filter(Boolean).join(" · ")}</div></div>
    <label class="tg" data-bdstop><input type="checkbox" data-mkon="${esc(m.id)}" ${m.enabled ? "checked" : ""} aria-label="${esc(x.on)}"><span></span></label></div>`;
}

/** The section (Indstillinger): the suggestion waiting, the areas, the suggestion's switch. */
function mkSection() {
  if (!(S.cameras || []).length) return "";
  const x = mt(), sug = S.masks_suggest, a = S.masks_auto || {};
  const banner = sug ? `<div class="card bdsugb"><span class="bdsugi">${BDI.spark}</span><div class="grow"><b>${x.sugBanner}</b>
      <div class="muted small">${fmt(x.sugBannerTxt, { n: sug.n, d: sug.days })}${bdCam(sug.sn) ? ` · ${esc(bdCam(sug.sn).name)}` : ""}</div>
      <div class="mksugpic">${mkThumb({ sn: sug.sn, points: sug.points })}</div>
      <div class="actions"><button class="primary" data-mksug="use">${x.sugUse}</button><button data-mksug="see">${x.sugSee}</button><button data-mksug="no">${x.sugNo}</button></div></div></div>` : "";
  const list = mkList();
  return `<h2 id="masks">${x.sec}</h2>${banner}<div class="card bdlist"><p class="muted small" style="margin:0 0 8px">${x.secTxt}</p>
      ${list.length ? list.map(mkCard).join("") : `<div class="bdempty"><b>${x.none}</b><p class="muted small">${x.noneTxt}</p></div>`}
      <button class="primary bdnewbtn" data-mknew="">${BDI.plus}${x.add}</button>
      <label class="switch"><div class="txt"><b>${x.auto[0]}</b><span class="muted small">${x.auto[1]}</span></div>
        <span class="tg"><input type="checkbox" data-mkauto="suggest" ${a.suggest !== false ? "checked" : ""}><span></span></span></label></div>`;
}

/** "Nyt område": the camera first (skipped with one). */
function mkNew(sn = "") {
  const cams = S.cameras || [];
  if (sn || cams.length === 1) { mkOpen({ sn: sn || cams[0].sn }); return; }
  $("#sheet").innerHTML = `<div class="panel bdchoose"><h3>${mt().which}</h3><div class="bdcams">
    ${cams.map((c) => `<button class="bdcamc" data-mknew="${esc(c.sn)}"><img alt="" src="api/snapshot/${esc(c.sn)}.jpg?t=${c.snapshot_at || 0}"><span>${esc(c.name)}</span></button>`).join("")}</div>
    <div class="actions"><button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
}

/* ---------- the editor ---------- */

/** {id} an existing area, {sn} a new one, {sn, points, suggest: true} the suggestion (saving it says "Brug det"). */
async function mkOpen(o) {
  const was = o.id ? mkList().find((m) => m.id === o.id) : null;
  const sn = was ? was.sn : o.sn, c = bdCam(sn), x = mt();
  if (!c) return;
  let r = {};
  try { r = await api(`api/boundary/${encodeURIComponent(sn)}`); } catch (_e) { r = {}; }
  MK = { id: was ? was.id : null, sn, suggest: !!o.suggest, fresh: !r.picture, v: Date.now(), sel: -1, drag: null, trace: null,
         pts: (was ? was.points : o.points || []).map((p) => [...p]), name: was ? was.name || "" : "", enabled: was ? was.enabled : true,
         ptz: !!r.ptz, others: mkList().filter((m) => m.sn === sn && (!was || m.id !== was.id)) };
  $("#sheet").classList.add("bdfs");
  $("#sheet").innerHTML = `<div class="bde" id="bde">
    <div class="bdstage" id="bdstage">
      <img id="bdimg" alt="" draggable="false" src="${mkPic()}">
      <svg id="mksvg" aria-hidden="true"><g id="mkothers"></g><g id="mkshape"></g></svg>
      <div id="mkui"></div>
    </div>
    <div class="bdtop">
      <button class="bdg bdround" id="mkclose" aria-label="${x.close}">${BDI.close}</button>
      <div class="bdg bdtitle"><span class="grow"><b id="mktname">${esc(MK.name || x.unnamed)}</b><small>${esc(c.name)}</small></span></div>
      <button class="bdg bdround" id="mkhelpbtn" aria-label="${x.help}">?</button>
    </div>
    <div class="bdunder" id="bdunder"><div class="bdhint" id="mkhint"></div>${MK.ptz ? `<div class="bdhint mkptz">${esc(x.ptz)}</div>` : ""}</div>
    <div class="bdg bdbar">
      <button id="mkredraw">${BDI.spark}<span>${x.redraw}</span></button>
      <button id="mkmore">${BDI.more}<span>${x.more}</span></button>
      <button class="bdsave" id="mksave">${MK.suggest ? x.sugUse : x.save}</button>
    </div>
    <div class="bdsheet" id="mkmoresheet" hidden></div>
    <div class="bdhelp" id="mkhelp" hidden><div class="bdg bdhelpc">${x.hints.map(([i, h]) => `<div class="bdhr"><span>${i}</span>${esc(h)}</div>`).join("")}
      <button class="bdsave" id="mkhelpok">OK</button></div></div>
  </div>`;
  $("#sheet").hidden = false;
  mkWire();
  const img = $("#bdimg");
  const ready = () => { bdFit(); mkDraw(); };
  if (img.complete && img.naturalWidth) ready(); else img.addEventListener("load", ready, { once: true });
  bdFit();
  mkDraw();
}

function mkPic() { return `api/boundary/${encodeURIComponent(MK.sn)}.jpg?v=${MK.v}${MK.fresh ? "&fresh=1" : ""}`; }

function mkDraw() {
  if (!MK || !$("#bdstage")) return;
  const x = mt(), box = bdBox(), W = Math.max(1, box.width), H = Math.max(1, box.height), pts = MK.pts;
  $("#mksvg").setAttribute("viewBox", `0 0 ${W.toFixed(1)} ${H.toFixed(1)}`);
  $("#mkothers").innerHTML = MK.others.map((m) => `<polygon class="mkpoly other" points="${mkPts(m.points, W, H)}"/>`).join("");
  const trace = MK.trace ? `<polyline class="mktrace" points="${mkPts(MK.trace, W, H)}"/>` : "";
  const shape = pts.length >= 3 ? `<polygon class="mkpoly" points="${mkPts(pts, W, H)}"/><polygon class="mkhit" id="mkhit" points="${mkPts(pts, W, H)}"/>`
    : pts.length ? `<polyline class="mktrace" points="${mkPts(pts, W, H)}"/>` : "";
  $("#mkshape").innerHTML = shape + trace;
  const ui = $("#mkui");
  if (ui.querySelectorAll(".bdh").length !== pts.length) {
    ui.innerHTML = `${pts.map((_p, i) => `<div class="bdh" data-mkh="${i}" role="button" aria-label="${i + 1}"><i></i></div>`).join("")}
      <button class="bdx" id="mkx" aria-label="−" hidden>${BDI.close}</button>`;
  }
  ui.querySelectorAll(".bdh").forEach((h, i) => {
    h.style.left = `${pts[i][0] * 100}%`;
    h.style.top = `${pts[i][1] * 100}%`;
    h.classList.toggle("sel", i === MK.sel);
    h.classList.toggle("drag", !!MK.drag && MK.drag.i === i);
  });
  const del = $("#mkx");
  if (del) {
    if (MK.sel >= 0 && pts[MK.sel] && pts.length > 3 && !MK.drag) {
      del.hidden = false;
      del.setAttribute("style", `left:${Math.max(18, Math.min(W - 18, pts[MK.sel][0] * W + 30)).toFixed(1)}px;top:${Math.max(18, Math.min(H - 18, pts[MK.sel][1] * H - 30)).toFixed(1)}px`);
    } else del.hidden = true;
  }
  const hint = $("#mkhint");
  if (hint) hint.textContent = pts.length < 3 ? `${x.draw} ${x.drawTap}` : "";
}

/** The traced finger path made a polygon: every few px kept, then thinned (Douglas-Peucker) to at most MK_MAX corners. */
function mkSimplify(path) {
  const box = bdBox(), W = box.width || 1, H = box.height || 1;
  const px = path.map((p) => [p[0] * W, p[1] * H]);
  const dp = (a, b, eps) => {
    if (b - a < 2) return [a, b];
    const [x0, y0] = px[a], [x1, y1] = px[b], L = Math.hypot(x1 - x0, y1 - y0) || 1;
    let m = -1, k = -1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((x1 - x0) * (y0 - px[i][1]) - (x0 - px[i][0]) * (y1 - y0)) / L; if (d > m) { m = d; k = i; } }
    if (m < eps) return [a, b];
    const l = dp(a, k, eps), r = dp(k, b, eps);
    return [...l.slice(0, -1), ...r];
  };
  let eps = 6, idx = dp(0, px.length - 1, eps);
  while (idx.length > MK_MAX && eps < 200) { eps *= 1.5; idx = dp(0, px.length - 1, eps); }
  const out = idx.map((i) => path[i]);
  // (the end where it began: the polygon closes by itself)
  if (out.length > 3 && Math.hypot((out[0][0] - out[out.length - 1][0]) * W, (out[0][1] - out[out.length - 1][1]) * H) < 24) out.pop();
  return out;
}

function mkWire() {
  const st = $("#bdstage");
  st.addEventListener("pointerdown", (ev) => {
    if (ev.target.closest("#mkx")) { ev.preventDefault(); mkRemove(MK.sel); return; }
    const h = ev.target.closest("[data-mkh]");
    let i = h ? Number(h.dataset.mkh) : -1;
    const p = bdAt(ev);
    if (i < 0 && ev.target.id === "mkhit" && MK.pts.length >= 3 && MK.pts.length < MK_MAX) {
      // a tap near the edge: a corner there (and it can be dragged at once); inside, away from the edge: nothing
      const W = bdBox().width, H = bdBox().height, pts = MK.pts;
      let k = 0, m = Infinity;
      for (let j = 0; j < pts.length; j++) { const d = BoundaryGeo.dist([p[0] * W, p[1] * H], [[pts[j][0] * W, pts[j][1] * H], [pts[(j + 1) % pts.length][0] * W, pts[(j + 1) % pts.length][1] * H]]); if (d < m) { m = d; k = j; } }
      if (m <= 22) { pts.splice(k + 1, 0, p); i = k + 1; }
    }
    if (i >= 0) {
      ev.preventDefault();
      st.setPointerCapture(ev.pointerId);
      MK.drag = { i, x: ev.clientX, y: ev.clientY, moved: false };
      bdVibe(10);
      mkDraw();
      return;
    }
    if (MK.pts.length >= 3) { MK.sel = -1; mkDraw(); return; }
    // drawing: the finger's path (a tap without moving adds one corner)
    ev.preventDefault();
    st.setPointerCapture(ev.pointerId);
    MK.trace = [p];
    MK.traceAt = { x: ev.clientX, y: ev.clientY };
  });
  st.addEventListener("pointermove", (ev) => {
    if (MK.drag) {
      const d = MK.drag;
      if (!d.moved && Math.hypot(ev.clientX - d.x, ev.clientY - d.y) < 6) return;
      d.moved = true; MK.sel = d.i;
      MK.pts[d.i] = bdAt(ev);
      mkDraw();
      return;
    }
    if (MK.trace) {
      const last = MK.trace[MK.trace.length - 1], p = bdAt(ev), b = bdBox();
      if (Math.hypot((p[0] - last[0]) * b.width, (p[1] - last[1]) * b.height) >= 4) { MK.trace.push(p); mkDraw(); }
    }
  });
  const up = (ev) => {
    if (MK.drag) { if (!MK.drag.moved) MK.sel = MK.drag.i; MK.drag = null; mkDraw(); return; }
    if (!MK.trace) return;
    const tr = MK.trace, at = MK.traceAt;
    MK.trace = null;
    const tap = tr.length < 3 && at && Math.hypot(ev.clientX - at.x, ev.clientY - at.y) < 10;
    if (tap) MK.pts.push(tr[0]);
    else if (tr.length >= 6) { const s = mkSimplify(tr); if (s.length >= 3) MK.pts = s; }
    bdVibe(10);
    mkDraw();
  };
  st.addEventListener("pointerup", up);
  st.addEventListener("pointercancel", () => { MK.trace = null; MK.drag = null; mkDraw(); });
  st.addEventListener("contextmenu", (ev) => ev.preventDefault());
  $("#mkclose").addEventListener("click", () => closeSheet());
  $("#mkredraw").addEventListener("click", () => { MK.pts = []; MK.sel = -1; mkDraw(); });
  $("#mkmore").addEventListener("click", mkMore);
  $("#mksave").addEventListener("click", mkSave);
  $("#mkhelpbtn").addEventListener("click", () => { $("#mkhelp").hidden = false; });
  $("#mkhelpok").addEventListener("click", () => { $("#mkhelp").hidden = true; });
  if (!mkWire.resize) { mkWire.resize = true; window.addEventListener("resize", () => { if (MK && $("#bdstage")) { bdFit(); mkDraw(); } }); }
}

function mkRemove(i) {
  if (i < 0 || MK.pts.length <= 3 || !MK.pts[i]) return;
  MK.pts.splice(i, 1);
  MK.sel = -1;
  bdVibe(10);
  mkDraw();
}

/** (app.js closeSheet) the editor closed. */
function mkClosed() {
  if (!MK) return;
  MK = null;
  $("#sheet").classList.remove("bdfs");
}

/** "Mere": the name, on/off, a new picture, delete. */
function mkMore() {
  const x = mt(), sh = $("#mkmoresheet");
  sh.innerHTML = `<div class="bdsheetc bdg"><div class="bdgrab"></div>
    <label class="bdfield"><span>${x.name}</span><input id="mknamein" maxlength="40" placeholder="${esc(x.namePh)}" value="${esc(MK.name)}"></label>
    <label class="bdsw"><span class="grow"><b>${x.enabled}</b></span><span class="tg"><input type="checkbox" id="mkenabled" ${MK.enabled ? "checked" : ""}><span></span></span></label>
    <div class="bdrowbtns"><button id="mkfresh">${x.fresh}</button>${MK.id ? `<button class="danger" id="mkdel">${x.del}</button>` : ""}</div>
    <button class="bdsave bdwide" id="mkmoredone">${x.done}</button></div>`;
  sh.hidden = false;
  sh.onclick = (ev) => {
    if (ev.target === sh) { sh.hidden = true; return; }
    const el = ev.target.closest("button");
    if (!el) return;
    if (el.id === "mkfresh") { MK.fresh = true; MK.v = Date.now(); $("#bdimg").src = mkPic(); sh.hidden = true; return; }
    if (el.id === "mkdel") { mkDelete(); return; }
    if (el.id === "mkmoredone") sh.hidden = true;
  };
  sh.onchange = (ev) => { if (ev.target.id === "mkenabled") MK.enabled = ev.target.checked; };
  sh.oninput = (ev) => { if (ev.target.id === "mknamein") { MK.name = ev.target.value; $("#mktname").textContent = MK.name || x.unnamed; } };
}

async function mkSave() {
  const x = mt();
  if (MK.pts.length < 3) { toast(x.few); return; }
  const body = { points: MK.pts, name: MK.name.trim(), enabled: MK.enabled, fresh: MK.fresh };
  try {
    if (MK.suggest) {
      const r = await api("api/masks/suggestion", { method: "POST", body: JSON.stringify({ answer: "use", points: MK.pts }) });
      if (r && r.mask && (body.name || !body.enabled)) await api(`api/masks/${encodeURIComponent(r.mask.id)}`, { method: "PUT", body: JSON.stringify({ name: body.name, enabled: body.enabled }) });
    } else if (MK.id) await api(`api/masks/${encodeURIComponent(MK.id)}`, { method: "PUT", body: JSON.stringify(body) });
    else await api("api/masks", { method: "POST", body: JSON.stringify({ ...body, sn: MK.sn }) });
  } catch (e) { toast(errText(e)); return; }
  bdVibe(12);
  toast(MK.suggest ? x.used : x.saved);
  closeSheet();
  load();
}

async function mkDelete() {
  if (!confirm(mt().delAsk)) return;
  try { await api(`api/masks/${encodeURIComponent(MK.id)}`, { method: "DELETE" }); } catch (e) { toast(errText(e)); return; }
  toast(mt().deleted);
  closeSheet();
  load();
}

/* ---------- the list's taps and switches ---------- */

document.addEventListener("click", async (ev) => {
  const el = ev.target.closest("[data-mkedit],[data-mknew],[data-mksug]");
  if (!el || ev.target.closest("[data-bdstop]")) return;
  const d = el.dataset;
  if (d.mknew !== undefined) { mkNew(d.mknew); return; }
  if (d.mkedit) { mkOpen({ id: d.mkedit }); return; }
  const s = S.masks_suggest;
  if (!s) return;
  if (d.mksug === "see") { mkOpen({ sn: s.sn, points: s.points, suggest: true }); return; }
  try { await api("api/masks/suggestion", { method: "POST", body: JSON.stringify({ answer: d.mksug === "use" ? "use" : "refuse" }) }); } catch (e) { toast(errText(e)); return; }
  toast(d.mksug === "use" ? mt().used : mt().refused);
  load();
});

document.addEventListener("change", async (ev) => {
  const el = ev.target, d = el.dataset || {};
  if (d.mkon) {
    try { await api(`api/masks/${encodeURIComponent(d.mkon)}`, { method: "PUT", body: JSON.stringify({ enabled: el.checked }) }); } catch (e) { toast(errText(e)); }
    load();
    return;
  }
  if (d.mkauto) {
    try { await api("api/masks/auto", { method: "PUT", body: JSON.stringify({ suggest: el.checked }) }); } catch (e) { toast(errText(e)); }
    load();
  }
});
