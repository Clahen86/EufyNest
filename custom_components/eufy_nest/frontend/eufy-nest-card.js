/* EufyNest card: one camera - its last picture, battery, last event and a Live button.
 * A battery camera's live video runs only while this card is really on screen (IntersectionObserver + the page being
 * visible) and at most 60 seconds: out of sight it stops at once, so the camera goes back to sleep. */
const T = {
  da: { live: "Live", stop: "Stop", battery: "Batteri", last: "Seneste", motion: "bevægelse", person: "person", ring: "ringede",
        pet: "dyr", vehicle: "bil", never: "Ingen hændelser endnu", offline: "Offline", lowOff: "Offline – lavt batteri", charging: "lader", ago: "siden",
        s: "sek.", m: "min.", h: "t.", d: "d." },
  en: { live: "Live", stop: "Stop", battery: "Battery", last: "Last", motion: "motion", person: "person", ring: "rang",
        pet: "pet", vehicle: "vehicle", never: "No events yet", offline: "Offline", lowOff: "Offline – low battery", charging: "charging", ago: "ago",
        s: "s", m: "min", h: "h", d: "d" },
};
const MAX_LIVE_MS = 60000;

class EufyNestCard extends HTMLElement {
  setConfig(config) {
    if (!config || !config.entity || !config.entity.startsWith("camera.")) throw new Error("entity: camera.… is needed");
    this._config = { max_live: 60, ...config };
    this._live = false;
  }

  static getStubConfig(hass) {
    const cam = Object.keys(hass.states).find((e) => e.startsWith("camera.") && "battery_powered" in (hass.states[e].attributes || {}));
    return { entity: cam || "camera." };
  }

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
    bat.hidden = !(a.battery_powered && a.battery != null);
    bat.textContent = `${t.battery} ${a.battery}%${this._charging(st) ? ` · ${t.charging}` : ""}`;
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
    this._max = setTimeout(() => this._stopLive(), Math.min(this._config.max_live * 1000, MAX_LIVE_MS * 2));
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

customElements.define("eufy-nest-card", EufyNestCard);
window.customCards = window.customCards || [];
window.customCards.push({ type: "eufy-nest-card", name: "EufyNest camera", description: "Last picture, battery and live only while you watch" });
