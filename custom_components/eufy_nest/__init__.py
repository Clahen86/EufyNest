"""EufyNest: Eufy cameras, doorbells and HomeBase through the EufyNest add-on."""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path

import voluptuous as vol

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse
from homeassistant.exceptions import ConfigEntryNotReady
from homeassistant.helpers import config_validation as cv, issue_registry as ir
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.dispatcher import async_dispatcher_send

from .client import AddonClient, AddonError
from .const import ADDON_SETTINGS, CARD_URL, DOMAIN, SIGNAL_UPDATE
from .frigate import FrigateFindings, frigate_yaml, host_of
from .plates import Plates
from .teach import Teacher, actions as teach_actions, can_teach, needs_teaching
from .visits import FileView, Notifier

import logging
_LOGGER = logging.getLogger(__name__)
PLATFORMS = [Platform.ALARM_CONTROL_PANEL, Platform.BINARY_SENSOR, Platform.CAMERA, Platform.DEVICE_TRACKER, Platform.EVENT, Platform.SENSOR, Platform.SWITCH]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


@dataclass
class Runtime:
    client: AddonClient
    unlisten: object
    notifier: Notifier | None = None
    teacher: Teacher | None = None
    plates: Plates | None = None
    frigate: FrigateFindings | None = None


type EufyNestConfigEntry = ConfigEntry[Runtime]


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    await _register_card(hass)
    if hass.http is not None:
        hass.http.register_view(FileView())  # a visit's clip and picture, behind Home Assistant's login

    def live(cmd: str):
        async def handle(call: ServiceCall) -> None:
            """The card's Live button (start_live) and leaving its sight (stop_live) - the battery's sake."""
            # (the camera entity carries its serial as an attribute)
            sns = [s.attributes["serial"] for eid in call.data["entity_id"] if (s := hass.states.get(eid)) and s.attributes.get("serial")]
            for entry in hass.config_entries.async_loaded_entries(DOMAIN):
                for sn in sns:
                    if sn in entry.runtime_data.client.devices:
                        try:
                            await entry.runtime_data.client.call(cmd, sn=sn)
                        except AddonError:
                            pass
        return handle

    async def teach_face(call: ServiceCall) -> None:
        """This visit's best face added to a person in CompreFace (the person is made if missing)."""
        from homeassistant.exceptions import HomeAssistantError

        for entry in hass.config_entries.async_loaded_entries(DOMAIN):
            client = entry.runtime_data.client
            if call.data["visit_id"] in client.visits:
                try:
                    await client.call("teach_face", visit=call.data["visit_id"], name=call.data["name"])
                except AddonError as err:
                    raise HomeAssistantError(str(err)) from err
                return
        raise HomeAssistantError("No such visit")

    async def forget_face(call: ServiceCall) -> None:
        """A person's built-in face prints deleted (and their teaching count)."""
        for entry in hass.config_entries.async_loaded_entries(DOMAIN):
            try:
                await entry.runtime_data.client.call("forget_face", name=call.data["name"])
            except AddonError:
                pass
            entry.runtime_data.teacher.forget_person(call.data["name"])

    hass.services.async_register(DOMAIN, "forget_face", forget_face, schema=vol.Schema({vol.Required("name"): cv.string}))

    async def plate_service(call: ServiceCall) -> None:
        """rename_plate / forget_plate / lookup_plate - saved cars only."""
        for entry in hass.config_entries.async_loaded_entries(DOMAIN):
            p = entry.runtime_data.plates
            if call.service == "rename_plate":
                p.rename(call.data["plate"], call.data["name"])
            elif call.service == "forget_plate":
                p.forget(call.data["plate"])
            else:
                await p.lookup(call.data["plate"])

    async def frigate_config(call: ServiceCall) -> dict:
        """Ready Frigate YAML for EufyNest's cameras - to copy into Frigate's config.yml."""
        for entry in hass.config_entries.async_loaded_entries(DOMAIN):
            try:
                info = await entry.runtime_data.client.call("frigate")
            except AddonError:
                info = {"enabled": False}
            entry.runtime_data.frigate.set_paths(info)
            return {"yaml": frigate_yaml(info, host_of(hass))}
        return {"yaml": "# EufyNest isn't set up.\n"}

    hass.services.async_register(DOMAIN, "frigate_config", frigate_config, supports_response=SupportsResponse.ONLY)
    hass.services.async_register(DOMAIN, "rename_plate", plate_service,
                                 schema=vol.Schema({vol.Required("plate"): cv.string, vol.Required("name"): vol.All(cv.string, vol.Length(min=1, max=60))}))
    hass.services.async_register(DOMAIN, "forget_plate", plate_service, schema=vol.Schema({vol.Required("plate"): cv.string}))
    hass.services.async_register(DOMAIN, "lookup_plate", plate_service, schema=vol.Schema({vol.Required("plate"): cv.string}))
    hass.services.async_register(DOMAIN, "teach_face", teach_face,
                                 schema=vol.Schema({vol.Required("visit_id"): cv.string, vol.Required("name"): vol.All(cv.string, vol.Length(min=1, max=60))}))

    schema = vol.Schema({vol.Required("entity_id"): cv.entity_ids})
    hass.services.async_register(DOMAIN, "start_live", live("live_start"), schema=schema)
    hass.services.async_register(DOMAIN, "stop_live", live("live_stop"), schema=schema)
    return True


async def _register_card(hass: HomeAssistant) -> None:
    """custom:eufy-nest-card without adding a resource by hand."""
    if hass.http is None:
        return
    folder = Path(__file__).parent
    version = json.loads(await hass.async_add_executor_job((folder / "manifest.json").read_text))["version"]
    mtime = int(await hass.async_add_executor_job(lambda: (folder / "frontend" / "eufy-nest-card.js").stat().st_mtime))
    await hass.http.async_register_static_paths([StaticPathConfig(CARD_URL, str(folder / "frontend" / "eufy-nest-card.js"), True)])
    add_extra_js_url(hass, f"{CARD_URL}?v={version}-{mtime}")


async def async_setup_entry(hass: HomeAssistant, entry: EufyNestConfigEntry) -> bool:
    d = entry.data
    client = AddonClient(async_get_clientsession(hass), d["host"], d["port"], d["token"])
    try:
        await client.connect()
    except AddonError as err:
        raise ConfigEntryNotReady(f"The EufyNest add-on isn't answering: {err}") from err

    # one notification per visit - only to the phones picked in the options (none: off)
    notifier = Notifier(hass, list(entry.options.get("notify") or []), entry.options.get("notify_on"),
                        skip_known=bool(entry.options.get("notify_skip_known")))

    def changed(kind: str, data: dict) -> None:
        if kind == "online" and data.get("online"):
            hass.async_create_task(sync_settings(hass, entry))  # the add-on (re)started: it hears the settings again
            _faces_issue(hass, entry)
            hass.async_create_task(send_faces(entry))  # the add-on (re)started: it hears the face settings again
            hass.async_create_task(send_plates(entry))
        if kind == "health":
            _health_issue(hass, entry, client)
        if kind == "auth" and client.auth:
            entry.async_start_reauth(hass)  # Eufy asks for a code again (2FA or captcha): one form, not YAML
        if kind == "visit" and data.get("visit"):
            visit_seen(frigate.apply(data["visit"]))  # (with what Frigate already said about it, when that's on)
            return
        async_dispatcher_send(hass, SIGNAL_UPDATE.format(entry.entry_id), kind, data)

    def visit_seen(visit: dict) -> None:
        client.visits[visit["id"]] = visit
        plates.visit(visit)
        notifier.visit(client, visit)
        async_dispatcher_send(hass, SIGNAL_UPDATE.format(entry.entry_id), "visit", {"visit": visit})

    teacher = Teacher(hass, entry)
    await teacher.load()

    def buttons(visit: dict) -> list:
        """Teach-from-the-notification buttons: faces on, CompreFace set, an unknown or maybe face, and household names."""
        o = entry.options
        # buttons only when a face engine in the add-on can really learn (clips + detection on there) - offered without,
        # a tap only gave "no face engine is set up" in the log
        if not (needs_teaching(visit) and can_teach(client.capabilities, o)):
            return []
        return teach_actions(visit, teacher.household(), teacher.counts, hass.config.language)

    notifier.actions_for = buttons
    plates = Plates(hass, entry)
    await plates.load()
    frigate = FrigateFindings(hass, entry)
    frigate.on_change = lambda v: visit_seen(v)
    client.plates = plates  # (the visit's cars as shown: saved names only)
    entry.runtime_data = Runtime(client, client.listen(changed), notifier, teacher, plates, frigate)
    teacher.listen()
    plates.listen()
    await send_plates(entry)
    try:
        frigate.set_paths(await client.call("frigate"))  # Frigate's camera names are the add-on's RTSP paths
    except AddonError:
        pass
    await frigate.subscribe()  # (only when MQTT - Frigate - is there; nothing changes without it)
    await sync_settings(hass, entry)
    _faces_issue(hass, entry)
    await send_faces(entry)
    entry.async_on_unload(entry.add_update_listener(_options_changed))
    _health_issue(hass, entry, client)
    if client.auth:
        entry.async_start_reauth(hass)
    _devices(hass, entry, client)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


def _devices(hass: HomeAssistant, entry: EufyNestConfigEntry, client: AddonClient) -> None:
    """The HomeBases first, then the cameras linked to theirs - before any entity. An entity naming a "via_device" that
    isn't there yet is refused by Home Assistant now: 4 of 5 cameras weren't added."""
    from homeassistant.helpers import device_registry as dr

    reg = dr.async_get(hass)
    ids: dict[str, str] = {}
    for sn, s in client.stations.items():
        ids[sn] = reg.async_get_or_create(config_entry_id=entry.entry_id, identifiers={(DOMAIN, sn)}, name=s.get("name") or sn,
                                          manufacturer="Eufy", model=s.get("model"), sw_version=s.get("softwareVersion")).id
    for sn, d in client.devices.items():
        if sn in ids:
            continue  # a doorbell that is its own station
        st = d.get("stationSerialNumber")
        reg.async_get_or_create(config_entry_id=entry.entry_id, identifiers={(DOMAIN, sn)}, name=d.get("name") or sn,
                                manufacturer="Eufy", model=d.get("model"), sw_version=d.get("softwareVersion"),
                                via_device_id=ids.get(st) if st and st != sn else None)


def _faces_issue(hass: HomeAssistant, entry: EufyNestConfigEntry) -> None:
    """Faces on here, but the add-on can't do them (its clips or detection are off): one repair saying what to turn on."""
    client = entry.runtime_data.client
    o = entry.options
    issue = f"faces_need_addon_{entry.entry_id}"
    if o.get("faces") and client.online and client.capabilities and not can_teach(client.capabilities, o):
        missing = [n for k, n in (("clips", "Hent klip / Fetch clips"), ("detect", "Genkend / Recognise")) if not client.capabilities.get(k)]
        ir.async_create_issue(hass, DOMAIN, issue, is_fixable=False, severity=ir.IssueSeverity.WARNING, translation_key="faces_need_addon",
                              translation_placeholders={"options": ", ".join(missing) or "Hent klip, Genkend"})
    else:
        ir.async_delete_issue(hass, DOMAIN, issue)


def _health_issue(hass: HomeAssistant, entry: EufyNestConfigEntry, client: AddonClient) -> None:
    """One repair while a HomeBase stays unreachable after the add-on's own attempts - gone again when it's back."""
    down = [sn for sn, h in client.health.items() if h.get("state") == "down"]
    issue = f"station_down_{entry.entry_id}"
    if down:
        names = ", ".join((client.stations.get(sn) or {}).get("name") or sn[-4:] for sn in down)
        ir.async_create_issue(hass, DOMAIN, issue, is_fixable=False, severity=ir.IssueSeverity.ERROR,
                              translation_key="station_down", translation_placeholders={"names": names})
    else:
        ir.async_delete_issue(hass, DOMAIN, issue)


async def sync_settings(hass: HomeAssistant, entry: EufyNestConfigEntry) -> None:
    """The add-on's feature settings live here (all settings in one place). The first time, the add-on's own old options
    are taken over - nothing changes for an existing install. Then these are sent to the add-on, which applies them at once."""
    client = entry.runtime_data.client
    o = dict(entry.options)
    if not o.get("addon_settings_adopted"):
        try:
            got = await client.get_settings()
        except AddonError:
            return  # an older add-on (no settings yet) or not answering: tried again when it's back
        # its old add-on options - or, if it was already set from here (a reinstall), those settings: taken as they are
        o.update({k: got["settings"].get(k, v) for k, v in ADDON_SETTINGS.items()})
        o["addon_settings_adopted"] = True
        hass.config_entries.async_update_entry(entry, options=o)
    try:
        await client.put_settings({k: o.get(k, v) for k, v in ADDON_SETTINGS.items()})
    except AddonError as err:
        _LOGGER.warning("EufyNest: the app didn't take the settings: %s", err)
    _faces_issue(hass, entry)


async def send_plates(entry: EufyNestConfigEntry) -> None:
    try:
        await entry.runtime_data.client.call("set_plates", enabled=bool(entry.options.get("plates")))
    except AddonError:
        pass


async def send_faces(entry: EufyNestConfigEntry) -> None:
    """Faces to the add-on: on/off, CompreFace's address and key, the threshold and which cameras may - in its memory only."""
    o, client = entry.options, entry.runtime_data.client
    # on only once every camera's own switch is known - a camera switched off is never briefly "allowed" at a start
    cams = [sn for sn, d in client.devices.items() if d.get("camera")]
    ready = all(sn in client.face_cameras for sn in cams)
    try:
        await client.call("set_faces", enabled=bool(o.get("faces")) and ready, url=o.get("compreface_url") or None, key=o.get("compreface_key") or None,
                          threshold=float(o.get("face_threshold") or 0.85), cameras=dict(client.face_cameras),
                          engines=o.get("face_engines") or None, builtin_threshold=float(o.get("builtin_threshold") or 0.363))
    except AddonError:
        pass  # told again when the add-on is back


async def _options_changed(hass: HomeAssistant, entry: EufyNestConfigEntry) -> None:
    await sync_settings(hass, entry)
    _faces_issue(hass, entry)
    await send_faces(entry)
    await send_plates(entry)
    entry.runtime_data.notifier.skip_known = bool(entry.options.get("notify_skip_known"))
    entry.runtime_data.notifier.targets = [t.removeprefix("notify.") for t in entry.options.get("notify") or []]
    if entry.options.get("notify_on"):
        entry.runtime_data.notifier.on_kinds = list(entry.options["notify_on"])


async def async_unload_entry(hass: HomeAssistant, entry: EufyNestConfigEntry) -> bool:
    ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if ok:
        entry.runtime_data.notifier.stop()
        entry.runtime_data.unlisten()
        await entry.runtime_data.client.close()
    return ok
