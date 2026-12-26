"""Besøg / Visit: an event entity on the HomeBase - started, rang, clip, ended - for automations."""

from __future__ import annotations

from typing import Any

from homeassistant.components.event import EventEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .entity import EufyNestEntity
from .visits import summary


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    client = entry.runtime_data.client
    add(EufyNestVisitEvent(entry, sn) for sn in client.stations)


class EufyNestVisitEvent(EufyNestEntity, EventEntity):
    """Fires once per step of a visit: "started" (first camera), "rang", "clip" (one fetched), "ended"."""

    _attr_translation_key = "visit"
    _attr_event_types = ["started", "rang", "clip", "ended"]

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "visit", station=True)
        self._seen: dict[str, dict[str, Any]] = {}

    @property
    def available(self) -> bool:
        return self.client.online

    def _mine(self, visit: dict[str, Any]) -> bool:
        """A visit belongs to the HomeBase of its first camera (one HomeBase: all of them)."""
        if len(self.client.stations) <= 1:
            return True
        first = (visit.get("cameras") or [{}])[0].get("sn")
        return (self.client.devices.get(first) or {}).get("stationSerialNumber") == self.sn

    @callback
    def _changed(self, kind: str, data: dict[str, Any]) -> None:
        if kind != "visit":
            super()._changed(kind, data)  # (online, health …: availability as for the rest)
            return
        if not data.get("visit") or not self._mine(data["visit"]):
            return
        v = data["visit"]
        was = self._seen.get(v["id"])
        info = summary(self.hass, self.client, v)
        fired = []
        if was is None:
            fired.append("started")
        if v.get("rang") and not (was or {}).get("rang"):
            fired.append("rang")
        if len(v.get("clips") or []) > len((was or {}).get("clips") or []):
            fired.append("clip")
        if not v.get("open") and (was is None or was.get("open")):
            fired.append("ended")
        self._seen[v["id"]] = {"rang": v.get("rang"), "clips": list(v.get("clips") or []), "open": v.get("open")}
        if len(self._seen) > 50:
            for old in list(self._seen)[:-50]:
                self._seen.pop(old, None)
        for f in fired:
            self._trigger_event(f, info)
            self.async_write_ha_state()
