"""Frigate - not needed; with it, the cameras and EufyNest work together.

- frigate_config: ready Frigate YAML (go2rtc streams + cameras) for the add-on's RTSP paths - mains cameras live, battery
  and solar cameras replaying each visit's clip (empty between events: Frigate retries quietly, records nothing itself).
- "Use Frigate's findings" (an option, off by default): Frigate's labels, faces (sub_label) and plates for those cameras
  join the visit, beside EufyNest's own - the most confident wins, as everywhere. Frigate's times are 5-15 s late; the
  visit keeps EufyNest's real time.
"""

from __future__ import annotations

import json
import logging
from typing import Any
from urllib.parse import urlparse

import yaml

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.network import NoURLAvailableError, get_url

_LOGGER = logging.getLogger(__name__)
WINDOW_BEFORE_S, WINDOW_AFTER_S = 30, 180  # a Frigate event belongs to a visit that began up to 30 s after / 180 s before it


def host_of(hass: HomeAssistant) -> str:
    try:
        return urlparse(get_url(hass, prefer_external=False, allow_cloud=False)).hostname or "homeassistant.local"
    except NoURLAvailableError:
        return "homeassistant.local"


def frigate_yaml(info: dict[str, Any], host: str) -> str:
    """Frigate's config for EufyNest's cameras: copy it into Frigate's config.yml."""
    if not info.get("enabled"):
        return "# Turn on 'RTSP for Frigate' in the EufyNest add-on's configuration first.\n"
    user, pw, port = info["user"], info["pass"], info.get("port", 8554)
    streams, cameras = {}, {}
    for c in info.get("cameras") or []:
        p = c.get("path")
        if not p:
            continue
        streams[p] = [f"rtsp://{user}:{pw}@{host}:{port}/{p}"]
        live = c.get("mode") == "live"
        cameras[p] = {
            "ffmpeg": {
                # a battery/solar camera's path is empty between visits: retry rarely, so the log stays quiet
                "retry_interval": 10 if live else 60,
                "inputs": [{"path": f"rtsp://127.0.0.1:8554/{p}", "input_args": "preset-rtsp-restream", "roles": ["detect", "record"]}],
            },
            "detect": {"enabled": True},
            # mains: Frigate records as usual; battery/solar: EufyNest keeps the clips - Frigate's own recording off
            "record": {"enabled": live},
        }
    head = ("# Made by EufyNest. Mains cameras: live. Battery and solar cameras: each visit's clip, played once, a few seconds\n"
            "# late - Frigate shows them offline between visits; that's expected. EufyNest's visit keeps the real time.\n")
    return head + yaml.safe_dump({"go2rtc": {"streams": streams}, "cameras": cameras}, sort_keys=False, allow_unicode=True)


def _findings(payload: dict[str, Any]) -> dict[str, Any] | None:
    """One Frigate event (MQTT frigate/events) -> {camera, start, label, score, face, plate}."""
    a = payload.get("after") or payload.get("before") or {}
    if not a.get("camera"):
        return None
    sub = a.get("sub_label")
    face = None
    if isinstance(sub, (list, tuple)) and sub and sub[0]:
        face = {"name": str(sub[0]), "confidence": float(sub[1]) if len(sub) > 1 and sub[1] is not None else 0.8}
    plate = a.get("recognized_license_plate")
    pscore = a.get("recognized_license_plate_score")
    if isinstance(plate, (list, tuple)):
        plate, pscore = (plate[0], plate[1] if len(plate) > 1 else pscore) if plate else (None, None)
    return {"camera": a["camera"], "start": float(a.get("start_time") or 0), "label": a.get("label"),
            "score": float(a.get("top_score") or a.get("score") or 0), "face": face,
            "plate": {"plate": str(plate), "conf": float(pscore or 0.8)} if plate else None}


def merge(visit: dict[str, Any], extra: dict[str, Any] | None) -> dict[str, Any]:
    """The visit with Frigate's findings beside EufyNest's: labels added, a face the most confident, a plate added."""
    if not extra:
        return visit
    v = {**visit}
    order = ["person", "car", "animal"]
    labels = set(v.get("labels") or []) | set(extra.get("labels") or [])
    v["labels"] = [l for l in order if l in labels]
    people = [dict(p) for p in v.get("people") or []] if v.get("people") is not None else None
    for f in extra.get("faces") or []:
        if people is None:
            people = []
        same = next((p for p in people if p.get("name") == f["name"]), None)
        if same:
            same.update({"maybe": False, "confidence": max(same.get("confidence") or 0, f["confidence"]),
                         "source": f"{same.get('source')}+frigate"})
            continue
        weak = [p for p in people if not p.get("name") or p.get("maybe")]
        sure = [p for p in people if p.get("name") and not p.get("maybe")]
        if sure and all((p.get("confidence") or 0) >= f["confidence"] for p in sure):
            continue  # EufyNest is surer
        for p in weak:
            people.remove(p)
        people.append({"name": f["name"], "source": "frigate", "confidence": round(f["confidence"], 2), "maybe": False})
    if people is not None:
        v["people"] = people
    cars = [dict(c) for c in v.get("cars") or []]
    for pl in extra.get("plates") or []:
        if not any(c.get("plate") == pl["plate"] for c in cars):
            cars.append({**pl, "source": "frigate"})
    v["cars"] = cars
    v["frigate"] = True
    return v


class FrigateFindings:
    """Frigate's events (MQTT), kept per visit - only for EufyNest's own cameras, only with the option on."""

    def __init__(self, hass: HomeAssistant, entry) -> None:
        self.hass, self.entry = hass, entry
        self.extra: dict[str, dict[str, Any]] = {}
        self.paths: dict[str, str] = {}  # Frigate camera name (the add-on's path) -> serial
        self.on_change = None  # visit -> None (the integration's own visit handling)

    @property
    def on(self) -> bool:
        return bool(self.entry.options.get("frigate_findings"))

    def set_paths(self, info: dict[str, Any]) -> None:
        self.paths = {c["path"]: c["sn"] for c in info.get("cameras") or [] if c.get("path")}

    async def subscribe(self) -> None:
        if "mqtt" not in self.hass.config.components:
            return  # no Frigate (MQTT): everything works as before
        from homeassistant.components import mqtt

        @callback
        def msg(m) -> None:
            try:
                self.handle(json.loads(m.payload))
            except (ValueError, TypeError, KeyError):
                pass

        self.entry.async_on_unload(await mqtt.async_subscribe(self.hass, "frigate/events", msg))

    @callback
    def handle(self, payload: dict[str, Any]) -> dict[str, Any] | None:
        if not self.on:
            return None
        f = _findings(payload)
        sn = self.paths.get(f["camera"]) if f else None
        if not sn:
            return None
        client = self.entry.runtime_data.client
        hits = [v for v in client.visits.values() if any(c.get("sn") == sn for c in v.get("cameras") or [])
                and (v.get("start") or 0) / 1000 - WINDOW_BEFORE_S <= f["start"] <= (v.get("end") or v.get("start") or 0) / 1000 + WINDOW_AFTER_S]
        if not hits:
            return None
        v = max(hits, key=lambda x: x.get("start") or 0)
        e = self.extra.setdefault(v["id"], {"labels": [], "faces": [], "plates": []})
        if len(self.extra) > 50:
            self.extra.pop(next(iter(self.extra)))
        lab = {"person": "person", "car": "car", "motorcycle": "car", "bicycle": "car", "bus": "car", "truck": "car",
               "dog": "animal", "cat": "animal", "bird": "animal", "horse": "animal"}.get(f["label"] or "")
        if lab and lab not in e["labels"]:
            e["labels"].append(lab)
        if f["face"] and not any(x["name"] == f["face"]["name"] for x in e["faces"]):
            e["faces"].append(f["face"])
        if f["plate"] and not any(x["plate"] == f["plate"]["plate"] for x in e["plates"]):
            e["plates"].append(f["plate"])
        merged = merge(v, e)
        if self.on_change:
            self.on_change(merged)
        return merged

    def apply(self, visit: dict[str, Any]) -> dict[str, Any]:
        """A visit from the add-on, with what Frigate already said about it."""
        return merge(visit, self.extra.get(visit.get("id"))) if self.on else visit
