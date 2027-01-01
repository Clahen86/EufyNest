"""Natpatrulje in Home Assistant: the add-on's night rounds notify from here.

The add-on (patrol.js) turns a camera through its positions at night and tells only what is unusual (event
"patrol_alert": {id, sn, name, at, findings: [{i, kind: person|car, pos, picture}]}):
  person  someone who isn't one of the household
  car     a car missing from one of its home spots
One notification per finding (to the integration's notification phones), with the look's picture and "Forkert"
(fix.py: EUFYNEST_FIX|<round>|patrol|<i>) - after the tap the same notification says "Rettet ✓".
"""

from __future__ import annotations

import logging
from typing import Any

from homeassistant.core import HomeAssistant, callback

_LOGGER = logging.getLogger(__name__)
KEEP = 50

TEXT = {
    "da": {"title": "Natpatrulje", "person": "Ukendt person ved {cam}", "car": "En bil mangler på sin faste plads ved {cam}",
           "at_pos": " (position {n})", "steps": {"l": "venstre", "r": "højre"}},
    "en": {"title": "Night patrol", "person": "Unknown person at {cam}", "car": "A car is missing from its usual spot at {cam}",
           "at_pos": " (position {n})", "steps": {"l": "left", "r": "right"}},
}


def tx(lang: str | None) -> dict[str, Any]:
    return TEXT.get((lang or "en")[:2], TEXT["en"])


def pos_text(pos: str | None, lang: str | None) -> str:
    """Where the camera looked: a saved position ("position 3") or steps ("position højre 2") - nothing at home."""
    t = tx(lang)
    if not pos or pos == "home":
        return ""
    if pos[0] == "p" and pos[1:].isdigit():
        return t["at_pos"].format(n=int(pos[1:]) + 1)  # (the Eufy app counts from 1: p0 is its first)
    if pos[0] in "lr" and pos[1:].isdigit():
        return t["at_pos"].format(n=f"{t['steps'][pos[0]]} {pos[1:]}")
    return ""


def message(finding: dict[str, Any], camera: str, lang: str | None) -> str:
    t = tx(lang)
    kind = finding.get("kind")
    if kind == "car":
        return t["car"].format(cam=camera)
    return t["person"].format(cam=camera) + pos_text(finding.get("pos"), lang)


class PatrolWatch:
    """The rounds' notifications: one per finding, its "Forkert" answered on the same notification."""

    def __init__(self, hass: HomeAssistant, notifier) -> None:
        self.hass, self.notifier = hass, notifier
        self._shown: dict[str, list[dict[str, Any]]] = {}  # round -> its notifications' payloads

    @callback
    def alert(self, client, alert: dict[str, Any] | None) -> None:
        if not alert or not alert.get("id") or not (self.notifier and self.notifier.targets):
            return
        if alert["id"] in self._shown:
            return  # (told once)
        lang = self.hass.config.language
        camera = alert.get("name") or ((getattr(client, "devices", None) or {}).get(alert.get("sn")) or {}).get("name") or alert.get("sn") or ""
        payloads = [self._payload(alert["id"], f, camera, lang) for f in alert.get("findings") or [] if f.get("kind") in ("person", "car")]
        self._shown[alert["id"]] = payloads
        if len(self._shown) > KEEP:
            self._shown.pop(next(iter(self._shown)))
        for p in payloads:
            self.hass.async_create_task(self.notifier._notify(p))

    def _payload(self, rid: str, f: dict[str, Any], camera: str, lang: str | None) -> dict[str, Any]:
        from .fix import patrol_action
        from .visits import signed, visit_path

        i = int(f.get("i") or 0)
        data: dict[str, Any] = {"tag": f"eufy_nest_patrol_{rid}_{i}", "group": "eufy_nest_patrol", "push": {"thread-id": "eufy_nest_patrol"},
                                "actions": [patrol_action(rid, i, lang)]}
        if f.get("picture"):
            data["image"] = signed(self.hass, visit_path("visit", str(f["picture"])))
        return {"title": tx(lang)["title"], "message": message(f, camera, lang), "data": data}

    async def fixed(self, rid: str, i: int, msg: str) -> bool:
        """"Forkert" tapped: that notification says so, quietly, without its button."""
        from .visits import quiet

        for p in self._shown.get(rid, []):
            if p["data"]["tag"] != f"eufy_nest_patrol_{rid}_{i}":
                continue
            data = quiet({k: v for k, v in p["data"].items() if k != "actions"})
            await self.notifier._notify({"title": p["title"], "message": msg, "data": data})
            return True
        return False
