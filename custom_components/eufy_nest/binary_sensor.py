"""Motion, person and ring as they happen (pushed from the HomeBase) - and whether the sun is charging."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.restore_state import RestoreEntity

from .const import EVENT_HOLD_S
from .entity import EufyNestEntity

KINDS = {"motion": BinarySensorDeviceClass.MOTION, "person": BinarySensorDeviceClass.OCCUPANCY, "ring": None,
         "car": None, "animal": None}  # car/animal: EufyNest's own detection on the clip (on when it finds one)


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    client = entry.runtime_data.client
    out: list[BinarySensorEntity] = []
    for sn, d in client.devices.items():
        if not d.get("camera"):
            continue
        out += [EufyNestEvent(entry, sn, "motion"), EufyNestEvent(entry, sn, "person"),
                EufyNestEvent(entry, sn, "car"), EufyNestEvent(entry, sn, "animal")]
        if d.get("doorbell"):
            out.append(EufyNestEvent(entry, sn, "ring"))
        if d.get("packages"):
            out.append(EufyNestPackage(entry, sn))
        if d.get("battery_powered") and "chargingStatus" in d:
            out.append(EufyNestCharging(entry, sn))
    add(out)


class EufyNestEvent(EufyNestEntity, BinarySensorEntity):
    """On when Eufy says so; off when it says it's over - or after EVENT_HOLD_S, if that message is lost."""

    def __init__(self, entry, sn: str, kind: str) -> None:
        super().__init__(entry, sn, kind)
        self.kind = kind
        self._attr_translation_key = kind
        self._attr_device_class = KINDS[kind]
        self._attr_is_on = False
        self._off = None
        self.person: str | None = None

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        return {"person": self.person} if self.kind == "person" and self.person else None

    def on_change(self, kind: str, data: dict[str, Any]) -> None:
        if kind == "detected" and self.kind in ("car", "animal"):
            if self.kind not in (data.get("labels") or []):
                return
            data = {"state": True}  # (found on the clip: on for a while, like an event)
        elif kind != "event" or data.get("kind") != self.kind:
            return
        self._attr_is_on = bool(data.get("state"))
        if self.kind == "person":
            self.person = data.get("person") or None
        if self._off:
            self._off()
            self._off = None
        if self._attr_is_on:
            self._off = async_call_later(self.hass, timedelta(seconds=EVENT_HOLD_S), self._timeout)

    @callback
    def _timeout(self, _now) -> None:
        self._off = None
        self._attr_is_on = False
        self.async_write_ha_state()


class EufyNestCharging(EufyNestEntity, BinarySensorEntity):
    _attr_translation_key = "charging"
    _attr_device_class = BinarySensorDeviceClass.BATTERY_CHARGING

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "charging")

    @property
    def is_on(self) -> bool:
        return self.data.get("chargingStatus") == 1

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"solar_panel": self.data.get("powerSource") == 1}


class EufyNestPackage(EufyNestEntity, BinarySensorEntity, RestoreEntity):
    """"Pakke ved Fordør": on from Eufy's "package delivered" (or "still there") until "package taken"."""

    _attr_translation_key = "package"
    _attr_icon = "mdi:package-variant-closed"

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "package")
        self._attr_is_on = False
        self._last: str | None = None

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (last := await self.async_get_last_state()) is not None and last.state in ("on", "off"):
            self._attr_is_on = last.state == "on"

    @property
    def available(self) -> bool:
        return self.client.online and bool(self.data)

    def on_change(self, kind: str, data: dict[str, Any]) -> None:
        if kind != "event" or not data.get("state") or data.get("kind") not in ("package_delivered", "package_stranded", "package_taken"):
            return
        self._attr_is_on = data["kind"] != "package_taken"
        self._last = data["kind"].removeprefix("package_")

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"last": self._last}  # delivered / stranded / taken
