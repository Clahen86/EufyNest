/* EufyNest - the boundary line ("Grænse") on the page: drawn on the camera's picture with big handles, the last 7 days'
 * walks drawn faint under it (only those crossing or near it: green in, orange out), and the visit sheet's
 * "Anna krydsede grænsen – ude kl. 14.03". Uses app.js's globals (S, t, lang, $, esc, fmt, api, toast, errText, load). */
"use strict";

const BG = window.BoundaryGeo;
let BD = null;  // the line being drawn: {sn, name, line {points, out}, ptz, paths, show, sel, hi, saved, fresh}

async function openBoundary(sn) {
  const c = (S.cameras || []).find((x) => x.sn === sn);
  if (!c) return;
  let r;
  try { r = await api(`api/boundary/${encodeURIComponent(sn)}`); } catch (e) { toast(errText(e)); return; }
  BD = { sn, name: c.name, saved: !!r.line, ptz: r.line ? !!r.line.ptz : !!r.ptz_guess, paths: r.paths || [], show: true, sel: -1, hi: null,
         fresh: !r.picture, v: Date.now(),
         line: r.line ? { points: r.line.points.map((p) => [...p]), out: r.line.out } : { points: [[0.22, 0.74], [0.78, 0.74]], out: 1 } };
  const b = t.bd;
  $("#sheet").innerHTML = `<div class="panel bdpanel"><h3>${fmt(b.title, { c: c.name })}</h3>
    <p class="muted small bdintro">${b.intro}</p>
    <div class="bdstage" id="bdstage">
      <img id="bdimg" alt="" draggable="false" src="${bdPic()}">
      <svg id="bdsvg" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
        <g id="bdpaths"></g><g id="bdlinegrp"></g></svg>
      <div id="bdui"></div>
    </div>
    <div class="bdsum" id="bdsum" aria-live="polite"></div>
    <div class="bdpick muted small" id="bdpick"></div>
    <p class="muted small bdhint">${b.hint}</p>
    <div class="card">
      <label class="switch"><span class="txt"><b>${b.paths}</b><span class="muted small">${b.pathsTxt}</span></span>
        <span class="tg"><input type="checkbox" id="bdshow" checked><span></span></span></label>
      <label class="switch"><span class="txt"><b>${b.ptz}</b><span class="muted small">${b.ptzTxt}</span></span>
        <span class="tg"><input type="checkbox" id="bdptz" ${BD.ptz ? "checked" : ""}><span></span></span></label>
    </div>
    <div class="actions"><button class="primary" id="bdsave">${b.save}</button><button id="bdfresh">${b.fresh}</button>
      ${BD.saved ? `<button class="danger" id="bddel">${b.del}</button>` : ""}<button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
  bdWire();
  const img = $("#bdimg");
  if (img.complete) bdDraw(); else img.addEventListener("load", () => bdDraw(), { once: true });
  bdDraw();
}

function bdPic() { return `api/boundary/${encodeURIComponent(BD.sn)}.jpg?v=${BD.v}${BD.fresh ? "&fresh=1" : ""}`; }

/** The stage's size in px (the picture as shown). */
function bdBox() { const st = $("#bdstage"); return st ? st.getBoundingClientRect() : { width: 1, height: 1, left: 0, top: 0 }; }

/** The walks worth drawing now: crossing or near the line, each with its last crossing's direction. */
function bdShown() {
  return (BD.paths || []).filter((p) => BG.near(p.feet, BD.line)).map((p) => {
    const cr = BG.crossings(p.feet, BD.line);
    return { ...p, dir: cr.length ? cr[cr.length - 1].dir : null };
  });
}

/** Feet [[x, y] | null] -> SVG points strings, one per unbroken run. */
function bdRuns(feet) {
  const runs = [];
  let cur = [];
  for (const f of feet || []) {
    if (f) cur.push(`${(f[0] * 1000).toFixed(1)},${(f[1] * 1000).toFixed(1)}`);
    else if (cur.length) { runs.push(cur); cur = []; }
  }
  if (cur.length) runs.push(cur);
  return runs.filter((r) => r.length > 1).map((r) => r.join(" "));
}

function bdDraw() {
  if (!BD || !$("#bdstage")) return;
  const b = t.bd, L = BD.line, pts = L.points;
  const shown = BD.show ? bdShown() : [];
  // the walks, faint and thin (the tapped one bright)
  $("#bdpaths").innerHTML = shown.map((p) => bdRuns(p.feet).map((r) => `<polyline class="bdp ${p.dir || "near"}${BD.hi === p.id ? " hi" : ""}" points="${r}"/>
      <polyline class="bdphit" data-bdpath="${esc(p.id)}" points="${r}"/>`).join("")).join("");
  const line = pts.map((p) => `${p[0] * 1000},${p[1] * 1000}`).join(" ");
  $("#bdlinegrp").innerHTML = `<polyline class="bdglow" points="${line}"/><polyline class="bdline" points="${line}"/>
    <polyline class="bdhitline" id="bdhitline" points="${line}"/>`;
  // the handles: moved in place while one is dragged (rebuilt only when their number changes)
  const ui = $("#bdui");
  const box = bdBox();
  // the "Ude" arrow: at the middle of the longest segment, pointing to the out side (square in px, whatever the picture's shape)
  let k = 0, best = -1;
  for (let i = 0; i + 1 < pts.length; i++) {
    const len = Math.hypot((pts[i + 1][0] - pts[i][0]) * box.width, (pts[i + 1][1] - pts[i][1]) * box.height);
    if (len > best) { best = len; k = i; }
  }
  const a = pts[k], c = pts[k + 1], dx = (c[0] - a[0]) * box.width, dy = (c[1] - a[1]) * box.height, n = Math.hypot(dx, dy) || 1;
  const nx = (-dy / n) * L.out, ny = (dx / n) * L.out;  // (the out side's direction in px)
  const mx = ((a[0] + c[0]) / 2) * box.width, my = ((a[1] + c[1]) / 2) * box.height, off = 38;
  const ang = (Math.atan2(ny, nx) * 180) / Math.PI;
  const pos = (x, y) => `left:${Math.max(4, Math.min(box.width - 4, x))}px;top:${Math.max(4, Math.min(box.height - 4, y))}px`;
  const want = pts.length;
  if (ui.querySelectorAll(".bdh").length !== want || !ui.querySelector(".bdarrow")) {
    ui.innerHTML = `${pts.map((_p, i) => `<div class="bdh" data-bdh="${i}" role="button" aria-label="${i + 1}"><i></i></div>`).join("")}
      <button class="bdarrow" id="bdarrow" aria-label="${b.flip}"><svg viewBox="0 0 24 24"><path d="M4 12h14m-5-6 6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg><span>${b.out}</span></button>
      <button class="bdhome" id="bdhome" aria-label="${b.flip}">${b.home}</button>
      <button class="bdx" id="bdx" aria-label="${b.removePt}" hidden>×</button>`;
  }
  ui.querySelectorAll(".bdh").forEach((h, i) => {
    h.style.left = `${pts[i][0] * 100}%`;
    h.style.top = `${pts[i][1] * 100}%`;
    h.classList.toggle("sel", i === BD.sel);
  });
  const ar = $("#bdarrow"), hm = $("#bdhome"), x = $("#bdx");
  ar.setAttribute("style", pos(mx + nx * off, my + ny * off));
  ar.querySelector("svg").style.transform = `rotate(${ang}deg)`;
  hm.setAttribute("style", pos(mx - nx * off, my - ny * off));
  if (BD.sel >= 0 && pts[BD.sel] && pts.length > 2) {
    x.hidden = false;
    x.setAttribute("style", pos(pts[BD.sel][0] * box.width + 30, pts[BD.sel][1] * box.height - 30));
  } else x.hidden = true;
  // the live count, as the line is moved
  const sum = BG.summary(BD.paths, L);
  $("#bdsum").innerHTML = (BD.paths || []).length
    ? `<span class="bdo">${fmt(b.summary, { o: sum.out, i: sum.in }).replace(/(\d+)( gange ud| times out)/, '<b class="o">$1</b>$2').replace(/(\d+)( gange ind| times in)/, '<b class="i">$1</b>$2')}</span>`
    : `<span class="muted small">${b.noPaths}</span>`;
  const hi = BD.hi && shown.find((p) => p.id === BD.hi);
  $("#bdpick").innerHTML = hi ? `<span class="bddot ${hi.dir || "near"}"></span>${esc(hi.name || b.someone)} · ${esc(dayLabel(hi.at))} ${esc(hhmm(hi.at))} · ${hi.dir === "out" ? b.dirOut : hi.dir === "in" ? b.dirIn : b.near}` : "";
}

let bdRaf = 0;
function bdSoon() { if (!bdRaf) bdRaf = requestAnimationFrame(() => { bdRaf = 0; bdDraw(); }); }

/** A pointer's spot on the picture, 0..1. */
function bdAt(ev) {
  const r = bdBox();
  return [Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height))];
}

function bdWire() {
  const st = $("#bdstage");
  let drag = null;
  const endDrag = () => { if (drag && drag.timer) clearTimeout(drag.timer); drag = null; st.classList.remove("dragging"); };
  st.addEventListener("pointerdown", (ev) => {
    const h = ev.target.closest(".bdh");
    if (ev.target.closest("#bdx")) { ev.preventDefault(); bdRemove(BD.sel); return; }
    if (ev.target.closest("#bdarrow, #bdhome")) { ev.preventDefault(); BD.line.out = -BD.line.out; bdDraw(); return; }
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
      drag = { i, x: ev.clientX, y: ev.clientY, moved: false, timer: null };
      st.classList.add("dragging");
      // hold still on a point: it goes (a line keeps at least two)
      drag.timer = setTimeout(() => { if (drag && !drag.moved) { const k = drag.i; endDrag(); bdRemove(k); } }, 600);
      return;
    }
    const pth = ev.target.closest("[data-bdpath]");
    BD.hi = pth ? (BD.hi === pth.dataset.bdpath ? null : pth.dataset.bdpath) : null;
    BD.sel = -1;
    bdDraw();
  });
  st.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 6) return;
    if (!drag.moved) { drag.moved = true; clearTimeout(drag.timer); BD.sel = drag.i; }
    BD.line.points[drag.i] = bdAt(ev);
    bdSoon();
  });
  st.addEventListener("pointerup", () => { if (drag && !drag.moved) BD.sel = drag.i; endDrag(); bdDraw(); });
  st.addEventListener("pointercancel", endDrag);
  st.addEventListener("contextmenu", (ev) => ev.preventDefault());  // (a long press is ours, not the phone's menu)
  $("#bdshow").addEventListener("change", (ev) => { BD.show = ev.target.checked; BD.hi = null; bdDraw(); });
  $("#bdptz").addEventListener("change", (ev) => { BD.ptz = ev.target.checked; });
  $("#bdfresh").addEventListener("click", () => { BD.fresh = true; BD.v = Date.now(); $("#bdimg").src = bdPic(); });
  $("#bdsave").addEventListener("click", bdSave);
  const del = $("#bddel");
  if (del) del.addEventListener("click", bdDelete);
  window.addEventListener("resize", bdSoon);
}

function bdRemove(i) {
  const pts = BD.line.points;
  if (i < 0 || pts.length <= 2 || !pts[i]) return;
  pts.splice(i, 1);
  BD.sel = -1;
  if (navigator.vibrate) navigator.vibrate(15);
  toast(t.bd.removed);
  bdDraw();
}

async function bdSave() {
  try {
    await api(`api/boundary/${encodeURIComponent(BD.sn)}`, { method: "PUT", body: JSON.stringify({ points: BD.line.points, out: BD.line.out, ptz: BD.ptz, fresh: BD.fresh }) });
  } catch (e) { toast(errText(e)); return; }
  toast(t.bd.saved);
  closeSheet();
  load();
}

async function bdDelete() {
  if (!confirm(t.bd.delAsk)) return;
  try { await api(`api/boundary/${encodeURIComponent(BD.sn)}`, { method: "DELETE" }); } catch (e) { toast(errText(e)); return; }
  toast(t.bd.deleted);
  closeSheet();
  load();
}

/**
 * The visit sheet: "Anna krydsede grænsen – ude kl. 14.03" for each person whose feet crossed a line on it (their last
 * crossing), with a small drawing of their walk and the line on the camera's picture.
 */
function bdVisitLines(v) {
  const sure = [...new Set((v.people || []).filter((p) => p && p.name && !p.maybe).map((p) => p.name))];
  const byWho = new Map();
  for (const tr of v.person_tracks || []) {
    if (!tr.crossed) continue;
    const who = tr.name || tr.like || (sure.length === 1 ? sure[0] : t.bd.someone);
    const was = byWho.get(who);
    if (!was || tr.crossed.at > was.crossed.at) byWho.set(who, tr);
  }
  if (!byWho.size) return "";
  return `<div class="bdvisit">${[...byWho].map(([who, tr]) => {
    const cam = (S.cameras || []).find((c) => c.sn === tr.sn), L = cam && cam.boundary;
    const line = L ? L.points.map((p) => `${p[0] * 1000},${p[1] * 1000}`).join(" ") : "";
    const runs = bdRuns(tr.feet);
    const thumb = L ? `<span class="bdthumb"><img alt="" src="api/boundary/${esc(tr.sn)}.jpg"><svg viewBox="0 0 1000 1000" preserveAspectRatio="none">
        ${runs.map((r) => `<polyline class="bdp hi ${tr.crossed.dir}" points="${r}"/>`).join("")}<polyline class="bdline" points="${line}"/></svg></span>` : "";
    const txt = fmt(tr.crossed.dir === "out" ? t.bd.crossedOut : t.bd.crossedIn, { n: who, t: hhmm(tr.crossed.at) });
    return `<div class="bdrow ${tr.crossed.dir}">${thumb}<span>${txt}</span></div>`;
  }).join("")}</div>`;
}
