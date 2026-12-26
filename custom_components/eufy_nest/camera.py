"""The cameras: the last picture always (it never wakes a camera), live video only while someone watches."""

from __future__ import annotations

from typing import Any

from homeassistant.components.camera import Camera, CameraEntityFeature
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .entity import EufyNestEntity


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    client = entry.runtime_data.client
    add(EufyNestCamera(entry, sn) for sn, d in client.devices.items() if d.get("camera"))


class EufyNestCamera(EufyNestEntity, Camera):
    _attr_name = None  # the device's own name
    _attr_supported_features = CameraEntityFeature.STREAM
    _attr_frame_interval = 60  # the picture changes with events, not by the second

    def __init__(self, entry, sn: str) -> None:
        EufyNestEntity.__init__(self, entry, sn, "camera")
        Camera.__init__(self)
        self.last_event: dict[str, Any] | None = None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        d = self.data
        return {"serial": self.sn, "battery_powered": bool(d.get("battery_powered")), "battery": d.get("battery"),
                "doorbell": bool(d.get("doorbell")), "snapshot_at": d.get("snapshot_at"), "live_max": getattr(self.client, "live_max", 120),
                "last_event": self.last_event["kind"] if self.last_event else None,
                "last_event_at": self.last_event["at"] if self.last_event else None}

    def on_change(self, kind: str, data: dict[str, Any]) -> None:
        if kind == "event" and data.get("state"):
            self.last_event = {"kind": data.get("kind"), "at": data.get("at")}

    async def async_camera_image(self, width: int | None = None, height: int | None = None) -> bytes | None:
        return await self.client.snapshot(self.sn)

    async def stream_source(self) -> str | None:
        return self.client.live_url(self.sn)
