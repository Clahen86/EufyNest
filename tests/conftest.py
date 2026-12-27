"""EufyNest tests: a stand-in for the add-on (made-up serials, no network)."""

from __future__ import annotations

from typing import Any
from unittest.mock import patch

import pytest

STATION = "T8030P0000000001"
CAM = "T8173P0000000002"
BELL = "T8224P0000000003"
MAINS = "T8410P0000000004"


def devices() -> dict[str, dict[str, Any]]:
    return {
        CAM: {"sn": CAM, "name": "Garden", "model": "T8173", "stationSerialNumber": STATION, "battery": 80, "chargingStatus": 1,
              "powerSource": 1, "wifiSignalLevel": 3, "wifiRssi": -60, "state": 1, "camera": True, "doorbell": False,
              "battery_powered": True, "snapshot_at": 1, "power": "solar", "rtsp_url": "rtsp://10.0.0.9/live0",
              # Eufy's own settings for this model (the add-on sends only what the model has, with Eufy's description)
              "props": {"personName": "Unknown", "batteryTemperature": 11, "statusLed": False, "powerWorkingMode": 0, "speakerVolume": 50},
              "props_meta": {"personName": {"type": "string", "writeable": False},
                             "batteryTemperature": {"type": "number", "writeable": False, "unit": "°C"},
                             "statusLed": {"type": "boolean", "writeable": True},
                             "powerWorkingMode": {"type": "number", "writeable": True,
                                                  "states": {"0": "Optimal Battery Life", "1": "Optimal Surveillance", "2": "Custom Recording"}},
                             "speakerVolume": {"type": "number", "writeable": True, "min": 0, "max": 100},
                             "rtspStreamUrl": {"type": "string", "writeable": True}}},
        BELL: {"sn": BELL, "name": "Door", "model": "T8224", "stationSerialNumber": STATION, "battery": 0, "chargingStatus": 0,
               "wifiSignalLevel": 2, "wifiRssi": -65, "state": 3, "camera": True, "doorbell": True, "battery_powered": True,
               "power": "battery"},
        MAINS: {"sn": MAINS, "name": "Garage", "model": "T8410", "stationSerialNumber": STATION, "wifiSignalLevel": 4, "state": 1,
                "camera": True, "doorbell": False, "battery_powered": False, "power": "mains", "rtsp_url": "rtsp://10.0.0.8/live0"},
    }


class FakeAddon:
    """Behaves like client.AddonClient."""

    instances: list[FakeAddon] = []
    auth: dict[str, Any] | None = None
    fail = False

    def __init__(self, session, host, port, token) -> None:
        self.host, self.port, self.token = host, port, token
        self.devices = devices()
        self.stations = {STATION: {"sn": STATION, "name": "HomeBase", "model": "T8030", "guardMode": 1, "connected": True,
                                   "props": {"alarmVolume": 10}, "props_meta": {"alarmVolume": {"type": "number", "writeable": True, "min": 0, "max": 26}},
                                   "commands": ["stationReboot", "stationTriggerAlarmSound"]}}
        self.health = {STATION: {"state": "ok"}}
        self.auth = FakeAddon.auth
        self.online = True
        self.connected = True
        self.version = "test"
        self.calls: list[tuple[str, dict]] = []
        self.visits: dict[str, dict] = {}
        self.features = {"clips": True}
        self.live_max = 120
        self.files: dict[tuple[str, str], bytes] = {}
        self.always_live: dict[str, bool] = {}
        self.detect = None
        self.face_cameras: dict[str, bool] = {}
        self.clip_methods: dict[str, str] = {}
        self.capabilities = dict(FakeAddon.capabilities)
        self.plates = None
        self.slug = None
        self.addon_settings = None
        self._listeners = []
        FakeAddon.instances.append(self)

    async def connect(self) -> None:
        from custom_components.eufy_nest.client import AddonError

        if FakeAddon.fail:
            raise AddonError("no")

    def listen(self, fn):
        self._listeners.append(fn)
        return lambda: None

    def push(self, kind: str, data: dict) -> None:
        if kind == "health":
            self.health[data["sn"]] = data["health"]
        if kind == "visit":
            self.visits[data["visit"]["id"]] = data["visit"]
        for fn in self._listeners:
            fn(kind, data)

    frigate_info = {"enabled": False}
    addon_settings = {"settings": {"clips": False, "detect": False, "clip_hours": 24, "clip_max_mb": 500, "visit_gap_seconds": 90,
                                   "keep_ready": False, "frigate": False, "live_max_seconds": 120, "check_minutes": 10}, "saved": False}
    capabilities = {"clips": True, "detect": True, "face_builtin": True, "face_crops": True}

    async def call(self, cmd: str, **args):
        self.calls.append((cmd, args))
        if cmd == "frigate":
            return FakeAddon.frigate_info
        if cmd == "login":
            self.auth = None
            return {"auth": None}
        if cmd == "voices":
            return {"voices": list(getattr(self, "voices", {}).get(args.get("sn"), []))}
        return {}

    async def get_settings(self):
        return FakeAddon.addon_settings

    async def put_settings(self, settings):
        self.calls.append(("put_settings", dict(settings)))
        merged = {**FakeAddon.addon_settings["settings"], **dict(settings)}
        FakeAddon.addon_settings = {"settings": merged, "saved": True, "integration": True}
        self.addon_settings = dict(merged)
        return {"settings": merged, "capabilities": self.capabilities}

    async def snapshot(self, sn):
        return b"\xff\xd8\xff\xd9"

    async def fetch(self, kind, ident, range_header=None):
        body = self.files.get((kind, ident))

        class R:
            status = 200 if body is not None else 404
            headers = {"Content-Type": "video/mp4" if kind == "clip" else "image/jpeg", "Content-Length": str(len(body or b""))}

            class content:
                @staticmethod
                async def iter_chunked(n):
                    yield body or b""

            def release(self):
                pass

        return R()

    def live_url(self, sn):
        return f"http://{self.host}:{self.port}/live/{sn}.ts?token={self.token}"

    async def close(self):
        pass


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    yield


@pytest.fixture
def addon():
    FakeAddon.instances.clear()
    FakeAddon.auth = None
    FakeAddon.fail = False
    FakeAddon.frigate_info = {"enabled": False}
    FakeAddon.addon_settings = {"settings": {"clips": False, "detect": False, "clip_hours": 24, "clip_max_mb": 500, "visit_gap_seconds": 90,
                                             "keep_ready": False, "frigate": False, "live_max_seconds": 120, "check_minutes": 10}, "saved": False}
    FakeAddon.capabilities = {"clips": True, "detect": True, "face_builtin": True, "face_crops": True}
    with patch("custom_components.eufy_nest.AddonClient", FakeAddon), patch("custom_components.eufy_nest.config_flow.AddonClient", FakeAddon):
        yield FakeAddon
