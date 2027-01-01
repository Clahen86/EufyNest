"""EufyNest: Eufy cameras, doorbells and HomeBase through the EufyNest add-on."""

from __future__ import annotations

from dataclasses import dataclass
import json
import time
from pathlib import Path

import voluptuous as vol

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse, callback
from homeassistant.exceptions import ConfigEntryNotReady, ServiceValidationError
from homeassistant.helpers import config_validation as cv, issue_registry as ir
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.dispatcher import async_dispatcher_send

from .client import AddonClient, AddonError
from .const import CARD_URL, DOMAIN, SIGNAL_UPDATE, SYNCED
from .frigate import FrigateFindings, frigate_yaml, host_of
from .plates import Plates
from .teach import Teacher, actions as teach_actions, can_teach, needs_teaching, panel_uri
from .visits import FileView, Notifier

import logging
_LOGGER = logging.getLogger(__name__)
PLATFORMS = [Platform.ALARM_CONTROL_PANEL, Platform.BINARY_SENSOR, Platform.BUTTON, Platform.CAMERA, Platform.DEVICE_TRACKER, Platform.EVENT,
             Platform.NUMBER, Platform.SELECT, Platform.SENSOR, Platform.SWITCH]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


@dataclass
class Runtime:
    client: AddonClient
    unlisten: object
    notifier: Notifier | None = None
    teacher: Teacher | None = None
    plates: Plates | None = None
    frigate: FrigateFindings | None = None
    seen: dict | None = None  # the add-on's settings as last received (normalised) - what "no change" is measured against
    last_by: str | None = None  # who changed the settings last: "addon" (its page) or "integration" (the form)
    last_at: float | None = None
    post: object | None = None  # PostGuess: when the post usually comes
    persons: object | None = None  # PersonLinks: names <-> Home Assistant's people, their phones, "Brug til HA's personer"
    presence: dict | None = None  # name -> its home/away tracker (device_tracker.py)
    sync_persons: object | None = None  # () -> the people follow the trackers (or get theirs back), soon
    guests_changed: object | None = None  # async () -> a guest's tracker goes, one moved back gets it again (device_tracker.py)
    hints_sent: dict | None = None  # the phone hints the page heard last
    lines: object | None = None  # LineWatch: the boundary lines' notifications (Grænser) and the one-time suggestion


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

    async def correct_plate(call: ServiceCall) -> None:
        """A saved car's plate read wrong: kept under the right plate (merged into another saved car with that plate)."""
        for entry in hass.config_entries.async_loaded_entries(DOMAIN):
            await entry.runtime_data.plates.correct(call.data["plate"], call.data["to"], merge=True)
            await mirror(hass, entry)

    async def add_car(call: ServiceCall) -> dict:
        """A car by hand: plate and name - saved, looked up at once."""
        for entry in hass.config_entries.async_loaded_entries(DOMAIN):
            r = await entry.runtime_data.plates.add(call.data["plate"], call.data["name"])
            await mirror(hass, entry)
            return r
        return {"ok": False, "error": "not_set_up"}

    hass.services.async_register(DOMAIN, "add_car", add_car, supports_response=SupportsResponse.OPTIONAL,
                                 schema=vol.Schema({vol.Required("plate"): cv.string, vol.Required("name"): vol.All(cv.string, vol.Length(min=1, max=60))}))
    async def quick_response(call: ServiceCall) -> None:
        """Play a doorbell's quick response: camera (its entity or serial) and voice (its id or its words)."""
        from homeassistant.helpers import entity_registry as er

        cam = str(call.data["camera"])
        ent = er.async_get(hass).async_get(cam) if "." in cam else None
        sn = (ent.unique_id.split("_", 1)[0] if ent else cam)
        for entry in hass.config_entries.async_loaded_entries(DOMAIN):
            client = entry.runtime_data.client
            if sn not in client.devices:
                continue
            voice = str(call.data["voice"]).strip()
            if not voice.isdigit():
                voices = (await client.call("voices", sn=sn)).get("voices") or []
                hit = next((v for v in voices if str(v.get("name", "")).strip().lower() == voice.lower()), None)
                if not hit:
                    raise ServiceValidationError(f"No quick response called {voice!r} on this doorbell")
                voice = str(hit["id"])
            await client.call("quick_response", sn=sn, voice=int(voice))
            return
        raise ServiceValidationError("No such EufyNest doorbell")

    hass.services.async_register(DOMAIN, "quick_response", quick_response,
                                 schema=vol.Schema({vol.Required("camera"): cv.string, vol.Required("voice"): vol.Any(cv.string, int)}))
    hass.services.async_register(DOMAIN, "correct_plate", correct_plate,
                                 schema=vol.Schema({vol.Required("plate"): cv.string, vol.Required("to"): cv.string}))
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
    notifier.unknown_animal = bool(entry.options.get("animals_notify_unknown"))
    notifier.guests = set(entry.options.get("guests") or [])  # ("Mormor (gæst) ved Hoveddør")
    from .lines import LineWatch
    from .teach import panel_uri

    def _lines_page(sn: str | None) -> str | None:
        # (the add-on's page opened at the suggested line: ?eufynest_line=<camera>)
        uri = panel_uri(hass, client.slug, "x")
        return uri.replace("eufynest_visit=x", f"eufynest_line={sn or ''}") if uri else None

    linewatch = LineWatch(hass, notifier, _lines_page)
    from .patrol import PatrolWatch

    patrolwatch = PatrolWatch(hass, notifier)  # (Natpatrulje: a night round found something unusual)

    def changed(kind: str, data: dict) -> None:
        if kind == "settings" and client.addon_settings is not None:
            entry.runtime_data.last_by, entry.runtime_data.last_at = "addon", time.time()
            adopt(hass, entry)  # changed on the add-on's page: mirrored here (and never sent back)
        if kind == "ui_action":
            hass.async_create_task(ui_action(hass, entry, data))
            return
        if kind == "boundary_suggest":
            linewatch.suggest(client, data.get("suggest"))
        if kind == "patrol_alert":
            patrolwatch.alert(client, data.get("alert"))
        if kind == "online" and data.get("online"):
            linewatch.suggest(client, getattr(client, "boundary_suggest", None))  # (one waiting since before: told now)
            hass.async_create_task(sync_settings(hass, entry))  # the add-on (re)started: it hears the settings again
            hass.async_create_task(mirror(hass, entry))
            _faces_issue(hass, entry)
            hass.async_create_task(send_faces(entry))  # the add-on (re)started: it hears the face settings again
            hass.async_create_task(send_plates(entry))
        if kind == "health":
            _health_issue(hass, entry, client)
        if kind == "auth" and client.auth:
            entry.async_start_reauth(hass)  # Eufy asks for a code again (2FA or captcha): one form, not YAML
        if kind == "event" and data.get("state") and data.get("kind") == "package_stranded":
            name = (client.devices.get(data.get("sn")) or {}).get("name") or ""
            notifier.stranded(name, data.get("sn"))  # (one reminder, never at night)
        if kind == "event" and data.get("state") and data.get("kind") == "package_taken":
            notifier.package_gone(data.get("sn"))
        if kind == "visit" and data.get("visit"):
            visit_seen(frigate.apply(data["visit"]))  # (with what Frigate already said about it, when that's on)
            return
        async_dispatcher_send(hass, SIGNAL_UPDATE.format(entry.entry_id), kind, data)

    def visit_seen(visit: dict) -> None:
        client.visits[visit["id"]] = visit
        plates.visit(visit)
        rt = getattr(entry, "runtime_data", None)
        if rt and rt.post and rt.post.observe(visit):
            hass.async_create_task(mirror(hass, entry))  # (the page's "Posten kommer nok …")
        notifier.visit(client, visit)
        linewatch.visit(client, visit)  # (Grænser: an alert/kids line crossed, a car over a car line)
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
        g = set(o.get("guests") or [])  # (those who live here first on the buttons)
        names = sorted(teacher.household(), key=lambda n: n in g)
        return teach_actions(visit, names, teacher.counts, hass.config.language, panel_uri(hass, client.slug, visit["id"]))

    notifier.actions_for = buttons

    async def quick(visit: dict) -> list:
        """A ring's buttons: the doorbell's own quick responses (none for a doorbell without them)."""
        from .visits import quick_actions

        bell = next((c.get("sn") for c in reversed(visit.get("cameras") or []) if (client.devices.get(c.get("sn")) or {}).get("doorbell")), None)
        if not bell:
            return []
        try:
            voices = (await client.call("voices", sn=bell)).get("voices") or []
        except AddonError:
            return []
        return quick_actions(voices, (entry.options.get("quick_responses") or {}).get(bell), bell, hass.config.language)

    notifier.quick_for = quick

    async def quick_pressed(event) -> None:
        """A quick-response button on the phone: the doorbell says it."""
        from .visits import QUICK

        action = str(event.data.get("action") or "")
        if not action.startswith(f"{QUICK}|"):
            return
        try:
            _, sn, voice = action.split("|", 2)
            await client.call("quick_response", sn=sn, voice=int(voice))
        except (ValueError, AddonError) as err:
            _LOGGER.warning("EufyNest: the quick response couldn't be played: %s", err)

    entry.async_on_unload(hass.bus.async_listen("mobile_app_notification_action", quick_pressed))

    async def line_pressed(event) -> None:
        """The suggested line's buttons on the phone: "Brug den" / "Nej tak"."""
        await linewatch.pressed(client, str(event.data.get("action") or ""))

    entry.async_on_unload(hass.bus.async_listen("mobile_app_notification_action", line_pressed))
    plates = Plates(hass, entry)
    await plates.load()

    async def _lookup_old() -> None:
        # cars looked up before 0.17.0 (only make/model/colour/year): once more for the rest, then the page hears it
        if await plates.lookup_old():
            await mirror(hass, entry)

    entry.async_create_background_task(hass, _lookup_old(), "eufy_nest_lookup_old")
    frigate = FrigateFindings(hass, entry)
    frigate.on_change = lambda v: visit_seen(v)
    client.plates = plates  # (the visit's cars as shown: saved names only)
    from .post import PostGuess

    post = PostGuess(hass, entry)
    await post.load()
    for v in list(client.visits.values()):
        post.observe(v)  # (the add-on's last visits, at a start)
    entry.runtime_data = Runtime(client, client.listen(changed), notifier, teacher, plates, frigate)
    entry.runtime_data.post = post
    entry.runtime_data.lines = linewatch
    linewatch.suggest(client, getattr(client, "boundary_suggest", None))  # (waiting at the start: one notification)
    from .persons import PersonLinks

    entry.runtime_data.persons = PersonLinks(hass, entry)
    await entry.runtime_data.persons.load()
    # Assist: "Hvem var ved døren i dag?" … (its sentences once the conversation integration is there)
    from .assist import register as assist_register

    if "conversation" in hass.config.components:
        assist_register(hass)
    else:
        from homeassistant.const import EVENT_COMPONENT_LOADED

        @callback
        def _loaded(event) -> None:
            if event.data.get("component") == "conversation":
                assist_register(hass)

        entry.async_on_unload(hass.bus.async_listen(EVENT_COMPONENT_LOADED, _loaded))
    teacher.listen()
    plates.listen()
    # "Det var forkert": a correction button where EufyNest was sure (fix.py) - in the room the teach buttons leave
    from .fix import Fixer, visit_actions as fix_actions

    notifier.fix_for = lambda visit, room: fix_actions(visit, hass.config.language, room)
    Fixer(hass, entry, notifier, linewatch, plates, patrolwatch).listen()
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
    async def _mirror_tick(_now) -> None:
        # a coroutine function: Home Assistant runs it in its event loop (a plain lambda ran in a worker thread and
        # called async_create_task from there - Home Assistant warned about it)
        await mirror(hass, entry)

    entry.async_on_unload(async_track_time_interval(hass, _mirror_tick, timedelta(minutes=2)))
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


def normalise(d: dict) -> dict:
    """The synced settings in one shape, the same as the add-on keeps them: types of the defaults, the household's names
    trimmed and once each - so "0.85" and 0.85, or ["Anna "] and ["Anna"], are never taken for a change."""
    out: dict = {}
    for k, default in SYNCED.items():
        v = d.get(k, default)
        try:
            if isinstance(default, bool):
                v = bool(v)
            elif isinstance(default, int):
                v = int(round(float(v)))
            elif isinstance(default, float):
                v = round(float(v), 4)
            elif isinstance(default, list):
                v = list(v or [])
                if k in ("household", "guests"):
                    v = list(dict.fromkeys(str(n).strip() for n in v if str(n).strip()))
            elif isinstance(default, dict):
                v = dict(v or {})
            else:
                v = str(v or "")
        except (TypeError, ValueError):
            v = default
        out[k] = v
    return out


async def sync_settings(hass: HomeAssistant, entry: EufyNestConfigEntry, push: bool = False) -> None:
    """All settings live in the add-on (its page and this integration change the same ones).

    At a (re)connect the add-on's are read: the first time ever, this integration's own are handed over (an existing install
    keeps everything); after that the add-on's count - a change on its page while Home Assistant was away isn't undone.
    A change made here (push=True: the advanced form) is sent - only the keys that differ from what the add-on last said,
    normalised the same way on both sides; a value just received from the add-on is never sent back (no ping-pong)."""
    rt = entry.runtime_data
    client = rt.client
    if push:
        if rt.seen is None:
            return  # nothing heard from the add-on yet: the next connect sorts it out
        mine = normalise(_synced(entry.options))
        change = {k: v for k, v in mine.items() if rt.seen.get(k) != v}
        if not change:
            return  # (an echo of what the add-on said, or nothing that matters)
        try:
            body = await client.put_settings(change)
        except AddonError as err:
            _LOGGER.warning("EufyNest: the app didn't take the settings: %s", err)
            return
        rt.last_by, rt.last_at = "integration", time.time()
        _received(hass, entry, body.get("settings") or {**rt.seen, **change})
        return
    try:
        got = await client.get_settings()
    except AddonError:
        return  # an older add-on or not answering: tried again when it's back
    there = dict(got.get("settings") or {})
    if not got.get("integration"):
        # never had ours: ours, with the add-on's own old options where we have nothing yet
        o = dict(entry.options)
        change = normalise({k: o[k] if k in o else there.get(k, v) for k, v in SYNCED.items()})
        try:
            body = await client.put_settings(change)
            there = body.get("settings") or {**there, **change}
        except AddonError as err:
            _LOGGER.warning("EufyNest: the app didn't take the settings: %s", err)
            return
    _received(hass, entry, there)


def _received(hass: HomeAssistant, entry: EufyNestConfigEntry, there: dict) -> None:
    """The add-on's settings, as it says them: remembered, and mirrored into this entry when they differ."""
    rt = entry.runtime_data
    rt.client.addon_settings = dict(there)
    rt.seen = normalise({**SYNCED, **there})
    adopt(hass, entry)


def adopt(hass: HomeAssistant, entry: EufyNestConfigEntry) -> None:
    """The add-on's settings (the one place) mirrored into this entry - only when they differ."""
    rt = entry.runtime_data
    there = rt.client.addon_settings
    if not there:
        return
    if rt.seen is None or rt.client.addon_settings is not None:
        rt.seen = normalise({**SYNCED, **there})
    o = dict(entry.options)
    new = {**o, **rt.seen, "addon_settings_adopted": True}
    if normalise(_synced(o)) != rt.seen or not o.get("addon_settings_adopted"):
        hass.config_entries.async_update_entry(entry, options=new)


async def mirror(hass: HomeAssistant, entry: EufyNestConfigEntry) -> None:
    """What the add-on's page shows but this integration keeps: the phones, saved cars, teaching counts, the language."""
    rt = entry.runtime_data
    from homeassistant.helpers import device_registry as dr

    reg = dr.async_get(hass)
    phones = []
    for svc in sorted(s for s in (hass.services.async_services().get("notify") or {}) if s.startswith("mobile_app_")):
        name = svc.removeprefix("mobile_app_").replace("_", " ").title()
        for d in (x if not isinstance(x, str) else reg.async_get(x) for x in reg.devices):  # (iterating gives entries from HA 2026.x; ids before)
            if d and d.name and svc == f"mobile_app_{_slug(d.name_by_user or d.name)}":
                name = d.name_by_user or d.name
        phones.append({"service": svc, "name": name})
    from .plates import CAR_FIELDS, next_inspection

    country = str(hass.config.country or "").upper()
    # every field the lookup gave (never the VIN), and when the next inspection is
    cars = [{"plate": p, "name": c.get("name"), "aliases": c.get("aliases"), **{k: c.get(k) for k in CAR_FIELDS},
             "drives": [{k: d.get(k) for k in ("names", "maybe", "at")} for d in c.get("drives") or []],
             "next_inspection": next_inspection(c, country)} for p, c in (rt.plates.saved if rt.plates else {}).items()]
    # who is home, camera and phone together (the presence trackers): for the People cards on the app's page
    presence = {}
    for st in hass.states.async_all("device_tracker"):
        who = st.attributes.get("person")
        if who and "(EufyNest)" in str(st.attributes.get("friendly_name") or ""):
            presence[who] = {"home": st.state == "home" if st.state in ("home", "not_home") else None,
                             "when": st.attributes.get("when"), "camera": st.attributes.get("last_seen"),
                             "source": st.attributes.get("source"), "since": st.attributes.get("last_change"),
                             "camera_state": st.attributes.get("camera_state"), "phone_state": st.attributes.get("phone_state"),
                             "changes": list(st.attributes.get("changes") or [])[-20:]}
    from .device_tracker import phone_hints

    hints = phone_hints(hass, entry)  # ("Telefonen kom lige hjem": a visit's "sandsynligvis" name)
    rt.hints_sent = hints
    try:
        await rt.client.call("mirror", data={
            "post": rt.post.text(hass.config.language) if rt.post else None,
            "phones": phones, "cars": cars, "taught": dict(rt.teacher.counts if rt.teacher else {}), "presence": presence,
            "phone_hints": hints,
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
            ok = await rt.teacher.teach(str(args.get("visit")), str(args.get("name")), new=bool(args.get("new")), face=args.get("face"))
            err = None if ok else (rt.teacher.last_error or "failed")
            result = {"named": rt.teacher.last_error == "named_only"} if ok else {}
        elif act == "correct_plate":
            # a saved car's plate read wrong: kept under the right one (a merge only when the page asked for it)
            result = await rt.plates.correct(str(args.get("plate")), str(args.get("to")), merge=bool(args.get("merge")))
        elif act == "add_car":
            # Cars -> "Add car": a plate and a name typed in - saved and looked up at once (why, in result.reason)
            result = await rt.plates.add(str(args.get("plate") or ""), str(args.get("name") or ""))
            ok = bool(result.get("ok"))
            err = None if ok else result.get("error")
        elif act == "plate_alias":
            ok = rt.plates.add_alias(str(args.get("plate")), str(args.get("alias")))
        elif act == "rename_plate":
            ok = rt.plates.rename(str(args.get("plate")), str(args.get("name"))[:60])
        elif act == "forget_plate":
            ok = rt.plates.forget(str(args.get("plate")))
        elif act == "lookup_plate":
            car = await rt.plates.lookup(str(args.get("plate")))
            ok = car is not None
            if ok:
                # why: shown on the page ("Fundet: …", "Ingen nøgle …", "Forkert nøgle" …)
                result = {"reason": rt.plates.last_reason, "plate": args.get("plate"),
                          **{k: car.get(k) for k in ("colour", "make", "model", "year")}}
        elif act == "test_plate_key":
            # the car-lookup key typed on the app's page: tested with the country's lookup (never logged)
            from .plates import LOOKUPS, key_works

            country = str(hass.config.country or "").upper()
            keyname = LOOKUPS.get(country, (None, None))[1]
            key = str(args.get("key") or "").strip()
            ok = bool(keyname and key) and await key_works(hass, country, key)
            result = {"ok": ok, "keyname": keyname}
            if ok and rt.plates:
                hass.async_create_task(rt.plates.lookup_missing(key))  # (cars saved before the key: looked up now)
            ok = True  # (the answer is in result; the call itself went fine)
        elif act == "corrected":
            # a wrong name undone on the page (and maybe the right one taught): the teaching counts follow
            rt.teacher.recount(args.get("from"), args.get("to"))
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
    if not all(sn in client.face_cameras for sn in cams):
        # not every camera's switch is known yet: nothing sent - the add-on keeps the settings it had (0.14.1 sent "off"
        # here at each start, and the add-on skipped faces as "off for this camera" until the entry was reloaded)
        return
    try:
        await client.call("set_faces", enabled=bool(o.get("faces")), url=o.get("compreface_url") or None, key=o.get("compreface_key") or None,
                          threshold=float(o.get("face_threshold") or 0.85), cameras=dict(client.face_cameras),
                          engines=o.get("face_engines") or None, builtin_threshold=float(o.get("builtin_threshold") or 0.4))
    except AddonError:
        pass  # told again when the add-on is back


async def _options_changed(hass: HomeAssistant, entry: EufyNestConfigEntry) -> None:
    await sync_settings(hass, entry, push=True)
    _faces_issue(hass, entry)
    await send_faces(entry)
    await send_plates(entry)
    entry.runtime_data.notifier.skip_known = bool(entry.options.get("notify_skip_known"))
    entry.runtime_data.notifier.unknown_animal = bool(entry.options.get("animals_notify_unknown"))
    entry.runtime_data.notifier.guests = set(entry.options.get("guests") or [])
    if entry.runtime_data.guests_changed:
        await entry.runtime_data.guests_changed()  # (moved between "Bor her" and "Gæster": the tracker goes or comes back)
    if entry.runtime_data.sync_persons:
        entry.runtime_data.sync_persons()  # ("Brug til HA's personer" on or off: the people follow, or get theirs back)
    entry.runtime_data.notifier.targets = [t.removeprefix("notify.") for t in entry.options.get("notify") or []]
    if entry.options.get("notify_on"):
        entry.runtime_data.notifier.on_kinds = list(entry.options["notify_on"])


async def async_remove_entry(hass: HomeAssistant, entry: EufyNestConfigEntry) -> None:
    """The integration removed: every person EufyNest took over gets their own trackers back."""
    from .persons import PersonLinks

    links = PersonLinks(hass, entry)
    await links.load()
    if links.originals:
        await links.restore()
    await links.store.async_remove()


async def async_unload_entry(hass: HomeAssistant, entry: EufyNestConfigEntry) -> bool:
    ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if ok:
        entry.runtime_data.notifier.stop()
        entry.runtime_data.unlisten()
        await entry.runtime_data.client.close()
    return ok
