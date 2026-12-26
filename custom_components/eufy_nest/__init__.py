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
from .const import CARD_URL, DOMAIN, SIGNAL_UPDATE, SYNCED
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
        if kind == "settings" and client.addon_settings is not None:
            adopt(hass, entry)  # changed on the add-on's page: mirrored here
        if kind == "ui_action":
            hass.async_create_task(ui_action(hass, entry, data))
            return
        if kind == "online" and data.get("online"):
            hass.async_create_task(sync_settings(hass, entry))  # the add-on (re)started: it hears the settings again
            hass.async_create_task(mirror(hass, entry))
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
    await mirror(hass, entry)
    from datetime import timedelta
    from homeassistant.helpers.event import async_track_time_interval

    # (new cars saved and faces taught from a notification reach the page within a couple of minutes, or at once after a tap there)
    entry.async_on_unload(async_track_time_interval(hass, lambda _now: hass.async_create_task(mirror(hass, entry)), timedelta(minutes=2)))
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


def _synced(o: dict) -> dict:
    return {k: o.get(k, v) for k, v in SYNCED.items()}


async def sync_settings(hass: HomeAssistant, entry: EufyNestConfigEntry, push: bool = False) -> None:
    """All settings live in the add-on (its page and this integration change the same ones). The first time, this
    integration's own settings are handed over (an existing install keeps everything). After that the add-on's count when
    it (re)connects - a change on its page while Home Assistant was away isn't undone - and a change made here (the
    advanced form, push=True) is sent there."""
    client = entry.runtime_data.client
    o = dict(entry.options)
    try:
        got = await client.get_settings()
    except AddonError:
        return  # an older add-on or not answering: tried again when it's back
    there = dict(got.get("settings") or {})
    client.addon_settings = there
    change: dict = {}
    if not got.get("integration"):
        # never had ours: ours, with the add-on's own old options where we have nothing yet
        change = {k: o[k] if k in o else there.get(k, v) for k, v in SYNCED.items()}
    elif push:
        change = {k: o[k] for k in SYNCED if k in o and o[k] != there.get(k, SYNCED[k])}
    if change:
        try:
            await client.put_settings(change)
        except AddonError as err:
            _LOGGER.warning("EufyNest: the app didn't take the settings: %s", err)
            return
    adopt(hass, entry)


def adopt(hass: HomeAssistant, entry: EufyNestConfigEntry) -> None:
    """The add-on's settings (the one place) mirrored into this entry - only when they differ."""
    there = entry.runtime_data.client.addon_settings
    if not there:
        return
    o = dict(entry.options)
    new = {**o, **_synced({**SYNCED, **there}), "addon_settings_adopted": True}
    if new != o:
        hass.config_entries.async_update_entry(entry, options=new)


async def mirror(hass: HomeAssistant, entry: EufyNestConfigEntry) -> None:
    """What the add-on's page shows but this integration keeps: the phones, saved cars, teaching counts, the language."""
    rt = entry.runtime_data
    from homeassistant.helpers import device_registry as dr

    reg = dr.async_get(hass)
    phones = []
    for svc in sorted(s for s in (hass.services.async_services().get("notify") or {}) if s.startswith("mobile_app_")):
        name = svc.removeprefix("mobile_app_").replace("_", " ").title()
        for d in reg.devices.values():
            if d.name and svc == f"mobile_app_{_slug(d.name_by_user or d.name)}":
                name = d.name_by_user or d.name
        phones.append({"service": svc, "name": name})
    cars = [{"plate": p, **{k: c.get(k) for k in ("name", "make", "model", "colour", "year")}} for p, c in (rt.plates.saved if rt.plates else {}).items()]
    try:
        await rt.client.call("mirror", data={
            "phones": phones, "cars": cars, "taught": dict(rt.teacher.counts if rt.teacher else {}),
            "language": hass.config.language, "country": str(hass.config.country or "").upper() or None,
            "frigate": "frigate" in hass.config.components, "host": host_of(hass)})
    except AddonError:
        pass


def _slug(name: str) -> str:
    from homeassistant.util import slugify

    return slugify(name)


async def ui_action(hass: HomeAssistant, entry: EufyNestConfigEntry, d: dict) -> None:
    """A tap on the add-on's page that this integration carries out (it keeps those), answered back."""
    rt, args, act = entry.runtime_data, d.get("args") or {}, d.get("action")
    result: dict = {}
    ok, err = True, None
    try:
        if act == "teach":
            ok = await rt.teacher.teach(str(args.get("visit")), str(args.get("name")))
            err = None if ok else "not taught"
        elif act == "rename_plate":
            ok = rt.plates.rename(str(args.get("plate")), str(args.get("name"))[:60])
        elif act == "forget_plate":
            ok = rt.plates.forget(str(args.get("plate")))
        elif act == "lookup_plate":
            ok = await rt.plates.lookup(str(args.get("plate"))) is not None
        elif act == "forget_person":
            rt.teacher.forget_person(str(args.get("name")))
        elif act == "rename_person":
            c = rt.teacher.counts.pop(str(args.get("from")), None)
            if c is not None:
                rt.teacher.counts[str(args.get("to"))] = c
                rt.teacher.store.async_delay_save(lambda: {"counts": rt.teacher.counts}, 1)
        elif act == "always_live":
            from homeassistant.helpers import entity_registry as er

            eid = er.async_get(hass).async_get_entity_id("switch", DOMAIN, f"{args.get('sn')}_always_live")
            if not eid:
                raise ValueError("no such camera")
            await hass.services.async_call("switch", "turn_on" if args.get("on") else "turn_off", {"entity_id": eid}, blocking=True)
        else:
            ok, err = False, "unknown action"
    except Exception as e:  # noqa: BLE001 - the page is told, whatever it was
        ok, err = False, str(e)
    if not ok and err is None:
        err = "failed"
    try:
        await rt.client.call("ui_result", ref=d.get("ref"), ok=ok, result=result, error=err)
    except AddonError:
        pass
    await mirror(hass, entry)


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
    await sync_settings(hass, entry, push=True)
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
