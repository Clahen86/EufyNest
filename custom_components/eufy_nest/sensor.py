"""Battery and signal per camera, and the HomeBase connection's health (the watchdog's verdict)."""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.const import PERCENTAGE, SIGNAL_STRENGTH_DECIBELS_MILLIWATT, EntityCategory, UnitOfTime
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.util import dt as dt_util

from .entity import EufyNestEntity
from .props import PROPS, PropMixin, found, label, unit as prop_unit

SIGNAL = {0: "none", 1: "weak", 2: "normal", 3: "strong", 4: "full"}


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    client = entry.runtime_data.client
    out: list[SensorEntity] = []
    for sn, d in client.devices.items():
        if d.get("battery_powered") and "battery" in d:
            out.append(EufyNestBattery(entry, sn))
        if "wifiSignalLevel" in d:
            out.append(EufyNestSignal(entry, sn))
        if "wifiRssi" in d:
            out.append(EufyNestRssi(entry, sn))
    # Eufy's own settings and details the model has (props.py), and each camera's last event
    out += [EufyNestPropSensor(entry, sn, name, station, meta) for sn, name, station, meta in found(client, "sensor")]
    out += [EufyNestLastEvent(entry, sn) for sn, d in client.devices.items() if d.get("camera")]
    # the house's latest visit and the last 10, for the EufyNest card (and Dash Pilot): sensor.eufynest_last_visit / _visits
    out += [EufyNestLatest(entry), EufyNestVisits(entry), EufyNestPost(entry), EufyNestDriver(entry)]
    out += [EufyNestHealth(entry, sn) for sn in client.stations]
    out += [EufyNestLastVisit(entry, sn) for sn in client.stations]
    out += [EufyNestDetectTime(entry, sn) for sn in client.stations]
    out += [EufyNestClipMethod(entry, sn) for sn in client.stations]
    # Grænser: one sensor per count line (today's crossings, in and out) - a line made later gets its own at once
    made: set[str] = set()

    def lines_now() -> list[SensorEntity]:
        new = [EufyNestLineCount(entry, i) for i, x in (getattr(client, "lines", None) or {}).items() if x.get("kind") == "count" and i not in made]
        made.update(e.line_id for e in new)
        return new

    out += lines_now()
    add(out)
    from homeassistant.helpers.dispatcher import async_dispatcher_connect

    from .const import SIGNAL_UPDATE

    @callback
    def _more(kind: str, _data: dict) -> None:
        if kind in ("boundary_lines", "online") and (new := lines_now()):
            add(new)

    entry.async_on_unload(async_dispatcher_connect(hass, SIGNAL_UPDATE.format(entry.entry_id), _more))


class EufyNestBattery(EufyNestEntity, SensorEntity):
    _attr_device_class = SensorDeviceClass.BATTERY
    _attr_native_unit_of_measurement = PERCENTAGE
    _attr_state_class = SensorStateClass.MEASUREMENT

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "battery")

    @property
    def available(self) -> bool:
        return self.client.online and bool(self.data)  # also when the camera is offline for a low battery: that's when it matters

    @property
    def native_value(self) -> int | None:
        return self.data.get("battery")

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"offline_low_battery": self.data.get("state") == 3, "temperature": self.data.get("batteryTemperature")}


class EufyNestSignal(EufyNestEntity, SensorEntity):
    _attr_translation_key = "signal"
    _attr_device_class = SensorDeviceClass.ENUM
    _attr_options = list(SIGNAL.values())
    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "signal")

    @property
    def native_value(self) -> str | None:
        return SIGNAL.get(self.data.get("wifiSignalLevel"))


class EufyNestRssi(EufyNestEntity, SensorEntity):
    _attr_translation_key = "rssi"
    _attr_device_class = SensorDeviceClass.SIGNAL_STRENGTH
    _attr_native_unit_of_measurement = SIGNAL_STRENGTH_DECIBELS_MILLIWATT
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_entity_registry_enabled_default = False

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "rssi")

    @property
    def native_value(self) -> int | None:
        return self.data.get("wifiRssi")


class EufyNestHealth(EufyNestEntity, SensorEntity):
    """ok / recovering / down - and "no_addon" when the add-on itself can't be reached."""

    _attr_translation_key = "connection"
    _attr_device_class = SensorDeviceClass.ENUM
    _attr_options = ["ok", "recovering", "down", "login", "no_addon"]
    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "connection", station=True)

    @property
    def available(self) -> bool:
        return True  # it is the one that tells when the rest isn't

    @property
    def native_value(self) -> str:
        if not self.client.online:
            return "no_addon"
        if self.client.auth:
            return "login"
        return (self.client.health.get(self.sn) or {}).get("state") or "ok"

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        h = self.client.health.get(self.sn) or {}
        return {"problem": h.get("problem"), "since": h.get("since"), "last_answer": h.get("last_answer"),
                "attempts": h.get("tries"), "addon_version": self.client.version,
                # what the add-on can do now (its options): clips, detection, the built-in face engine, plates, RTSP
                "addon_capabilities": dict(self.client.capabilities), "addon_features": dict(self.client.features)}


class EufyNestLastVisit(EufyNestEntity, SensorEntity):
    """When the last visit began - with its cameras in order, whether it rang, and its picture and clips."""

    _attr_translation_key = "last_visit"
    _attr_device_class = SensorDeviceClass.TIMESTAMP

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "last_visit", station=True)

    @property
    def available(self) -> bool:
        return self.client.online

    def _last(self) -> dict[str, Any] | None:
        vs = list(self.client.visits.values())
        return max(vs, key=lambda v: v.get("start") or 0) if vs else None

    @property
    def native_value(self):
        from datetime import UTC, datetime

        v = self._last()
        return datetime.fromtimestamp(v["start"] / 1000, UTC) if v and v.get("start") else None

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        from .visits import summary

        v = self._last()
        return summary(self.hass, self.client, v) if v else None


class EufyNestDetectTime(EufyNestEntity, SensorEntity):
    """Genkendelse tid / Detection time: how long the last clip took - with its time per frame and how often it was skipped."""

    _attr_translation_key = "detect_time"
    _attr_device_class = SensorDeviceClass.DURATION
    _attr_native_unit_of_measurement = UnitOfTime.MILLISECONDS
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "detect_time", station=True)

    @property
    def available(self) -> bool:
        return self.client.online and self.client.detect is not None  # (detection off: unavailable)

    @callback
    def _changed(self, kind: str, data: dict[str, Any]) -> None:
        if kind == "detected":
            self.async_write_ha_state()
            return
        super()._changed(kind, data)

    @property
    def native_value(self) -> int | None:
        return (self.client.detect or {}).get("last_ms")

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        d = self.client.detect or {}
        return {k: d.get(k) for k in ("avg_ms", "per_frame_ms", "clips", "frames", "skipped", "last_skip")} if d else None


class EufyNestClipMethod(EufyNestEntity, SensorEntity):
    """Klip-metode / Clip method: how this station's clips are found - its database (HomeBase 3), Eufy's event list
    (HomeBase 1/2, a camera without a HomeBase) or none yet. For testers to report."""

    _attr_translation_key = "clip_method"
    _attr_device_class = SensorDeviceClass.ENUM
    _attr_options = ["database", "events", "none"]
    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "clip_method", station=True)

    @callback
    def _changed(self, kind: str, data: dict[str, Any]) -> None:
        if kind == "clip":
            self.async_write_ha_state()
            return
        super()._changed(kind, data)

    @property
    def native_value(self) -> str:
        m = self.client.clip_methods.get(self.sn)
        return m if m in ("database", "events") else "none"


class EufyNestPropSensor(PropMixin, EufyNestEntity, SensorEntity):
    """A read-only Eufy property: Eufy's recognised person, battery temperature, charging, days since charging …"""

    def __init__(self, entry, sn: str, name: str, station: bool, meta: dict) -> None:
        super().__init__(entry, sn, f"prop_{name}", station)
        self._setup(name, meta)
        extra = PROPS[name][3]
        if extra.get("device_class") == "temperature":
            self._attr_device_class = SensorDeviceClass.TEMPERATURE
            self._attr_state_class = SensorStateClass.MEASUREMENT
        unit = prop_unit(meta, name)
        if unit == "d":
            self._attr_native_unit_of_measurement = UnitOfTime.DAYS
        elif unit and not meta.get("states"):
            self._attr_native_unit_of_measurement = unit

    @property
    def available(self) -> bool:
        return self.client.online and bool(self.data)  # (a setting: also while the camera sleeps or is offline)

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        if self.prop != "personName":
            return None
        # everyone named on this camera's latest visit (several people: all of them)
        visits = sorted((v for v in self.client.visits.values() if any(c.get("sn") == self.sn for c in v.get("cameras") or [])),
                        key=lambda v: v.get("start") or 0)
        last = visits[-1] if visits else {}
        return {"visit_names": [p["name"] for p in last.get("people") or [] if p.get("name") and not p.get("maybe")]}

    @property
    def native_value(self) -> Any:
        v = label(self.meta, self.raw)
        if self.prop == "personName":
            # Eufy's last recognised name; "Unknown" / nothing: unknown
            return None if not v or str(v).strip().lower() in ("unknown", "ukendt", "stranger") else str(v)
        return v


class EufyNestLastEvent(EufyNestEntity, SensorEntity):
    """When the camera last saw something, and what (motion, person, ring, pet, vehicle)."""

    _attr_translation_key = "last_event"
    _attr_device_class = SensorDeviceClass.TIMESTAMP

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "last_event")
        self._at = None
        self._kind = None

    @property
    def available(self) -> bool:
        return self.client.online and bool(self.data)

    def on_change(self, kind: str, data: dict[str, Any]) -> None:
        if kind == "event" and data.get("state") and data.get("sn") == self.sn:
            from homeassistant.util import dt as dt_util

            self._at = dt_util.utc_from_timestamp((data.get("at") or 0) / 1000) if data.get("at") else dt_util.utcnow()
            self._kind = data.get("kind")

    @property
    def native_value(self):
        return self._at

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"kind": self._kind}


def visit_card(hass: HomeAssistant, entry, visit: dict[str, Any]) -> dict[str, Any]:
    """One visit as the card needs it - only HA-loadable (signed) links, never an unknown plate."""
    from .teach import panel_uri
    from .visits import signed, summary, visit_path

    client = entry.runtime_data.client
    info = summary(hass, client, visit)
    people = visit.get("people") or []
    names = list(dict.fromkeys(p["name"] for p in people if p.get("name") and not p.get("maybe")))
    labels = set(visit.get("labels") or [])
    vk = visit.get("kinds") or []
    kinds = [k for k, yes in (("person", "person" in labels or "person" in vk), ("car", "car" in labels), ("animal", "animal" in labels),
                              ("package", any(x.startswith("package_") for x in vk)), ("rang", bool(visit.get("rang")))) if yes]
    face_names = visit.get("face_names") or []
    return {
        "visit_id": visit["id"], "start": visit.get("start"), "names": names, "unknown": sum(1 for p in people if not p.get("name")),
        "maybe": [p["name"] for p in people if p.get("name") and p.get("maybe")],
        "cameras": [c.get("name") or c.get("sn") for c in visit.get("cameras") or []], "kinds": kinds,
        "cars": [c["name"] for c in info.get("cars") or [] if c.get("name")],  # (saved cars only - an unknown plate never)
        "picture": signed(hass, info["picture"]) if info.get("picture") else None,
        # which face got which name: a small picture each (the add-on's face, through this integration's own view)
        "faces": {n: signed(hass, visit_path("face", f"{visit['id']}_{face_names.index(n)}")) for n in names if n in face_names},
        "open_url": panel_uri(hass, getattr(client, "slug", None), visit["id"]),
    }


class _HouseSensor(SensorEntity):
    """A sensor of the whole house (no camera's): updated on every new or changed visit."""

    _attr_should_poll = False
    _attr_has_entity_name = False

    def __init__(self, entry) -> None:
        self.entry = entry
        self.client = entry.runtime_data.client

    async def async_added_to_hass(self) -> None:
        from homeassistant.helpers.dispatcher import async_dispatcher_connect

        from .const import SIGNAL_UPDATE

        self.async_on_remove(async_dispatcher_connect(self.hass, SIGNAL_UPDATE.format(self.entry.entry_id), self._changed))

    @callback
    def _changed(self, kind: str, data: dict[str, Any]) -> None:
        if kind in ("visit", "online"):
            self.async_write_ha_state()

    @property
    def available(self) -> bool:
        return self.client.online

    def _visits(self) -> list[dict[str, Any]]:
        return sorted(self.client.visits.values(), key=lambda v: v.get("start") or 0, reverse=True)


class EufyNestLatest(_HouseSensor):
    """sensor.eufynest_last_visit: the house's latest visit - when (its state), who, where, a picture and the page's link."""

    _attr_device_class = SensorDeviceClass.TIMESTAMP
    _attr_icon = "mdi:doorbell-video"
    _attr_name = "EufyNest last visit"

    def __init__(self, entry) -> None:
        super().__init__(entry)
        self._attr_unique_id = f"{entry.entry_id}_eufynest_last_visit"
        self.entity_id = "sensor.eufynest_last_visit"

    @property
    def native_value(self):
        from homeassistant.util import dt as dt_util

        v = next(iter(self._visits()), None)
        return dt_util.utc_from_timestamp(v["start"] / 1000) if v and v.get("start") else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        v = next(iter(self._visits()), None)
        if not v:
            return {}
        a = visit_card(self.hass, self.entry, v)
        a.pop("start", None)
        return a


class EufyNestVisits(_HouseSensor):
    """sensor.eufynest_visits: the last 10 visits (attribute "visits") and who is home with their face (attribute "home")."""

    _attr_icon = "mdi:history"
    _attr_name = "EufyNest visits"

    def __init__(self, entry) -> None:
        super().__init__(entry)
        self._attr_unique_id = f"{entry.entry_id}_eufynest_visits"
        self.entity_id = "sensor.eufynest_visits"

    @property
    def native_value(self) -> int:
        return len(self.client.visits)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        from .visits import signed, visit_path

        home = []
        for st in self.hass.states.async_all("device_tracker"):
            who = st.attributes.get("person")
            if who and "(EufyNest)" in str(st.attributes.get("friendly_name") or "") and st.state == "home":
                from urllib.parse import quote

                home.append({"name": who, "picture": signed(self.hass, visit_path("person", quote(who, safe="")))})
        return {"visits": [visit_card(self.hass, self.entry, v) for v in self._visits()[:10]], "home": home}


class EufyNestPost(_HouseSensor):
    """sensor.eufynest_post_expected: when the post usually comes ("11-12"), learnt from the visits - unknown before 5 of them."""

    _attr_icon = "mdi:mailbox"
    _attr_name = "EufyNest post expected"

    def __init__(self, entry) -> None:
        super().__init__(entry)
        self._attr_unique_id = f"{entry.entry_id}_eufynest_post_expected"
        self.entity_id = "sensor.eufynest_post_expected"

    def _post(self):
        rt = getattr(self.entry, "runtime_data", None)
        return getattr(rt, "post", None)

    @property
    def native_value(self) -> str | None:
        p = self._post()
        e = p.expected() if p else None
        return f"{e['from']:02d}-{e['to']:02d}" if e else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        p = self._post()
        if not p:
            return {}
        e = p.expected() or {}
        came = p.came_today()
        return {"from_hour": e.get("from"), "to_hour": e.get("to"), "observations": len(p.obs), "by_weekday": e.get("by_weekday"),
                "came_today": came.isoformat() if came else None, "text": p.text(self.hass.config.language)}


class EufyNestDriver(_HouseSensor):
    """sensor.eufynest_last_driver: who last drove a saved car away ("Bo"), which car and when - and the last per car."""

    _attr_icon = "mdi:car-key"
    _attr_name = "EufyNest last driver"

    def __init__(self, entry) -> None:
        super().__init__(entry)
        self._attr_unique_id = f"{entry.entry_id}_eufynest_last_driver"
        self.entity_id = "sensor.eufynest_last_driver"

    def _last(self) -> list[tuple[str, dict]]:
        rt = getattr(self.entry, "runtime_data", None)
        cars = (rt.plates.saved if rt and rt.plates else {}).values()
        return sorted(((c.get("name"), c["last_driver"]) for c in cars if c.get("last_driver")), key=lambda x: x[1].get("at") or "", reverse=True)

    @property
    def native_value(self) -> str | None:
        last = self._last()
        return " & ".join(last[0][1]["names"]) if last else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        last = self._last()
        if not last:
            return {}
        car, d = last[0]
        # (car names only - never a plate)
        rt = getattr(self.entry, "runtime_data", None)
        saved = {c.get("name"): c for c in (rt.plates.saved if rt and rt.plates else {}).values()}
        # (a car line, Grænser: when each car last drove out and came home)
        moves = lambda n: {k: saved[n][k] for k in ("out_at", "home_at") if saved.get(n, {}).get(k)}  # noqa: E731
        return {"car": car, "at": d.get("at"), "probably": d.get("maybe"),
                "cars": {n: {"driver": " & ".join(x["names"]), "at": x.get("at"), "probably": x.get("maybe"), **moves(n)} for n, x in last}}


class EufyNestLineCount(_HouseSensor):
    """A count line (Grænser, drawn on the add-on's page): how many crossed it today - in and out as attributes. From local
    midnight: the add-on's count is of its day; a count of yesterday shows 0 until someone crosses."""

    _attr_icon = "mdi:counter"
    _attr_state_class = SensorStateClass.TOTAL_INCREASING

    def __init__(self, entry, line_id: str) -> None:
        super().__init__(entry)
        self.line_id = line_id
        self._attr_unique_id = f"{entry.entry_id}_line_{line_id}"

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        from homeassistant.helpers.event import async_track_time_change

        # (midnight: today's count starts at 0 even when nobody crosses)
        self.async_on_remove(async_track_time_change(self.hass, lambda _now: self.async_write_ha_state(), hour=0, minute=0, second=5))

    @callback
    def _changed(self, kind: str, data: dict[str, Any]) -> None:
        if kind in ("boundary_lines", "online"):
            self.async_write_ha_state()

    @property
    def _line(self) -> dict[str, Any] | None:
        return (getattr(self.client, "lines", None) or {}).get(self.line_id)

    @property
    def name(self) -> str:
        from .lines import line_name

        line = self._line or {}
        return f"EufyNest {line_name({**line, 'kind': 'count'}, self.hass.config.language if self.hass else None, self.client.devices)}"

    @property
    def available(self) -> bool:
        return self.client.online and self._line is not None

    def _today(self) -> dict[str, Any]:
        c = (self._line or {}).get("count") or {}
        if c.get("day") != dt_util.now().date().isoformat():
            return {"in": 0, "out": 0}
        return c

    @property
    def native_value(self) -> int:
        c = self._today()
        return int(c.get("in") or 0) + int(c.get("out") or 0)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        c, line = self._today(), self._line or {}
        cam = (self.client.devices.get(line.get("sn")) or {}).get("name")
        last = c.get("last") or None
        return {"in": int(c.get("in") or 0), "out": int(c.get("out") or 0), "camera": cam, "enabled": bool(line.get("enabled", True)),
                "last_direction": last.get("dir") if last else None,
                "last_at": dt_util.utc_from_timestamp(last["at"] / 1000).isoformat(timespec="seconds") if last and last.get("at") else None}
