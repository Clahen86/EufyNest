/* EufyNest - "Stemme" on the page (Indstillinger → Stemme): the switch (off by default), what it does in two sentences,
 * and per person how many voice prints are learnt with a big "Slet stemme" button. Uses app.js's globals (S, lang, esc,
 * fmt, act, toast, residentsFirst). */
"use strict";

const VCT = {
  da: {
    sec: "Stemme", on: "Brug stemmen som ekstra spor", onTxt: "Kun dørklokker. Lyden gemmes aldrig – kun et stemmeaftryk på 512 tal.",
    txt: "Når én person står ved døren og siger noget, lærer EufyNest stemmen. Stemmen kan kun gøre et \"måske\" sikkert – den navngiver aldrig nogen alene og går aldrig imod et ansigt. 🎤 på besøget viser, når stemmen hjalp.",
    none: "Ingen stemmer lært endnu", prints: "{n} stemmeaftryk", del: "Slet stemme", delAsk: "Slette {name}s stemme?", deleted: "Stemmen er slettet",
    missing: "Stemme-modellerne mangler i denne version af add-on'en",
  },
  en: {
    sec: "Voice", on: "Use the voice as an extra clue", onTxt: "Doorbells only. The sound is never kept – only a voice print of 512 numbers.",
    txt: "When one person stands at the door and says something, EufyNest learns the voice. The voice can only make a \"maybe\" sure – it never names anyone alone and never goes against a face. 🎤 on the visit shows when the voice helped.",
    none: "No voices learnt yet", prints: "{n} voice prints", del: "Delete voice", delAsk: "Delete {name}'s voice?", deleted: "The voice is deleted",
    missing: "The voice models are missing in this version of the add-on",
  },
};
const vt = () => VCT[lang] || VCT.en;

function vcSection() {
  const V = S.voice;
  if (!V || !(S.cameras || []).some((c) => c.doorbell)) return "";
  const x = vt(), people = V.people || {};
  const names = residentsFirst(Object.keys(people), S.settings);
  return `<h2 id="voice">${x.sec}</h2><div class="card">
    <label class="switch"><div class="txt"><b>${x.on}</b><span class="muted small">${x.onTxt}</span></div>
      <span class="tg"><input type="checkbox" data-vcon ${V.on ? "checked" : ""} ${V.ready === false ? "disabled" : ""}><span></span></span></label>
    ${V.ready === false ? `<p class="muted small">${x.missing}</p>` : ""}
    <p class="muted small" style="margin:6px 0 10px">${x.txt}</p>
    ${names.length ? names.map((n) => `<div class="switch vcrow"><div class="txt"><b>${esc(n)}</b><span class="muted small">${fmt(x.prints, { n: people[n] })}</span></div>
        <button class="danger vcdel" data-vcdel="${esc(n)}">${x.del}</button></div>`).join("") : `<div class="muted small">${x.none}</div>`}
  </div>`;
}

document.addEventListener("change", async (ev) => {
  if (ev.target.dataset && ev.target.dataset.vcon !== undefined) await act("voice", { on: ev.target.checked });
});

document.addEventListener("click", async (ev) => {
  const el = ev.target.closest("[data-vcdel]");
  if (!el) return;
  const name = el.dataset.vcdel;
  if (!confirm(fmt(vt().delAsk, { name }))) return;
  if (await act("forget_voice", { name })) toast(vt().deleted);
});
