/* EufyNest - the boundary line ("Grænse") on the page: drawn on the camera's picture - the two sides tinted (home green,
 * out orange; tap a side to swap them), one glowing line with marks drifting to the out side, round handles and a loupe
 * while one is dragged. Under it how many of the last 7 days' walks out it catches, and "Foreslå streg" (a line found from
 * those walks). The walks are drawn faint (only those crossing or near it: green in, orange out). And the visit sheet's
 * "Anna krydsede grænsen – ude kl. 14.03". Uses app.js's globals (S, t, lang, $, esc, fmt, api, toast, errText, load). */
"use strict";

const BG = window.BoundaryGeo;
let BD = null;  // the line being drawn: {sn, name, line {points, out}, ptz, paths, show, sel, hi, saved, fresh, drag}
const BD_Z = 2.5, BD_R = 54;  // the loupe: how much bigger, its radius in px

async function openBoundary(sn) {
  const c = (S.cameras || []).find((x) => x.sn === sn);
  if (!c) return;
  let r;
  try { r = await api(`api/boundary/${encodeURIComponent(sn)}`); } catch (e) { toast(errText(e)); return; }
  BD = { sn, name: c.name, saved: !!r.line, ptz: r.line ? !!r.line.ptz : !!r.ptz_guess, paths: r.paths || [], show: true, sel: -1, hi: null,
         fresh: !r.picture, v: Date.now(), drag: null,
         line: r.line ? { points: r.line.points.map((p) => [...p]), out: r.line.out } : { points: [[0.22, 0.74], [0.78, 0.74]], out: -1 } };
  // no line yet: start from the one the walks suggest (still only kept on Gem)
  const sug = !r.line && BG.suggest(BD.paths);
  if (sug) BD.line = { points: sug.points, out: sug.out };
  const b = t.bd;
  $("#sheet").innerHTML = `<div class="panel bdpanel"><h3>${fmt(b.title, { c: c.name })}</h3>
    <p class="muted small bdintro">${b.intro}</p>
    <div class="bdwrap">
      <div class="bdstage" id="bdstage">
        <img id="bdimg" alt="" draggable="false" src="${bdPic()}">
        <svg id="bdsvg" aria-hidden="true"><g id="bdsides"></g><g id="bdpaths"></g><g id="bdlinegrp"></g></svg>
        <div id="bdui"></div>
      </div>
      <div class="bdloupe" id="bdloupe" hidden><svg id="bdloupesvg"><image id="bdloupeimg" preserveAspectRatio="none"/><g id="bdloupeline"></g></svg></div>
    </div>
    <div class="bdsum" id="bdsum" aria-live="polite"></div>
    <div class="bdbar"><span class="bdcounts" id="bdcounts"></span>
      <button class="bdsug" id="bdsuggest"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM18.5 15l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" fill="currentColor"/></svg>${b.suggest}</button></div>
    <div class="bdwarn" id="bdwarn" hidden></div>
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

/** Feet [[x, y] | null] -> SVG points strings (scaled to w x h), one per unbroken run. */
function bdRuns(feet, w = 1000, h = 1000) {
  const runs = [];
  let cur = [];
  for (const f of feet || []) {
    if (f) cur.push(`${(f[0] * w).toFixed(1)},${(f[1] * h).toFixed(1)}`);
    else if (cur.length) { runs.push(cur); cur = []; }
  }
  if (cur.length) runs.push(cur);
  return runs.filter((r) => r.length > 1).map((r) => r.join(" "));
}

/** The marks drifting to the out side: one every ~56 px along the line, each turned to face out. */
function bdMarks(pts, out, W, H) {
  const marks = [];
  let n = 0;
  for (let k = 0; k + 1 < pts.length; k++) {
    const ax = pts[k][0] * W, ay = pts[k][1] * H, bx = pts[k + 1][0] * W, by = pts[k + 1][1] * H, len = Math.hypot(bx - ax, by - ay);
    if (len < 30) continue;
    const ang = (Math.atan2(((by - ay) / len) * out, ((bx - ax) / len) * out) * 180) / Math.PI;  // (local +y turned to the out side)
    const cnt = Math.max(1, Math.floor(len / 46));
    for (let j = 0; j < cnt; j++) {
      const f = (j + 0.5) / cnt, x = ax + f * (bx - ax), y = ay + f * (by - ay);
      marks.push(`<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${ang.toFixed(1)})"><path class="bdmark" style="animation-delay:${((n++ % 3) * 0.55).toFixed(2)}s" d="M-7,-8 L0,-1 L7,-8"/></g>`);
    }
  }
  return marks.join("");
}

function bdDraw() {
  if (!BD || !$("#bdstage")) return;
  const b = t.bd, L = BD.line, pts = L.points;
  const box = bdBox(), W = Math.max(1, box.width), H = Math.max(1, box.height);
  const P = (p) => `${(p[0] * W).toFixed(1)},${(p[1] * H).toFixed(1)}`;
  $("#bdsvg").setAttribute("viewBox", `0 0 ${W.toFixed(1)} ${H.toFixed(1)}`);
  // the two sides, softly tinted: out orange, home green (out: the line's side with the sign `out`)
  const sd = BG.sides(pts);
  const outPoly = L.out > 0 ? sd.plus : sd.minus, homePoly = L.out > 0 ? sd.minus : sd.plus;
  // (each tint strongest at the line, fading away from it)
  // (the out side's direction in px: the line's segments' normals summed by length, as BG.outNormal on the shown picture)
  const px = pts.map((p) => [p[0] * W, p[1] * H]);
  let nx = 0, ny = 0;
  for (let k = 0; k + 1 < px.length; k++) { nx += -(px[k + 1][1] - px[k][1]); ny += px[k + 1][0] - px[k][0]; }
  const nl = Math.hypot(nx, ny) || 1, npx = [(nx / nl) * L.out, (ny / nl) * L.out];
  const mid = px[Math.floor((px.length - 1) / 2)], mid2 = px[Math.ceil((px.length - 1) / 2)];
  const cx = (mid[0] + mid2[0]) / 2, cy = (mid[1] + mid2[1]) / 2, reach = 0.5 * Math.hypot(npx[0] * W, npx[1] * H);
  const grad = (id, sgn, rgb) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(cx + sgn * npx[0] * reach).toFixed(1)}" y2="${(cy + sgn * npx[1] * reach).toFixed(1)}">
      <stop offset="0" stop-color="rgb(${rgb})" stop-opacity=".42"/><stop offset="1" stop-color="rgb(${rgb})" stop-opacity=".06"/></linearGradient>`;
  $("#bdsides").innerHTML = `<defs>${grad("bdgout", 1, "255,140,30")}${grad("bdghome", -1, "40,220,120")}</defs>
    <polygon class="bdside home" data-bdside="1" fill="url(#bdghome)" points="${homePoly.map(P).join(" ")}"/>
    <polygon class="bdside out" data-bdside="1" fill="url(#bdgout)" points="${outPoly.map(P).join(" ")}"/>`;
  // the walks, faint and thin (the tapped one bright)
  const shown = BD.show ? bdShown() : [];
  $("#bdpaths").innerHTML = shown.map((p) => bdRuns(p.feet, W, H).map((r) => `<polyline class="bdp ${p.dir || "near"}${BD.hi === p.id ? " hi" : ""}" points="${r}"/>
      <polyline class="bdphit" data-bdpath="${esc(p.id)}" points="${r}"/>`).join("")).join("");
  const line = pts.map(P).join(" ");
  $("#bdlinegrp").innerHTML = `<polyline class="bdglow" points="${line}"/><g class="bdmarks">${bdMarks(pts, L.out, W, H)}</g>
    <polyline class="bdline" points="${line}"/><polyline class="bdhitline" id="bdhitline" points="${line}"/>`;
  // the handles and the side labels: moved in place while one is dragged (rebuilt only when their number changes)
  const ui = $("#bdui");
  const pos = (x, y, m = 4) => `left:${Math.max(m, Math.min(W - m, x)).toFixed(1)}px;top:${Math.max(m, Math.min(H - m, y)).toFixed(1)}px`;
  if (ui.querySelectorAll(".bdh").length !== pts.length || !ui.querySelector(".bdlab")) {
    ui.innerHTML = `<span class="bdlab out" id="bdlabout">${b.out}</span><span class="bdlab home" id="bdlabhome">${b.home}</span>
      ${pts.map((_p, i) => `<div class="bdh" data-bdh="${i}" role="button" aria-label="${i + 1}"><i></i></div>`).join("")}
      <button class="bdx" id="bdx" aria-label="${b.removePt}" hidden>×</button>`;
  }
  ui.querySelectorAll(".bdh").forEach((h, i) => {
    h.style.left = `${pts[i][0] * 100}%`;
    h.style.top = `${pts[i][1] * 100}%`;
    h.classList.toggle("sel", i === BD.sel);
    h.classList.toggle("drag", !!BD.drag && BD.drag.moved && BD.drag.i === i);
  });
  // each side's label: in the middle of its side, or else just off the line's middle - never on the line, never cut off
  const lm = [cx, cy];
  const fits = (q) => q[0] >= 36 && q[0] <= W - 36 && q[1] >= 14 && q[1] <= H - 14 && BG.dist(q, px) >= 22;
  for (const [id, poly, sgn] of [["#bdlabout", outPoly, 1], ["#bdlabhome", homePoly, -1]]) {
    const c = BG.centroid(poly), el = $(id);
    const tries = [[c.c[0] * W, c.c[1] * H], ...[34, 26].map((o) => [lm[0] + sgn * npx[0] * o, lm[1] + sgn * npx[1] * o])];
    const at = c.area >= 0.01 && tries.find(fits);
    el.hidden = !at;
    if (at) el.setAttribute("style", pos(at[0], at[1]));
  }
  const x = $("#bdx");
  if (BD.sel >= 0 && pts[BD.sel] && pts.length > 2 && !BD.drag) {
    x.hidden = false;
    x.setAttribute("style", pos(pts[BD.sel][0] * W + 32, pts[BD.sel][1] * H - 32, 18));
  } else x.hidden = true;
  bdLoupe(W, H, line);
  // how good the line is, live as it's moved: walks out caught, times out and in - and the one warning worth giving
  const q = BG.quality(BD.paths, L);
  const counts = `<span class="bdn o">${fmt(b.outN, { n: q.out })}</span><span class="bdn i">${fmt(b.inN, { n: q.in })}</span>`;
  const has = (BD.paths || []).length;
  $("#bdsum").innerHTML = !has ? `<span class="muted small">${b.noPaths}</span>`
    : q.leaving ? `<span class="bdcatch ${q.caught >= q.leaving * 0.75 ? "good" : q.caught >= q.leaving / 2 ? "mid" : "bad"}">${fmt(b.catch, { n: "\u0001", m: q.leaving }).replace("\u0001", `<b>${q.caught}</b>`)}</span>`
    : "";
  $("#bdcounts").innerHTML = has ? counts : "";
  const w = $("#bdwarn"), wt = q.warn && b.warn[q.warn];
  w.hidden = !wt;
  w.textContent = wt || "";
  const hi = BD.hi && shown.find((p) => p.id === BD.hi);
  $("#bdpick").innerHTML = hi ? `<span class="bddot ${hi.dir || "near"}"></span>${esc(hi.name || b.someone)} · ${esc(dayLabel(hi.at))} ${esc(hhmm(hi.at))} · ${hi.dir === "out" ? b.dirOut : hi.dir === "in" ? b.dirIn : b.near}` : "";
}

/** The loupe: the spot under the finger 2.5 x bigger, just above it (beside it near the top), while a point is dragged. */
function bdLoupe(W, H, line) {
  const lp = $("#bdloupe");
  if (!lp) return;
  const d = BD.drag;
  if (!d || !d.moved || !BD.line.points[d.i]) { lp.hidden = true; return; }
  const p = BD.line.points[d.i], px = p[0] * W, py = p[1] * H, R = BD_R, gap = 34;
  let cx = px, cy = py - R - gap;
  if (cy - R < -70) { cx = px + (px < W / 2 ? 1 : -1) * (R + gap); cy = Math.max(R, Math.min(H - R, py)); }
  lp.hidden = false;
  lp.setAttribute("style", `left:${(cx - R).toFixed(1)}px;top:${(cy - R).toFixed(1)}px;width:${2 * R}px;height:${2 * R}px`);
  const r = R / BD_Z;
  $("#bdloupesvg").setAttribute("viewBox", `${(px - r).toFixed(2)} ${(py - r).toFixed(2)} ${(2 * r).toFixed(2)} ${(2 * r).toFixed(2)}`);
  const im = $("#bdloupeimg"), src = $("#bdimg").getAttribute("src");
  if (im.getAttribute("href") !== src) im.setAttribute("href", src);
  im.setAttribute("width", W.toFixed(1));
  im.setAttribute("height", H.toFixed(1));
  $("#bdloupeline").innerHTML = `<polyline class="bdline" points="${line}"/><circle class="bdldot" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${(7 / BD_Z).toFixed(2)}"/>`;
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
  if (!s) { toast((BD.paths || []).length < 5 ? t.bd.sugFew : t.bd.sugNone); return; }
  BD.line = { points: s.points, out: s.out };
  BD.sel = -1;
  BD.hi = null;
  bdDraw();
  toast(t.bd.sugDone);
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
      st.classList.add("dragging");
      // hold still on a point: it goes (a line keeps at least two)
      BD.drag.timer = setTimeout(() => { if (BD.drag && !BD.drag.moved) { const k = BD.drag.i; endDrag(); bdRemove(k); } }, 600);
      return;
    }
    const pth = ev.target.closest("[data-bdpath]");
    if (pth) { BD.hi = BD.hi === pth.dataset.bdpath ? null : pth.dataset.bdpath; BD.sel = -1; bdDraw(); return; }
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
      // a side tapped: with a point picked that only lets go of it; else out and home swap
      if (BD.sel >= 0 || BD.hi) { BD.sel = -1; BD.hi = null; } else { BD.line.out = -BD.line.out; if (navigator.vibrate) navigator.vibrate(8); }
      bdDraw();
    }
    tap = null;
  });
  st.addEventListener("pointercancel", () => { tap = null; endDrag(); bdDraw(); });
  st.addEventListener("contextmenu", (ev) => ev.preventDefault());  // (a long press is ours, not the phone's menu)
  $("#bdshow").addEventListener("change", (ev) => { BD.show = ev.target.checked; BD.hi = null; bdDraw(); });
  $("#bdptz").addEventListener("change", (ev) => { BD.ptz = ev.target.checked; });
  $("#bdfresh").addEventListener("click", () => { BD.fresh = true; BD.v = Date.now(); $("#bdimg").src = bdPic(); });
  $("#bdsuggest").addEventListener("click", bdSuggest);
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
