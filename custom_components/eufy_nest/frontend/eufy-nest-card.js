/* EufyNest card: without "entity" every EufyNest camera in a grid (tap one for it big, with Live); with "entity" one
 * camera - its last picture, battery, last event and a Live button.
 * A battery camera's live video runs only while this card is really on screen (IntersectionObserver + the page being
 * visible) and at most its time: out of sight it stops at once, so the camera goes back to sleep.
 * A camera with "Always live" on (by itself for mains cameras) is live in the grid by itself while its tile is on screen,
 * with no time limit - and still stops the moment it's out of sight. */
const T = {
  da: { all: "Kameraer", close: "Luk", live: "Live", stop: "Stop", battery: "Batteri", last: "Seneste", motion: "bevægelse", person: "person", ring: "ringede",
        pet: "dyr", vehicle: "bil", never: "Ingen hændelser endnu", offline: "Offline", lowOff: "Offline – lavt batteri", charging: "lader", ago: "siden", mains: "fast strøm",
        s: "sek.", m: "min.", h: "t.", d: "d." },
  en: { all: "Cameras", close: "Close", live: "Live", stop: "Stop", battery: "Battery", last: "Last", motion: "motion", person: "person", ring: "rang",
        pet: "pet", vehicle: "vehicle", never: "No events yet", offline: "Offline", lowOff: "Offline – low battery", charging: "charging", ago: "ago", mains: "mains",
        s: "s", m: "min", h: "h", d: "d" },
};
const MAX_LIVE_MS = 300000;  // the most the add-on allows (its own setting decides, 2 minutes by default)

/* The EufyNest cameras, by name (the registry's platform; without it, the attribute only EufyNest sets) */
function eufyCams(hass) {
  const reg = hass.entities || {};
  return Object.keys(hass.states).filter((e) => e.startsWith("camera.") && (reg[e] ? reg[e].platform === "eufy_nest"
    : "snapshot_at" in (hass.states[e].attributes || {}))).sort((a, b) =>
    (hass.states[a].attributes.friendly_name || a).localeCompare(hass.states[b].attributes.friendly_name || b));
}

class EufyNestCard extends HTMLElement {
  setConfig(config) {
    if (!config || !config.entity || !config.entity.startsWith("camera.")) throw new Error("entity: camera.… is needed");
    this._config = { ...config };
    this._live = false;
  }

  static getStubConfig(hass) {
    return { entity: eufyCams(hass)[0] || "camera." };  // the first camera - another is picked in the editor
  }

  static getConfigElement() { return document.createElement("eufy-nest-camera-editor"); }

  getCardSize() { return 5; }

  set hass(hass) {
    this._hass = hass;
    if (!this._root) this._build();
    this._render();
    if (this._liveCard) this._liveCard.hass = hass;
  }

  get t() { return T[(this._hass && this._hass.language || "en").slice(0, 2)] || T.en; }

  connectedCallback() {
    this._io = new IntersectionObserver((entries) => {
      this._inView = entries.some((e) => e.isIntersecting && e.intersectionRatio > 0.2);
      if (!this._inView) this._stopLive();
      // opened from the grid: live by itself once it is really on screen - once (stopped by hand or by time: stays off)
      else if (this._always()) this._startLive();
      else if (this._config.autostart && !this._autoDone && this._hass) { this._autoDone = true; this._startLive(); }
    }, { threshold: [0, 0.2, 0.5] });
    this._io.observe(this);
    this._vis = () => { if (document.visibilityState !== "visible") this._stopLive(); };
    document.addEventListener("visibilitychange", this._vis);
  }

  disconnectedCallback() {
    this._stopLive();
    if (this._io) this._io.disconnect();
    document.removeEventListener("visibilitychange", this._vis);
  }

  _build() {
    this._root = this.attachShadow({ mode: "open" });
    this._root.innerHTML = `<style>
      ha-card{overflow:hidden}
      .media{position:relative;aspect-ratio:16/9;background:#111}
      .media img,.media .live{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
      .badge{position:absolute;top:8px;left:8px;background:rgba(0,0,0,.55);color:#fff;border-radius:12px;padding:2px 8px;font-size:12px}
      .bat{position:absolute;top:8px;right:8px;background:rgba(0,0,0,.55);color:#fff;border-radius:12px;padding:2px 8px;font-size:12px;display:flex;gap:4px;align-items:center}
      .row{display:flex;align-items:center;gap:12px;padding:10px 14px}
      .name{font-weight:600;font-size:15px}
      .sub{color:var(--secondary-text-color);font-size:13px}
      .grow{flex:1;min-width:0}
      button{border:0;border-radius:18px;padding:8px 16px;font-weight:600;cursor:pointer;background:var(--primary-color);color:var(--text-primary-color,#fff)}
      button.stop{background:var(--error-color,#c62828)}
      button:disabled{opacity:.5;cursor:default}
      .off{position:absolute;inset:0;display:grid;place-items:center;color:#fff;background:rgba(0,0,0,.45);font-weight:600}
    </style>
    <ha-card><div class="media"><img alt=""><div class="badge" hidden></div><div class="bat" hidden></div><div class="off" hidden></div></div>
    <div class="row"><div class="grow"><div class="name"></div><div class="sub"></div></div><button></button></div></ha-card>`;
    this._root.querySelector("button").addEventListener("click", () => (this._live ? this._stopLive() : this._startLive()));
  }

  _ago(ms) {
    const t = this.t, s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return `${Math.round(s)} ${t.s}`;
    if (s < 3600) return `${Math.round(s / 60)} ${t.m}`;
    if (s < 86400) return `${Math.round(s / 3600)} ${t.h}`;
    return `${Math.round(s / 86400)} ${t.d}`;
  }

  _render() {
    const st = this._hass.states[this._config.entity];
    const r = this._root, t = this.t;
    if (!st) { r.querySelector(".name").textContent = this._config.entity; return; }
    const a = st.attributes || {};
    r.querySelector(".name").textContent = this._config.name || a.friendly_name || this._config.entity;
    const img = r.querySelector("img");
    const src = a.entity_picture ? `${a.entity_picture}&s=${a.snapshot_at || ""}` : "";
    if (src && img.dataset.src !== src) { img.dataset.src = src; img.src = src; }  // a new picture only after an event
    const kind = a.last_event ? (t[a.last_event] || a.last_event) : null;
    const when = a.last_event_at || a.snapshot_at;
    r.querySelector(".sub").textContent = when ? `${t.last}: ${kind ? `${kind} · ` : ""}${this._ago(when)} ${t.ago}` : t.never;
    const badge = r.querySelector(".badge");
    badge.hidden = !this._live;
    badge.textContent = "● LIVE";
    const bat = r.querySelector(".bat");
    const mains = a.power_source === "mains";
    bat.hidden = !(mains || (a.battery_powered && a.battery != null));
    bat.textContent = mains ? t.mains : `${t.battery} ${a.battery}%${this._charging(st) ? ` · ${t.charging}` : ""}`;
    const off = r.querySelector(".off");
    off.hidden = st.state !== "unavailable";
    off.textContent = this._lowOffline(st) ? t.lowOff : t.offline;
    const btn = r.querySelector("button");
    btn.textContent = this._live ? t.stop : t.live;
    btn.className = this._live ? "stop" : "";
    btn.disabled = st.state === "unavailable";
  }

  _related(suffix) {
    const base = this._config.entity.replace(/^camera\./, "");
    return this._hass.states[`binary_sensor.${base}_${suffix}`] || this._hass.states[`sensor.${base}_${suffix}`];
  }

  _charging() { const c = this._related("charging") || this._related("lader"); return c && c.state === "on"; }
  _always() { const st = this._hass && this._hass.states[this._config.entity]; return !!(st && st.attributes.always_live); }
  _lowOffline() { const b = this._related("battery") || this._related("batteri"); return b && b.attributes && b.attributes.offline_low_battery; }

  async _startLive() {
    if (this._live || !this._inView || document.visibilityState !== "visible") return;
    this._live = true;
    await this._hass.callService("eufy_nest", "start_live", { entity_id: this._config.entity });
    const helpers = await window.loadCardHelpers();
    if (!this._live) return;  // left the screen meanwhile
    const card = helpers.createCardElement({ type: "picture-entity", entity: this._config.entity, camera_view: "live",
                                             show_name: false, show_state: false });
    card.hass = this._hass;
    card.className = "live";
    this._liveCard = card;
    this._root.querySelector(".media").appendChild(card);
    clearTimeout(this._max);
    const st = this._hass.states[this._config.entity], secs = this._config.max_live || (st && st.attributes.live_max) || 120;
    if (!this._always()) this._max = setTimeout(() => this._stopLive(), Math.min(secs * 1000, MAX_LIVE_MS));  // always live: no limit
    this._render();
  }

  _stopLive() {
    if (!this._live) return;
    this._live = false;
    clearTimeout(this._max);
    if (this._liveCard) { this._liveCard.remove(); this._liveCard = null; }
    if (this._hass) this._hass.callService("eufy_nest", "stop_live", { entity_id: this._config.entity }).catch(() => {});
    if (this._root) this._render();
  }
}

customElements.define("eufy-nest-camera", EufyNestCard);

/* Every camera: their last pictures only (no camera is woken by the grid) - the one tapped opens big with Live. */
class EufyNestGrid extends HTMLElement {
  setConfig(config) {
    this._config = { ...(config || {}) };
    if (this._config.entity) {
      // one camera: the camera card itself
      this._one = document.createElement("eufy-nest-camera");
      this._one.setConfig(this._config);
    }
  }

  static getStubConfig() { return {}; }

  getCardSize() { return this._one ? 5 : 6; }

  get t() { return T[(this._hass && this._hass.language || "en").slice(0, 2)] || T.en; }

  set hass(hass) {
    this._hass = hass;
    if (this._one) {
      if (!this._one.isConnected) { this.innerHTML = ""; this.appendChild(this._one); }
      this._one.hass = hass;
      return;
    }
    if (!this._root) this._build();
    this._render();
    if (this._big) this._big.hass = hass;
  }

  _cams() {
    if (Array.isArray(this._config.entities) && this._config.entities.length) return this._config.entities.filter((e) => this._hass.states[e]);
    return eufyCams(this._hass);
  }

  _build() {
    this._root = this.attachShadow({ mode: "open" });
    this._root.innerHTML = `<style>
      ha-card{overflow:hidden;padding:10px}
      .head{display:flex;align-items:center;justify-content:space-between;padding:2px 4px 10px;font-weight:600;font-size:16px}
      .head button{border:0;border-radius:16px;padding:6px 14px;font-weight:600;cursor:pointer;background:var(--secondary-background-color);color:var(--primary-text-color)}
      .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
      .tile{position:relative;aspect-ratio:16/9;border-radius:12px;overflow:hidden;background:#111;cursor:pointer;border:0;padding:0}
      .tile img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
      .tile .n{position:absolute;left:0;right:0;bottom:0;padding:16px 8px 6px;color:#fff;font-size:13px;font-weight:600;text-align:left;
               background:linear-gradient(transparent,rgba(0,0,0,.7))}
      .tile .n small{display:block;font-weight:400;opacity:.85;font-size:11px}
      .tile .b{position:absolute;top:6px;right:6px;background:rgba(0,0,0,.55);color:#fff;border-radius:10px;padding:1px 7px;font-size:11px}
      .tile .b.low{background:var(--error-color,#c62828)}
      .tile.off img{filter:grayscale(1) brightness(.5)}
      .tile .lv{position:absolute;inset:0;pointer-events:none}
      .tile .lv hui-picture-entity-card,.tile .lv>*{height:100%}
      .big{margin-bottom:10px}
    </style><ha-card><div class="head"><span class="title"></span><button class="close" hidden></button></div>
    <div class="big"></div><div class="grid"></div></ha-card>`;
    this._root.querySelector(".close").addEventListener("click", () => this._open(null));
  }

  _open(entity) {
    const box = this._root.querySelector(".big");
    box.innerHTML = "";
    this._big = null;
    this._sel = entity;
    if (entity) {
      const c = document.createElement("eufy-nest-camera");
      c.setConfig({ entity, autostart: true, ...(this._config.max_live ? { max_live: this._config.max_live } : {}) });
      c.hass = this._hass;
      box.appendChild(c);
      this._big = c;
    }
    this._render();
  }

  _render() {
    const t = this.t, r = this._root, cams = this._cams();
    r.querySelector(".title").textContent = this._config.title || t.all;
    const close = r.querySelector(".close");
    close.hidden = !this._sel;
    close.textContent = t.close;
    const grid = r.querySelector(".grid");
    const key = cams.join(",");
    if (grid.dataset.key !== key) {
      grid.dataset.key = key;
      grid.innerHTML = cams.map((e) => `<button class="tile" data-e="${e}"><img alt=""><span class="b" hidden></span><span class="n"></span></button>`).join("");
      grid.querySelectorAll(".tile").forEach((b) => b.addEventListener("click", () => this._open(this._sel === b.dataset.e ? null : b.dataset.e)));
      this._watchTiles(grid);
    }
    grid.querySelectorAll(".tile").forEach((b) => {
      const st = this._hass.states[b.dataset.e];
      if (!st) return;
      const a = st.attributes || {};
      const img = b.querySelector("img");
      const src = a.entity_picture ? `${a.entity_picture}&s=${a.snapshot_at || ""}` : "";
      if (src && img.dataset.src !== src) { img.dataset.src = src; img.src = src; }  // a new picture only after an event
      const when = a.last_event_at || a.snapshot_at;
      b.querySelector(".n").innerHTML = "";
      const name = document.createElement("span");
      name.textContent = a.friendly_name || b.dataset.e;
      const sub = document.createElement("small");
      sub.textContent = st.state === "unavailable" ? t.offline : when ? `${a.last_event ? `${t[a.last_event] || a.last_event} · ` : ""}${EufyNestCard.prototype._ago.call(this, when)} ${t.ago}` : t.never;
      b.querySelector(".n").append(name, sub);
      const bat = b.querySelector(".b");
      const mains = a.power_source === "mains";
      bat.hidden = !(mains || (a.battery_powered && a.battery != null));
      bat.textContent = mains ? t.mains : `${a.battery}%`;
      bat.classList.toggle("low", !mains && Number(a.battery) <= 20);
      b.classList.toggle("off", st.state === "unavailable");
      b.style.outline = this._sel === b.dataset.e ? "2px solid var(--primary-color)" : "";
    });
    this._liveTiles();
  }

  /* "Always live" tiles: live by themselves while on screen and the page is visible - out of sight, stopped at once. */
  _watchTiles(grid) {
    if (this._tio) this._tio.disconnect();
    this._seen = new Set();
    this._tio = new IntersectionObserver((entries) => {
      for (const en of entries) {
        const e = en.target.dataset.e;
        if (en.isIntersecting && en.intersectionRatio > 0.2) this._seen.add(e); else this._seen.delete(e);
      }
      this._liveTiles();
    }, { threshold: [0, 0.2, 0.5] });
    grid.querySelectorAll(".tile").forEach((b) => this._tio.observe(b));
    if (!this._vis) {
      this._vis = () => this._liveTiles();
      document.addEventListener("visibilitychange", this._vis);
    }
  }

  async _liveTiles() {
    if (!this._root || !this._hass) return;
    const shown = document.visibilityState === "visible";
    for (const b of this._root.querySelectorAll(".tile")) {
      const e = b.dataset.e, st = this._hass.states[e];
      const want = shown && this._seen && this._seen.has(e) && st && st.state !== "unavailable"
        && st.attributes.always_live && this._sel !== e;  // (the one opened big has its own live)
      const lv = b.querySelector(".lv");
      if (want && !lv) {
        const box = document.createElement("div");
        box.className = "lv";
        b.appendChild(box);
        this._hass.callService("eufy_nest", "start_live", { entity_id: e }).catch(() => {});
        const helpers = await window.loadCardHelpers();
        if (!box.isConnected) continue;
        const card = helpers.createCardElement({ type: "picture-entity", entity: e, camera_view: "live", show_name: false, show_state: false });
        card.hass = this._hass;
        box.appendChild(card);
      } else if (!want && lv) {
        lv.remove();
        this._hass.callService("eufy_nest", "stop_live", { entity_id: e }).catch(() => {});
      } else if (lv && lv.firstChild) {
        lv.firstChild.hass = this._hass;
      }
    }
  }

  disconnectedCallback() {
    if (this._tio) this._tio.disconnect();
    if (this._vis) { document.removeEventListener("visibilitychange", this._vis); this._vis = null; }
    if (this._root) for (const lv of this._root.querySelectorAll(".tile .lv")) {
      const e = lv.parentElement.dataset.e;
      lv.remove();
      if (this._hass) this._hass.callService("eufy_nest", "stop_live", { entity_id: e }).catch(() => {});
    }
  }

  connectedCallback() {
    if (this._root) { const g = this._root.querySelector(".grid"); if (g) this._watchTiles(g); }
  }
}

customElements.define("eufy-nest-card", EufyNestGrid);

/* The one-camera card's editor: the camera picked from a list, nothing typed */
class EufyNestCameraEditor extends HTMLElement {
  setConfig(config) { this._config = { ...config }; this._render(); }
  set hass(hass) { this._hass = hass; this._render(); }
  _render() {
    if (!this._hass || !this._config) return;
    const cams = eufyCams(this._hass), cur = this._config.entity;
    const da = (this._hass.language || "en").startsWith("da");
    const key = cams.join(",") + "|" + cur;
    if (this._key === key) return;
    this._key = key;
    this.innerHTML = `<label style="display:block;font-weight:500;margin:4px 0 6px">${da ? "Kamera" : "Camera"}</label>
      <select style="width:100%;padding:10px;border-radius:8px;font-size:15px">${cams.map((e) =>
        `<option value="${e}"${e === cur ? " selected" : ""}>${(this._hass.states[e].attributes.friendly_name || e).replace(/</g, "&lt;")}</option>`).join("")}</select>`;
    this.querySelector("select").addEventListener("change", (ev) => {
      this._config = { ...this._config, entity: ev.target.value };
      this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: this._config }, bubbles: true, composed: true }));
    });
  }
}
customElements.define("eufy-nest-camera-editor", EufyNestCameraEditor);

window.customCards = window.customCards || [];
window.customCards.push({ type: "eufy-nest-card", name: "EufyNest – all cameras",
  description: "Every camera's last picture - tap one for it big, with live only while you watch", preview: true });
window.customCards.push({ type: "eufy-nest-camera", name: "EufyNest – one camera",
  description: "One camera: its last picture, battery and live only while you watch - pick the camera in the editor", preview: true });
