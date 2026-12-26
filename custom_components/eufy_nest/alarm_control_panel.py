"""The HomeBase's guard mode as an alarm panel: away, home, disarmed (other Eufy modes shown, kept as they are)."""

from __future__ import annotations

from typing import Any

from homeassistant.components.alarm_control_panel import (
    AlarmControlPanelEntity,
    AlarmControlPanelEntityFeature,
    AlarmControlPanelState,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import GUARD_AWAY, GUARD_DISARMED, GUARD_HOME, GUARD_NAMES
from .entity import EufyNestEntity

STATE = {GUARD_AWAY: AlarmControlPanelState.ARMED_AWAY, GUARD_HOME: AlarmControlPanelState.ARMED_HOME,
         GUARD_DISARMED: AlarmControlPanelState.DISARMED}


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    client = entry.runtime_data.client
    add(EufyNestGuard(entry, sn) for sn, s in client.stations.items() if "guardMode" in s)


class EufyNestGuard(EufyNestEntity, AlarmControlPanelEntity):
    _attr_name = None
    _attr_code_arm_required = False
    _attr_supported_features = AlarmControlPanelEntityFeature.ARM_AWAY | AlarmControlPanelEntityFeature.ARM_HOME

    def __init__(self, entry, sn: str) -> None:
        super().__init__(entry, sn, "guard", station=True)

    @property
    def alarm_state(self) -> AlarmControlPanelState | None:
        mode = self.data.get("guardMode")
        if mode is None:
            return None
        return STATE.get(mode, AlarmControlPanelState.ARMED_CUSTOM_BYPASS)  # schedule, geofence, custom: Eufy's own

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"eufy_mode": GUARD_NAMES.get(self.data.get("guardMode"), self.data.get("guardMode"))}

    async def _set(self, mode: int) -> None:
        await self.client.call("set_guard_mode", sn=self.sn, mode=mode)

    async def async_alarm_arm_away(self, code: str | None = None) -> None:
        await self._set(GUARD_AWAY)

    async def async_alarm_arm_home(self, code: str | None = None) -> None:
        await self._set(GUARD_HOME)

    async def async_alarm_disarm(self, code: str | None = None) -> None:
        await self._set(GUARD_DISARMED)
