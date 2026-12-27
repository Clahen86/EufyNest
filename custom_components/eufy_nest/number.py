"""Eufy's numbers per camera and HomeBase (volumes, clip length, retrigger interval …), only those the model has."""

from __future__ import annotations

from homeassistant.components.number import NumberEntity, NumberMode
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .entity import EufyNestEntity
from .props import PropMixin, found, unit


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    add(EufyNestNumber(entry, sn, name, station, meta) for sn, name, station, meta in found(entry.runtime_data.client, "number"))


class EufyNestNumber(PropMixin, EufyNestEntity, NumberEntity):
    _attr_mode = NumberMode.SLIDER

    def __init__(self, entry, sn: str, name: str, station: bool, meta: dict) -> None:
        super().__init__(entry, sn, f"prop_{name}", station)
        self._setup(name, meta)
        self._attr_native_min_value = float(meta.get("min", 0))
        self._attr_native_max_value = float(meta.get("max", 100))
        self._attr_native_step = float(meta.get("step") or 1)
        self._attr_native_unit_of_measurement = unit(meta, name)

    @property
    def native_value(self) -> float | None:
        return float(self.raw) if isinstance(self.raw, (int, float)) else None

    async def async_set_native_value(self, value: float) -> None:
        await self._write(int(value) if float(value).is_integer() else value)
