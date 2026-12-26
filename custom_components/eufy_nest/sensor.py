"""Battery and signal per camera, and the HomeBase connection's health (the watchdog's verdict)."""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.const import PERCENTAGE, SIGNAL_STRENGTH_DECIBELS_MILLIWATT, EntityCategory, UnitOfTime
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .entity import EufyNestEntity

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
    out += [EufyNestHealth(entry, sn) for sn in client.stations]
    out += [EufyNestLastVisit(entry, sn) for sn in client.stations]
    out += [EufyNestDetectTime(entry, sn) for sn in client.stations]
    out += [EufyNestClipMethod(entry, sn) for sn in client.stations]
    add(out)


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
