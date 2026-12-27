"""Eufy's choices per camera and HomeBase (power mode, video quality, night vision, sensitivity …), only those the model has."""

from __future__ import annotations

from homeassistant.components.select import SelectEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .entity import EufyNestEntity
from .props import PropMixin, found, label, value_of


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    add(EufyNestSelect(entry, sn, name, station, meta) for sn, name, station, meta in found(entry.runtime_data.client, "select"))


class EufyNestSelect(PropMixin, EufyNestEntity, SelectEntity):
    def __init__(self, entry, sn: str, name: str, station: bool, meta: dict) -> None:
        super().__init__(entry, sn, f"prop_{name}", station)
        self._setup(name, meta)
        self._attr_options = [str(v) for v in (meta.get("states") or {}).values()]

    @property
    def current_option(self) -> str | None:
        v = label(self.meta, self.raw)
        return str(v) if v is not None and str(v) in self._attr_options else None

    async def async_select_option(self, option: str) -> None:
        await self._write(value_of(self.meta, option))
