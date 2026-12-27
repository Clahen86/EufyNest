"""Altid live / Always live: one switch per camera. On by itself for cameras on mains, off for battery and solar - and the
user can turn it either way. Kept across restarts (Home Assistant restores it)."""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.restore_state import RestoreEntity

from .client import AddonError
from .const import SIGNAL_UPDATE
from .props import PropMixin, found
from .entity import EufyNestEntity


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    client = entry.runtime_data.client
    add(EufyNestAlwaysLive(entry, sn) for sn, d in client.devices.items() if d.get("camera"))
    add(EufyNestFaces(entry, sn) for sn, d in client.devices.items() if d.get("camera"))
    add(EufyNestPropSwitch(entry, sn, name, station, meta) for sn, name, station, meta in found(client, "switch"))


class EufyNestAlwaysLive(EufyNestEntity, SwitchEntity, RestoreEntity):
    _attr_translation_key = "always_live"
    _attr_entity_category = EntityCategory.CONFIG
    _attr_icon = "mdi:video-wireless"

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "always_live")
        self._attr_is_on = self.data.get("power") == "mains"  # the default: mains on, battery/solar (and unknown) off

    @property
    def available(self) -> bool:
        return self.client.online and bool(self.data)  # (also for a camera that is offline right now: it's a setting)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"power_source": self.data.get("power") or "battery"}

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (last := await self.async_get_last_state()) is not None and last.state in ("on", "off"):
            self._attr_is_on = last.state == "on"
        await self._tell()

    def on_change(self, kind: str, data: dict[str, Any]) -> None:
        if kind == "online" and data.get("online"):
            self.hass.async_create_task(self._tell())  # the add-on (re)started: it hears the switch again

    async def _tell(self) -> None:
        self.client.always_live[self.sn] = bool(self._attr_is_on)
        # the camera shows it as its attribute (and the card goes live by itself)
        async_dispatcher_send(self.hass, SIGNAL_UPDATE.format(self.entry.entry_id), "always_live", {"sn": self.sn})
        try:
            await self.client.call("set_always_live", sn=self.sn, on=bool(self._attr_is_on))
        except AddonError:
            pass  # told again when the add-on is back

    async def async_turn_on(self, **kwargs: Any) -> None:
        self._attr_is_on = True
        await self._tell()
        self.async_write_ha_state()

    async def async_turn_off(self, **kwargs: Any) -> None:
        self._attr_is_on = False
        await self._tell()
        self.async_write_ha_state()


class EufyNestFaces(EufyNestEntity, SwitchEntity, RestoreEntity):
    """Ansigtsgenkendelse / Face recognition, per camera: on by itself only when faces are turned on (off for a camera that
    sees the pavement or the neighbours). Kept across restarts."""

    _attr_translation_key = "faces"
    _attr_entity_category = EntityCategory.CONFIG
    _attr_icon = "mdi:face-recognition"

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "faces")
        self._attr_is_on = bool(entry.options.get("faces"))

    @property
    def available(self) -> bool:
        return self.client.online and bool(self.data)

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (last := await self.async_get_last_state()) is not None and last.state in ("on", "off"):
            self._attr_is_on = last.state == "on"
        self.client.face_cameras[self.sn] = bool(self._attr_is_on)
        await self._tell()

    async def _tell(self) -> None:
        from . import send_faces

        self.client.face_cameras[self.sn] = bool(self._attr_is_on)
        await send_faces(self.entry)

    async def async_turn_on(self, **kwargs: Any) -> None:
        self._attr_is_on = True
        await self._tell()
        self.async_write_ha_state()

    async def async_turn_off(self, **kwargs: Any) -> None:
        self._attr_is_on = False
        await self._tell()
        self.async_write_ha_state()



class EufyNestPropSwitch(PropMixin, EufyNestEntity, SwitchEntity):
    """One of Eufy's own on/off settings (motion detection, status LED, night vision …), only those the model has."""

    def __init__(self, entry, sn: str, name: str, station: bool, meta: dict) -> None:
        super().__init__(entry, sn, f"prop_{name}", station)
        self._setup(name, meta)

    @property
    def available(self) -> bool:
        return self.client.online and bool(self.data)

    @property
    def is_on(self) -> bool | None:
        return None if self.raw is None else bool(self.raw)

    async def async_turn_on(self, **kwargs: Any) -> None:
        await self._write(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        await self._write(False)
