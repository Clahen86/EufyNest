"""Visits in Home Assistant: the clip and the picture of a visit behind Home Assistant's own login (signed links for the
phone, never public), and one notification per visit that later events update instead of adding new ones."""

from __future__ import annotations

from datetime import timedelta
from functools import partial
import logging
import re
from typing import Any

from aiohttp import web

from homeassistant.components.http import HomeAssistantView
from homeassistant.components.http.auth import async_sign_path
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.network import NoURLAvailableError, get_url

from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)
ID = re.compile(r"^[A-Za-z0-9-]{4,64}$")
LINK_LIFE = timedelta(hours=24)  # a link in a notification works this long (the clip may be gone sooner: clip_hours)
DEBOUNCE_S = 3  # changes this close together are one update of the notification

TEXT = {
    "da": {"title": "Besøg", "rang": "ringede på", "clip": "Tryk for klippet", "kinds": {"person": "person", "motion": "bevægelse", "ring": "ringede", "pet": "dyr", "vehicle": "bil"}},
    "en": {"title": "Visit", "rang": "rang the bell", "clip": "Tap for the clip", "kinds": {"person": "person", "motion": "motion", "ring": "rang", "pet": "pet", "vehicle": "vehicle"}},
}


def visit_path(kind: str, ident: str) -> str:
    return f"/api/{DOMAIN}/{kind}/{ident}.{'mp4' if kind == 'clip' else 'jpg'}"


def signed(hass: HomeAssistant, path: str) -> str:
    """A link the phone can open without logging in - signed by Home Assistant, for one path, for a day."""
    link = async_sign_path(hass, path, LINK_LIFE)
    try:
        return f"{get_url(hass, prefer_external=True, allow_cloud=True)}{link}"
    except NoURLAvailableError:
        return link


class FileView(HomeAssistantView):
    """A visit's clip or picture, from the add-on - only with Home Assistant's login (or a signed link)."""

    requires_auth = True
    url = "/api/eufy_nest/{kind}/{ident}"
    name = "api:eufy_nest:file"

    async def get(self, request: web.Request, kind: str, ident: str) -> web.StreamResponse:
        hass = request.app["hass"]
        m = re.match(r"^(.+)\.(mp4|jpg)$", ident)
        if kind not in ("clip", "visit") or not m or not ID.match(m.group(1)) or (m.group(2) == "mp4") != (kind == "clip"):
            return web.Response(status=404)
        for entry in hass.config_entries.async_loaded_entries(DOMAIN):
            try:
                up = await entry.runtime_data.client.fetch(kind, m.group(1), request.headers.get("Range"))
            except Exception:  # noqa: BLE001 - the add-on gone: the next entry, or not found
                continue
            try:
                if up.status not in (200, 206):
                    continue
                resp = web.StreamResponse(status=up.status)
                for h in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"):
                    if h in up.headers:
                        resp.headers[h] = up.headers[h]
                resp.headers["Cache-Control"] = "private, max-age=3600"
                await resp.prepare(request)
                async for chunk in up.content.iter_chunked(64 * 1024):
                    await resp.write(chunk)
                await resp.write_eof()
                return resp
            finally:
                up.release()
        return web.Response(status=404)


def summary(hass: HomeAssistant, client, visit: dict[str, Any]) -> dict[str, Any]:
    """What automations, the sensor and the notification see of a visit."""
    clips = visit.get("clips") or []
    return {
        "visit_id": visit["id"], "open": visit.get("open", False), "rang": visit.get("rang", False),
        "cameras": [c.get("name") or c.get("sn") for c in visit.get("cameras") or []],
        "kinds": visit.get("kinds") or [], "start": visit.get("start"), "end": visit.get("end"),
        "picture": visit_path("visit", visit["id"]) if visit.get("picture") else None,
        "clips": [visit_path("clip", c["id"]) for c in clips],
    }


class Notifier:
    """One notification per visit (tag = the visit): a new camera, the ring, the clip - the same one is updated."""

    def __init__(self, hass: HomeAssistant, targets: list[str]) -> None:
        self.hass, self.targets = hass, [t.removeprefix("notify.") for t in targets]
        self._pending: dict[str, Any] = {}
        self._sent: dict[str, tuple] = {}

    @property
    def on(self) -> bool:
        return bool(self.targets)

    @callback
    def visit(self, client, visit: dict[str, Any]) -> None:
        if not self.on:
            return
        vid = visit["id"]
        key = (tuple(c.get("sn") for c in visit.get("cameras") or []), visit.get("rang"), len(visit.get("clips") or []),
               visit.get("picture"), visit.get("picture_at"))
        if self._sent.get(vid) == key:
            return  # nothing a person would see changed (only "closed")
        if vid in self._pending:
            self._pending.pop(vid)()  # a newer change: wait for it
        self._pending[vid] = async_call_later(self.hass, DEBOUNCE_S, partial(self._due, client, visit, key))

    @callback
    def _due(self, client, visit: dict[str, Any], key: tuple, _now) -> None:
        self.hass.async_create_task(self._send(client, visit, key), eager_start=True)

    async def _send(self, client, visit: dict[str, Any], key: tuple) -> None:
        vid = visit["id"]
        self._pending.pop(vid, None)
        first = vid not in self._sent
        self._sent[vid] = key
        if len(self._sent) > 50:
            for old in list(self._sent)[:-50]:
                self._sent.pop(old, None)
        t = TEXT.get((self.hass.config.language or "en")[:2], TEXT["en"])
        info = summary(self.hass, client, visit)
        msg = " → ".join(info["cameras"])
        if info["rang"]:
            msg += f" · {t['rang']}"
        elif "person" in info["kinds"]:
            msg += f" · {t['kinds']['person']}"
        data: dict[str, Any] = {
            "tag": f"eufy_nest_{vid}", "group": "eufy_nest", "alert_once": not first,  # (Android: an update doesn't ring again)
            "apns_headers": {"apns-collapse-id": f"eufy_nest_{vid}"},                  # (iPhone: the same one replaced)
            "push": {"thread-id": "eufy_nest"},
        }
        if info["picture"]:
            data["image"] = signed(self.hass, info["picture"])
        if info["clips"]:
            url = signed(self.hass, info["clips"][-1])
            data["clickAction"] = url
            data["url"] = url
            msg += f"\n{t['clip']}"
        for target in self.targets:
            try:
                await self.hass.services.async_call("notify", target, {"title": t["title"], "message": msg, "data": data}, blocking=False)
            except Exception:  # noqa: BLE001 - one phone gone: the others still get it
                _LOGGER.warning("EufyNest: notify.%s failed", target)

    def stop(self) -> None:
        for cancel in self._pending.values():
            cancel()
        self._pending.clear()

