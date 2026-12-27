"""The HomeBase's buttons: reboot, and alarm off (never a button that sounds the siren)."""

from __future__ import annotations

from homeassistant.components.button import ButtonDeviceClass, ButtonEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .client import AddonError
from .entity import EufyNestEntity
from .props import BUTTONS


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    client = entry.runtime_data.client
    add(EufyNestButton(entry, sn, cmd) for sn, s in client.stations.items() for cmd, (_k, need) in BUTTONS.items()
        if need in (s.get("commands") or []))


class EufyNestButton(EufyNestEntity, ButtonEntity):
    def __init__(self, entry, sn: str, command: str) -> None:
        super().__init__(entry, sn, f"button_{command}", True)
        self.command = command
        self._attr_translation_key = BUTTONS[command][0]
        if command == "reboot":
            self._attr_device_class = ButtonDeviceClass.RESTART
            self._attr_entity_category = EntityCategory.CONFIG
        else:
            self._attr_icon = "mdi:alarm-light-off"

    async def async_press(self) -> None:
        try:
            await self.client.call("station_command", sn=self.sn, command=self.command)
        except AddonError as err:
            raise HomeAssistantError(f"The HomeBase didn't take it: {err}") from err
