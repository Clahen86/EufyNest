"""Set up: found by itself when the add-on runs (Supervisor discovery), or typed in. Eufy's 2FA code or captcha is
asked here in a form - never in YAML - and again later (reauth) when Eufy asks once more."""

from __future__ import annotations

import asyncio
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.data_entry_flow import section
from homeassistant.helpers.selector import (
    EntitySelector,
    EntitySelectorConfig,
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    SelectSelector,
    SelectSelectorConfig,
    SelectSelectorMode,
    TextSelector,
    TextSelectorConfig,
)
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.service_info.hassio import HassioServiceInfo

from .client import AddonClient, AddonError
from .const import ADDON_SETTINGS, DOMAIN

DEFAULT_PORT = 8765


class EufyNestFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return EufyNestOptions()

    def __init__(self) -> None:
        self.cfg: dict[str, Any] = {}
        self.client: AddonClient | None = None

    async def _open(self) -> str | None:
        """Connect to the add-on with self.cfg. Returns an error key, or None."""
        if self.client is not None:
            await self.client.close()
        self.client = AddonClient(async_get_clientsession(self.hass), self.cfg["host"], self.cfg["port"], self.cfg["token"])
        try:
            await self.client.connect()
        except AddonError:
            self.client = None
            return "cannot_connect"
        return None

    async def _done(self) -> ConfigFlowResult:
        """Logged in (or Eufy asked nothing): the entry - or, in a reauth, the entry reloaded."""
        if self.client is not None:
            await self.client.close()
            self.client = None
        if self.source == "reauth":
            return self.async_update_reload_and_abort(self._get_reauth_entry(), data_updates=self.cfg)
        return self.async_create_entry(title="EufyNest", data=self.cfg)

    async def _next(self) -> ConfigFlowResult:
        auth = self.client.auth if self.client else None
        if auth and auth.get("type") == "tfa":
            return await self.async_step_tfa()
        if auth and auth.get("type") == "captcha":
            return await self.async_step_captcha()
        return await self._done()

    async def async_step_hassio(self, discovery_info: HassioServiceInfo) -> ConfigFlowResult:
        await self.async_set_unique_id(DOMAIN)
        c = discovery_info.config
        self.cfg = {"host": c["host"], "port": int(c["port"]), "token": c["token"]}
        self._abort_if_unique_id_configured(updates=self.cfg)  # a new token or port reaches the existing entry
        return await self.async_step_confirm()

    async def async_step_confirm(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            if not (err := await self._open()):
                return await self._next()
            errors["base"] = err
        return self.async_show_form(step_id="confirm", errors=errors)

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        errors: dict[str, str] = {}
        if user_input is not None:
            self.cfg = {"host": user_input["host"].strip(), "port": int(user_input["port"]), "token": user_input["token"].strip()}
            if not (err := await self._open()):
                return await self._next()
            errors["base"] = err
        schema = vol.Schema({vol.Required("host", default=self.cfg.get("host", "127.0.0.1")): str,
                             vol.Required("port", default=self.cfg.get("port", DEFAULT_PORT)): int,
                             vol.Required("token", default=self.cfg.get("token", "")): str})
        return self.async_show_form(step_id="user", data_schema=schema, errors=errors)

    async def _answer(self, **answer: str) -> str | None:
        try:
            res = await self.client.call("login", **answer)
        except AddonError:
            return "login_failed"
        self.client.auth = res.get("auth")
        await asyncio.sleep(0)  # (the add-on pushes "connected" by itself)
        return None

    async def async_step_tfa(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            if not (err := await self._answer(code=user_input["code"])):
                return await self._next()
            errors["base"] = err
        return self.async_show_form(step_id="tfa", data_schema=vol.Schema({vol.Required("code"): str}), errors=errors)

    async def async_step_captcha(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            if not (err := await self._answer(captcha=user_input["captcha"])):
                return await self._next()
            errors["base"] = err
        image = (self.client.auth or {}).get("image") or ""
        return self.async_show_form(step_id="captcha", data_schema=vol.Schema({vol.Required("captcha"): str}), errors=errors,
                                    description_placeholders={"image": f"![captcha]({image})" if image.startswith("data:image") else ""})

    async def async_step_reauth(self, entry_data: dict[str, Any]) -> ConfigFlowResult:
        """Eufy asks for a code again: the same add-on, only the code."""
        self.cfg = {"host": entry_data["host"], "port": entry_data["port"], "token": entry_data["token"]}
        if err := await self._open():
            return self.async_abort(reason=err)
        return await self._next()


class EufyNestOptions(OptionsFlow):
    """Everything is set on EufyNest's own page (Home Assistant's sidebar) - this only points there. The old form is kept
    behind "Avanceret" for those who want it: it changes the same settings (they live in the add-on), never others."""

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            if user_input.get("advanced"):
                return await self.async_step_advanced()
            return self.async_create_entry(data=dict(self.config_entry.options))
        slug = getattr(self.config_entry.runtime_data.client, "slug", None) if hasattr(self.config_entry, "runtime_data") else None
        from .teach import panel_uri

        link = (panel_uri(self.hass, slug, "") or "").split("?")[0] or "/hassio/dashboard"
        return self.async_show_form(step_id="init", data_schema=vol.Schema({vol.Optional("advanced", default=False): bool}),
                                    description_placeholders={"link": link})

    async def async_step_advanced(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        o = self.config_entry.options
        if user_input is not None:
            url = (user_input.get("compreface_url") or "").strip().rstrip("/")
            key = (user_input.get("compreface_key") or "").strip()
            from .plates import LOOKUPS, key_works

            country = str(self.hass.config.country or "").upper()
            keyname = LOOKUPS.get(country, (None, None))[1]
            plate_key = (user_input.get(keyname) or "").strip() if keyname else ""
            if (url or key) and not await self._compreface_ok(url, key):
                errors["base"] = "compreface_failed"
            elif plate_key and not await key_works(self.hass, country, plate_key):
                errors["base"] = "plate_key_failed"
            else:
                self._opts = {
                    **self.config_entry.options, "notify": list(user_input.get("notify") or []),
                    "notify_on": list(user_input.get("notify_on") or ["person", "ring"]),
                    "notify_skip_known": bool(user_input.get("notify_skip_known")),
                    "faces": bool(user_input.get("faces")), "compreface_url": url, "compreface_key": key,
                    "face_threshold": float(user_input.get("face_threshold") or 0.85),
                    "face_engines": user_input.get("face_engines") or ("both" if url and key else "builtin"),
                    "builtin_threshold": float(user_input.get("builtin_threshold") or 0.4),
                    "presence": bool(user_input.get("presence")),
                    "household": [n.strip() for n in user_input.get("household") or [] if n and n.strip()],
                    "household_persons": list(user_input.get("household_persons") or []),
                    "plates": bool(user_input.get("plates")),
                    "frigate_findings": bool(user_input.get("frigate_findings"))}
                if keyname:
                    self._opts[keyname] = plate_key
                if not self._opts["presence"]:
                    self._opts["presence_persons"] = False  # (HA's people follow EufyNest only with home/away on: off with it)
                # the app's own settings (two groups), sent to the add-on when saved
                app = {**(user_input.get("app") or {}), **(user_input.get("live") or {})}
                for k, default in ADDON_SETTINGS.items():
                    v = app.get(k, o.get(k, default))
                    self._opts[k] = bool(v) if isinstance(default, bool) else int(v)
                if self._opts["faces"] or self._opts["plates"]:
                    # faces and plates work on the clips' frames: turning them on turns clips and detection on too
                    self._opts["clips"] = self._opts["detect"] = True
                if self._opts["detect"]:
                    self._opts["clips"] = True
                if self._opts["presence"]:
                    return await self.async_step_presence()  # which camera watches what
                return self.async_create_entry(data=self._opts)
        phones = sorted(s for s in (self.hass.services.async_services().get("notify") or {}) if s.startswith("mobile_app_"))
        now = [t for t in self.config_entry.options.get("notify") or [] if t in phones]
        schema = vol.Schema({
            vol.Optional("notify", default=now): SelectSelector(SelectSelectorConfig(options=phones, multiple=True, mode=SelectSelectorMode.LIST)),
            # what is worth a notification (car and animal need the add-on's detection; "any" is all but a false alarm)
            vol.Optional("notify_on", default=self.config_entry.options.get("notify_on") or ["person", "ring"]): SelectSelector(
                SelectSelectorConfig(options=["person", "car", "animal", "ring", "package", "any"], multiple=True, mode=SelectSelectorMode.LIST,
                                     translation_key="notify_on")),
            vol.Optional("notify_skip_known", default=bool(o.get("notify_skip_known"))): bool,
            # faces: off by default; Eufy's own names, and CompreFace if its address and key are given (checked here)
            vol.Optional("faces", default=bool(o.get("faces"))): bool,
            vol.Optional("compreface_url", description={"suggested_value": o.get("compreface_url") or ""}): str,
            vol.Optional("compreface_key", description={"suggested_value": o.get("compreface_key") or ""}): str,
            vol.Optional("face_threshold", default=float(o.get("face_threshold") or 0.85)): NumberSelector(NumberSelectorConfig(min=0.5, max=0.99, step=0.01, mode=NumberSelectorMode.BOX)),
            # which face engines: the built-in one (default), CompreFace, or both (the default once CompreFace is set)
            vol.Optional("face_engines", default=o.get("face_engines") or ("both" if o.get("compreface_url") else "builtin")): SelectSelector(
                SelectSelectorConfig(options=["builtin", "compreface", "both"], mode=SelectSelectorMode.DROPDOWN, translation_key="face_engines")),
            vol.Optional("builtin_threshold", default=float(o.get("builtin_threshold") or 0.4)): NumberSelector(NumberSelectorConfig(min=0.2, max=0.9, step=0.01, mode=NumberSelectorMode.BOX)),
            # home/away per known person, from the cameras only (needs faces): off by default
            vol.Optional("presence", default=bool(o.get("presence"))): bool,
            # the household's names, typed once (and/or Home Assistant's people): the "Det er …" buttons on a notification
            vol.Optional("household", default=list(o.get("household") or [])): TextSelector(TextSelectorConfig(multiple=True)),
            vol.Optional("household_persons", default=list(o.get("household_persons") or [])): EntitySelector(
                EntitySelectorConfig(domain="person", multiple=True)),
            # number plates (off by default): only the ones you save are kept, and looked up once in your country
            vol.Optional("plates", default=bool(o.get("plates"))): bool,
            # Frigate's labels, faces and plates for EufyNest's cameras, beside its own (only when Frigate is there)
            vol.Optional("frigate_findings", default=bool(o.get("frigate_findings"))): bool,
            # the app's own settings - here too, so everything is in one place
            vol.Optional("app", default={}): section(vol.Schema({
                vol.Optional("clips", default=bool(o.get("clips", ADDON_SETTINGS["clips"]))): bool,
                vol.Optional("detect", default=bool(o.get("detect", ADDON_SETTINGS["detect"]))): bool,
                vol.Optional("clip_hours", default=int(o.get("clip_hours", 24))): vol.All(vol.Coerce(int), vol.Range(min=0, max=168)),
                vol.Optional("clip_max_mb", default=int(o.get("clip_max_mb", 500))): vol.All(vol.Coerce(int), vol.Range(min=50, max=5000)),
                vol.Optional("visit_gap_seconds", default=int(o.get("visit_gap_seconds", 90))): vol.All(vol.Coerce(int), vol.Range(min=30, max=600)),
            }), {"collapsed": True}),
            vol.Optional("live", default={}): section(vol.Schema({
                vol.Optional("keep_ready", default=bool(o.get("keep_ready", False))): bool,
                vol.Optional("frigate", default=bool(o.get("frigate", False))): bool,
                vol.Optional("live_max_seconds", default=int(o.get("live_max_seconds", 120))): vol.All(vol.Coerce(int), vol.Range(min=20, max=300)),
                vol.Optional("check_minutes", default=int(o.get("check_minutes", 10))): vol.All(vol.Coerce(int), vol.Range(min=5, max=60)),
            }), {"collapsed": True}),
        })
        from .plates import LOOKUPS

        keyname = LOOKUPS.get(str(self.hass.config.country or "").upper(), (None, None))[1]
        if keyname:
            schema = schema.extend({vol.Optional(keyname, description={"suggested_value": o.get(keyname) or ""}): str})
        return self.async_show_form(step_id="advanced", data_schema=schema, errors=errors)

    def _cameras(self) -> dict[str, str]:
        """Each camera's field name in the form (its own name - with the end of its serial when two share a name) -> serial."""
        client = self.config_entry.runtime_data.client
        cams = {sn: d.get("name") or sn for sn, d in client.devices.items() if d.get("camera")}
        seen: dict[str, int] = {}
        for n in cams.values():
            seen[n] = seen.get(n, 0) + 1
        return {(f"{n} ({sn[-4:]})" if seen[n] > 1 else n): sn for sn, n in sorted(cams.items(), key=lambda x: x[1])}

    async def async_step_presence(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """What each camera sees for home/away: the door (towards it = arriving), outside (towards = arriving, or leaving), or nothing."""
        fields = self._cameras()
        if user_input is not None:
            roles = {sn: user_input.get(label, "none") for label, sn in fields.items()}
            return self.async_create_entry(data={**self._opts, "camera_roles": roles})
        now = dict(self.config_entry.options.get("camera_roles") or {})
        role = SelectSelector(SelectSelectorConfig(options=["none", "door", "outside_in", "outside_out"], mode=SelectSelectorMode.DROPDOWN,
                                                   translation_key="camera_role"))
        schema = vol.Schema({vol.Optional(label, default=now.get(sn, "none")): role for label, sn in fields.items()})
        return self.async_show_form(step_id="presence", data_schema=schema)

    async def _compreface_ok(self, url: str, key: str) -> bool:
        """A test call: CompreFace's list of people, with the recognition key."""
        if not url or not key:
            return False
        import aiohttp

        try:
            async with async_get_clientsession(self.hass).get(f"{url}/api/v1/recognition/subjects", headers={"x-api-key": key},
                                                              timeout=aiohttp.ClientTimeout(total=10)) as r:
                return r.status == 200
        except (aiohttp.ClientError, TimeoutError, ValueError):
            return False
