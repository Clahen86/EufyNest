"""The link to the EufyNest add-on: one WebSocket that pushes changes, plain HTTP for pictures. Reconnects by itself."""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable
import itertools
import logging
from typing import Any

import aiohttp

_LOGGER = logging.getLogger(__name__)


class AddonError(Exception):
    """The add-on couldn't be reached or refused."""


class AddonClient:
    """Keeps the add-on's state: devices, stations, the connection's health and whether Eufy asks for a code."""

    def __init__(self, session: aiohttp.ClientSession, host: str, port: int, token: str) -> None:
        self.session, self.base, self.token = session, f"http://{host}:{port}", token
        self.devices: dict[str, dict[str, Any]] = {}
        self.stations: dict[str, dict[str, Any]] = {}
        self.health: dict[str, dict[str, Any]] = {}
        self.auth: dict[str, Any] | None = None
        self.connected = False  # the add-on's own link to Eufy
        self.online = False     # our link to the add-on
        self.version: str | None = None
        self.live_max = 120  # seconds: the add-on's own limit, the card stops at the same time
        self.visits: dict[str, dict[str, Any]] = {}  # id -> visit, the add-on's last ones
        self.features: dict[str, bool] = {}
        self.always_live: dict[str, bool] = {}  # sn -> Home Assistant's "always live" switch
        self.slug: str | None = None
        self.addon_settings: dict[str, Any] | None = None  # the add-on's settings as it last said them (the one place)
        self.detect: dict[str, Any] | None = None  # the add-on's detection stats (None: detection off)
        self.face_cameras: dict[str, bool] = {}  # sn -> Home Assistant's "face recognition" switch
        self.plates = None  # plates.Plates: the saved cars (set by the integration)
        self.clip_methods: dict[str, str] = {}  # station -> "database" / "events" / "none": how its clips are found
        self.capabilities: dict[str, bool] = {}  # what the add-on can do now (clips, detect, face_builtin, face_crops …)
        self.lines: dict[str, dict[str, Any]] = {}  # Grænser: id -> line (kind, name, camera, notify, a count line's today)
        self.boundary_suggest: dict[str, Any] | None = None  # the one-time suggestion of the drive's line, while it waits
        self._ws: aiohttp.ClientWebSocketResponse | None = None
        self._ids = itertools.count(1)
        self._wait: dict[int, asyncio.Future] = {}
        self._task: asyncio.Task | None = None
        self._listeners: list[Callable[[str, dict[str, Any]], None]] = []
        self._closing = False

    @property
    def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.token}"}

    def listen(self, fn: Callable[[str, dict[str, Any]], None]) -> Callable[[], None]:
        self._listeners.append(fn)
        return lambda: self._listeners.remove(fn) if fn in self._listeners else None

    def _tell(self, kind: str, data: dict[str, Any]) -> None:
        for fn in list(self._listeners):
            try:
                fn(kind, data)
            except Exception:  # noqa: BLE001 - one listener's fault doesn't stop the others
                _LOGGER.exception("EufyNest listener failed")

    async def connect(self) -> None:
        """First connection: raises AddonError when the add-on isn't there or the token is wrong."""
        try:
            self._ws = await self.session.ws_connect(f"{self.base}/ws", headers=self.headers, heartbeat=30,
                                                     timeout=aiohttp.ClientWSTimeout(ws_close=10))
        except (aiohttp.ClientError, TimeoutError) as err:
            raise AddonError(str(err)) from err
        self.online = True
        self._task = asyncio.get_running_loop().create_task(self._read())
        self._take(await self.call("state"))

    def _take(self, st: dict[str, Any]) -> None:
        self.devices = {d["sn"]: d for d in st.get("devices") or []}
        self.stations = {s["sn"]: s for s in st.get("stations") or []}
        self.health = dict(st.get("health") or {})
        self.auth = st.get("auth")
        self.connected = bool(st.get("connected"))
        self.version = st.get("version")
        self.live_max = int(st.get("live_max") or 120)
        self.visits = {v["id"]: v for v in st.get("visits") or []}
        self.features = dict(st.get("features") or {})
        self.detect = st.get("detect")
        self.clip_methods = dict(st.get("clip_methods") or {})
        self.capabilities = dict(st.get("capabilities") or {})
        self.slug = st.get("slug")  # the add-on's own page: /hassio/ingress/<slug>
        self.lines = {x["id"]: x for x in st.get("boundary_lines") or [] if isinstance(x, dict) and x.get("id")}
        self.boundary_suggest = st.get("boundary_suggest")

    async def call(self, cmd: str, **args: Any) -> dict[str, Any]:
        if not self._ws or self._ws.closed:
            raise AddonError("not connected to the add-on")
        mid = next(self._ids)
        fut = asyncio.get_running_loop().create_future()
        self._wait[mid] = fut
        await self._ws.send_json({"id": mid, "cmd": cmd, **args})
        try:
            msg = await asyncio.wait_for(fut, 60)
        except TimeoutError as err:
            raise AddonError(f"{cmd}: no answer") from err
        finally:
            self._wait.pop(mid, None)
        if not msg.get("ok"):
            raise AddonError(msg.get("error") or cmd)
        return msg.get("result") or {}

    async def _reconnected(self) -> None:
        """Back in touch with the add-on: its state taken again, and everyone told."""
        try:
            self._take(await self.call("state"))
        except AddonError:
            if self._ws is not None:
                await self._ws.close()  # (the reader loop tries again)
            return
        self.online = True
        self._tell("online", {"online": True})

    async def _read(self) -> None:
        delay = 2
        while not self._closing:
            ws = self._ws
            if ws is not None and not ws.closed:
                delay = 2
                async for msg in ws:
                    if msg.type != aiohttp.WSMsgType.TEXT:
                        continue
                    data = msg.json()
                    if "id" in data and data["id"] in self._wait:
                        if not self._wait[data["id"]].done():
                            self._wait[data["id"]].set_result(data)
                    elif "event" in data:
                        self._event(data)
            if self._closing:
                return
            self.online = False
            self._tell("online", {"online": False})
            await asyncio.sleep(delay)
            delay = min(delay * 2, 30)  # (tried again at least every 30 s - an updated add-on is found by itself)
            try:
                self._ws = await self.session.ws_connect(f"{self.base}/ws", headers=self.headers, heartbeat=30)
                # the state is asked from ANOTHER task: its answer comes in through this reader loop. Asked from here
                # (0.14.1 and before) the loop waited on itself - 60 s, then "no_addon" until the entry was reloaded
                asyncio.get_running_loop().create_task(self._reconnected())
            except (aiohttp.ClientError, TimeoutError, AddonError):
                self._ws = None

    def _event(self, d: dict[str, Any]) -> None:
        ev = d["event"]
        if ev == "device" and d.get("device"):
            self.devices[d["device"]["sn"]] = d["device"]
        elif ev == "station" and d.get("station"):
            self.stations[d["station"]["sn"]] = d["station"]
        elif ev == "removed":
            self.devices.pop(d.get("sn"), None)
            self.stations.pop(d.get("sn"), None)
        elif ev == "health":
            self.health[d["sn"]] = d["health"]
        elif ev == "auth":
            self.auth = d.get("auth")
        elif ev == "connected":
            self.connected = bool(d.get("connected"))
        elif ev == "visit" and d.get("visit"):
            self.visits[d["visit"]["id"]] = d["visit"]
            if len(self.visits) > 30:
                for old in sorted(self.visits, key=lambda k: self.visits[k].get("start") or 0)[:-30]:
                    self.visits.pop(old, None)
        elif ev == "settings" and d.get("capabilities") is not None:
            self.capabilities = dict(d["capabilities"])
            if isinstance(d.get("settings"), dict):
                self.addon_settings = dict(d["settings"])
        elif ev == "clip" and d.get("clip_methods"):
            self.clip_methods = dict(d["clip_methods"])
        elif ev == "detected" and d.get("stats"):
            self.detect = d["stats"]
        elif ev == "boundary_lines":
            self.lines = {x["id"]: x for x in d.get("lines") or [] if isinstance(x, dict) and x.get("id")}
        elif ev == "boundary_suggest":
            self.boundary_suggest = d.get("suggest")
        elif ev == "snapshot" and d.get("sn") in self.devices:
            self.devices[d["sn"]]["snapshot_at"] = d.get("at")
        self._tell(ev, d)

    async def snapshot(self, sn: str) -> bytes | None:
        try:
            async with self.session.get(f"{self.base}/snapshot/{sn}.jpg", headers=self.headers,
                                        timeout=aiohttp.ClientTimeout(total=10)) as r:
                return await r.read() if r.status == 200 else None
        except (aiohttp.ClientError, TimeoutError):
            return None

    async def fetch(self, kind: str, ident: str, range_header: str | None = None) -> aiohttp.ClientResponse:
        """A kept clip ("clip") or a visit's picture ("visit") from the add-on - the caller reads and releases it."""
        ext = "mp4" if kind == "clip" else "jpg"
        if kind == "person":
            from urllib.parse import quote

            ident = quote(ident, safe="")
        headers = dict(self.headers)
        if range_header:
            headers["Range"] = range_header
        return await self.session.get(f"{self.base}/{kind}/{ident}.{ext}", headers=headers, timeout=aiohttp.ClientTimeout(total=60))

    async def get_settings(self) -> dict[str, Any]:
        """The add-on's feature settings, and whether the integration has sent any yet ({settings, saved, from_options})."""
        async with self.session.get(f"{self.base}/settings", headers=self.headers, timeout=aiohttp.ClientTimeout(total=10)) as r:
            if r.status != 200:
                raise AddonError(f"settings: {r.status}")
            return await r.json()

    async def put_settings(self, settings: dict[str, Any]) -> dict[str, Any]:
        """New feature settings to the add-on - it keeps them and applies them at once."""
        try:
            async with self.session.put(f"{self.base}/settings", headers=self.headers, json=settings,
                                        timeout=aiohttp.ClientTimeout(total=15)) as r:
                body = await r.json(content_type=None)
                if r.status != 200:
                    raise AddonError(str((body or {}).get("error") or r.status))
        except (aiohttp.ClientError, TimeoutError) as err:
            raise AddonError(str(err)) from err
        self.capabilities = dict(body.get("capabilities") or self.capabilities)
        if isinstance(body.get("settings"), dict):
            self.addon_settings = dict(body["settings"])
        return body

    def live_url(self, sn: str) -> str:
        """For Home Assistant's stream: the add-on starts the camera when this is opened, stops it when it's left."""
        return f"{self.base}/live/{sn}.ts?token={self.token}"

    async def close(self) -> None:
        self._closing = True
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None
        if self._ws is not None:
            await self._ws.close()
