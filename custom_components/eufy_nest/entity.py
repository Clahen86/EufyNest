"""What every EufyNest entity shares: its device, and looking again when the add-on says something changed."""

from __future__ import annotations

from typing import Any

from homeassistant.core import callback
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity import Entity

from .const import DOMAIN, SIGNAL_UPDATE


class EufyNestEntity(Entity):
    _attr_has_entity_name = True
    _attr_should_poll = False  # the add-on pushes every change

    def __init__(self, entry, sn: str, key: str, station: bool = False) -> None:
        self.entry, self.sn, self.is_station = entry, sn, station
        self.client = entry.runtime_data.client
        self._attr_unique_id = f"{sn}_{key}"
        d = self.data
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, sn)}, name=d.get("name") or sn, manufacturer="Eufy", model=d.get("model"),
            sw_version=d.get("softwareVersion"),
            via_device=(DOMAIN, d["stationSerialNumber"]) if d.get("stationSerialNumber") and d.get("stationSerialNumber") != sn else None,
        )

    @property
    def data(self) -> dict[str, Any]:
        return (self.client.stations if self.is_station else self.client.devices).get(self.sn) or {}

    @property
    def available(self) -> bool:
        if not self.client.online or not self.data:
            return False
        return self.is_station or self.data.get("state", 1) not in (0, 3)  # 0 offline, 3 offline: low battery

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(self.hass, SIGNAL_UPDATE.format(self.entry.entry_id), self._changed))

    @callback
    def _changed(self, kind: str, data: dict[str, Any]) -> None:
        if kind in ("online", "connected", "health", "auth") or data.get("sn") == self.sn \
                or (data.get("device") or data.get("station") or {}).get("sn") == self.sn:
            self.on_change(kind, data)
            self.async_write_ha_state()

    def on_change(self, kind: str, data: dict[str, Any]) -> None:
        """A platform's own reaction (an event sensor turning on)."""
