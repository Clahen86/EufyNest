"""Grænser 2.0 in Home Assistant: the add-on's lines (drawn on its page) notify from here.

The add-on tells every line (client.lines: kind, name, camera, notify {on, targets}, persons, dir, night_only, a count
line's today) and, per visit, each person track's crossings of the alert/kids/count lines (person_tracks[].lines) and the
cars over a car line (car_moves). Here:
  alert  one notification per person crossing (its direction; only at night when asked), with the visit's picture - the
         same notification updated quietly when the name is read afterwards
  kids   one notification when one of the chosen persons crosses outwards (once per visit and person)
  car    a notification when the car drives out / comes home, when the line asks for one
and the one-time suggestion of the drive's line ("Jeg har fundet jeres udkørsel – se forslaget"), with "Brug den" /
"Nej tak". Phones: the line's own, else the integration's notification phones. Presence never reads any of this.
"""

from __future__ import annotations

import logging
from typing import Any

from homeassistant.core import HomeAssistant, callback
from homeassistant.util import dt as dt_util

_LOGGER = logging.getLogger(__name__)
ACTION = "EUFYNEST_BD"  # a notification button: "EUFYNEST_BD|use" / "EUFYNEST_BD|no"
KEEP = 200

TEXT = {
    "da": {"title": "Grænse", "someone": "En person", "guest": "gæst", "out": "ud", "in": "ind",
           "alert": "{who} gik {dir} over {line}", "kids": "{who} gik ud over {line}",
           "car_out": "{car} kørte ud over {line}", "car_in": "{car} kom hjem over {line}", "car": "Bilen",
           "kinds": {"home": "Hjemme/ude", "alert": "Besked", "kids": "Børn", "car": "Bil", "count": "Tæller"},
           "suggest_title": "EufyNest", "suggest": "Jeg har fundet jeres udkørsel – se forslaget",
           "use": "Brug den", "no": "Nej tak", "used": "Stregen er sat ✓", "refused": "Fint – jeg spørger ikke igen"},
    "en": {"title": "Boundary", "someone": "Someone", "guest": "guest", "out": "out", "in": "in",
           "alert": "{who} went {dir} over {line}", "kids": "{who} went out over {line}",
           "car_out": "{car} drove out over {line}", "car_in": "{car} came home over {line}", "car": "The car",
           "kinds": {"home": "Home/away", "alert": "Alert", "kids": "Kids", "car": "Car", "count": "Counter"},
           "suggest_title": "EufyNest", "suggest": "I found your way out – see the suggestion",
           "use": "Use it", "no": "No thanks", "used": "The line is set ✓", "refused": "Fine – I won't ask again"},
}


def tx(lang: str | None) -> dict[str, Any]:
    return TEXT.get((lang or "en")[:2], TEXT["en"])


def line_name(line: dict[str, Any], lang: str | None, cameras: dict[str, dict] | None = None) -> str:
    """The line's own name - or its kind and camera ("Besked – Indkørsel")."""
    if line.get("name"):
        return str(line["name"])
    kind = tx(lang)["kinds"].get(line.get("kind"), "")
    cam = ((cameras or {}).get(line.get("sn")) or {}).get("name")
    return f"{kind} – {cam}" if cam else kind


def wants(line: dict[str, Any] | None, direction: str, name: str | None = None, night: bool = False) -> bool:
    """Does this crossing fire the line's notification (as the add-on's lines.js wants())."""
    if not line or not line.get("enabled", True) or not (line.get("notify") or {}).get("on"):
        return False
    if line.get("night_only") and not night:
        return False
    kind, d = line.get("kind"), line.get("dir") or "both"
    if kind in ("alert", "car"):
        return d in ("both", direction)
    if kind == "kids":
        return direction == "out" and bool(name) and name in (line.get("persons") or [])
    return False


def crossings(visit: dict[str, Any]) -> list[dict[str, Any]]:
    """Every person track's crossings of the alert/kids/count lines: [{line, kind, dir, at, name, clip, first, sn}]."""
    out = []
    for t in visit.get("person_tracks") or []:
        for c in t.get("lines") or []:
            out.append({"line": c.get("id"), "kind": c.get("kind"), "dir": c.get("dir"), "at": c.get("at"),
                        "name": t.get("name") or t.get("like"), "clip": t.get("clip"), "first": t.get("first"), "sn": t.get("sn")})
    return out


def is_night(hass: HomeAssistant, at_ms: int | None) -> bool:
    """The sun down at that moment (Home Assistant's location) - without one: 22-7."""
    when = dt_util.utc_from_timestamp((at_ms or 0) / 1000) if at_ms else dt_util.utcnow()
    try:
        from homeassistant.helpers.sun import is_up

        return not is_up(hass, when)
    except Exception:  # noqa: BLE001 - no location: the clock
        h = dt_util.as_local(when).hour
        return h >= 22 or h < 7


class LineWatch:
    """The lines' notifications: each crossing once (the same one updated when its name comes), the suggestion once."""

    def __init__(self, hass: HomeAssistant, notifier, panel=None) -> None:
        self.hass, self.notifier = hass, notifier
        self.panel = panel  # (sn | None) -> the add-on's page opened at the lines (or None)
        self._sent: dict[tuple, str | None] = {}  # crossing -> the name it was sent with
        self._suggested = False
        self._shown: dict[str, list[dict[str, Any]]] = {}  # visit -> its line notifications ({line, car, targets, payload}): "Rettet ✓" 

    def targets(self, line: dict[str, Any]) -> list[str]:
        own = [t.removeprefix("notify.") for t in (line.get("notify") or {}).get("targets") or []]
        return own or list(self.notifier.targets if self.notifier else [])

    def _remember(self, key: tuple, name: str | None) -> None:
        self._sent[key] = name
        if len(self._sent) > KEEP:
            for old in list(self._sent)[:-KEEP]:
                self._sent.pop(old, None)

    @callback
    def visit(self, client, visit: dict[str, Any]) -> None:
        """A visit (new or changed): its crossings of the alert and kids lines, its cars over a car line."""
        lines = getattr(client, "lines", None) or {}
        if not lines:
            return
        lang = self.hass.config.language
        t = tx(lang)
        for c in crossings(visit):
            line = lines.get(c["line"])
            if not line or line.get("kind") not in ("alert", "kids"):
                continue
            if not wants(line, c["dir"], c["name"], is_night(self.hass, c["at"]) if line.get("night_only") else False):
                continue
            if line["kind"] == "kids":
                key = (visit["id"], line["id"], c["name"])
            else:
                key = (visit["id"], line["id"], c["clip"], c["first"], c["dir"])
            if key in self._sent and (self._sent[key] or not c["name"]):
                continue  # (sent - again only when the name came afterwards)
            update = key in self._sent
            self._remember(key, c["name"])
            who = c["name"] or t["someone"]
            if c["name"] and c["name"] in (getattr(self.notifier, "guests", None) or set()):
                who = f"{who} ({t['guest']})"  # ("Mormor (gæst) gik ud over Indkørsel")
            fmt = t["kids"] if line["kind"] == "kids" else t["alert"]
            msg = fmt.format(who=who, dir=t[c["dir"]] if c["dir"] in ("out", "in") else c["dir"],
                             line=line_name(line, lang, client.devices))
            self.hass.async_create_task(self._send(client, visit, line, msg, "_".join(str(x) for x in key[1:2] + key[3:4]), update, at=c["at"]))
        for m in visit.get("car_moves") or []:
            line = lines.get(m.get("line"))
            if not line or line.get("kind") != "car" or not wants(line, m.get("dir"), None, is_night(self.hass, m.get("at")) if line.get("night_only") else False):
                continue
            key = (visit["id"], line["id"], m.get("dir"), m.get("at"))
            if key in self._sent:
                continue
            self._remember(key, None)
            car = t["car"]
            if m.get("plate") and getattr(client, "plates", None) and client.plates.saved.get(m["plate"], {}).get("name"):
                car = client.plates.saved[m["plate"]]["name"]
            msg = t["car_out" if m.get("dir") == "out" else "car_in"].format(car=car, line=line_name(line, lang, client.devices))
            self.hass.async_create_task(self._send(client, visit, line, msg, f"{line['id']}_{m.get('dir')}", False, car=True))

    async def _send(self, client, visit: dict[str, Any], line: dict[str, Any], msg: str, tag: str, update: bool,
                    at: int | None = None, car: bool = False) -> None:
        from .fix import line_action
        from .visits import quiet, signed, summary

        data: dict[str, Any] = {"tag": f"eufy_nest_line_{visit['id']}_{tag}", "group": "eufy_nest_lines", "push": {"thread-id": "eufy_nest_lines"}}
        # "Det var forkert": "Forkert" on a person's crossing, "Bilen holdt stille" on a car's (fix.py)
        data["actions"] = [line_action(visit["id"], line["id"], at, self.hass.config.language, car=car)]
        info = summary(self.hass, client, visit)
        if info.get("picture"):
            data["image"] = signed(self.hass, info["picture"])
        if info.get("clips"):
            data["clickAction"] = data["url"] = signed(self.hass, info["clips"][-1])
        if update:
            data = quiet(data)
        payload = {"title": tx(self.hass.config.language)["title"], "message": msg, "data": data}
        shown = [x for x in self._shown.get(visit["id"], []) if x["payload"]["data"]["tag"] != data["tag"]]
        self._shown[visit["id"]] = [*shown, {"line": line["id"], "car": car, "targets": self.targets(line), "payload": payload}]
        if len(self._shown) > 50:
            self._shown.pop(next(iter(self._shown)))
        await self._notify(self.targets(line), payload)

    async def fixed(self, visit_id: str, message: str, line_id: str | None = None) -> int:
        """A correction made from a line's notification: it says so ("Rettet ✓"), quietly, without its button. line_id
        None: the visit's car-line notifications. -> how many were updated"""
        from .visits import quiet

        n = 0
        for x in self._shown.get(visit_id, []):
            if (line_id is None and not x["car"]) or (line_id is not None and (x["car"] or x["line"] != line_id)):
                continue
            data = quiet({k: v for k, v in x["payload"]["data"].items() if k != "actions"})
            await self._notify(x["targets"], {"title": x["payload"]["title"], "message": message, "data": data})
            n += 1
        return n

    async def _notify(self, targets: list[str], payload: dict[str, Any]) -> None:
        for target in targets:
            try:
                await self.hass.services.async_call("notify", target, payload, blocking=False)
            except Exception:  # noqa: BLE001 - one phone gone: the others still get it
                _LOGGER.warning("EufyNest: notify.%s failed", target)

    @callback
    def suggest(self, client, s: dict[str, Any] | None) -> None:
        """The one-time suggestion of the drive's line: one notification (never twice), with its two buttons."""
        if not s or s.get("sent") or self._suggested or not (self.notifier and self.notifier.targets):
            return
        self._suggested = True
        self.hass.async_create_task(self._suggest(client, s))

    async def _suggest(self, client, s: dict[str, Any]) -> None:
        from .client import AddonError

        t = tx(self.hass.config.language)
        data: dict[str, Any] = {"tag": "eufy_nest_line_suggest", "group": "eufy_nest",
                                "actions": [{"action": f"{ACTION}|use", "title": t["use"]}, {"action": f"{ACTION}|no", "title": t["no"]}]}
        url = self.panel(s.get("sn")) if self.panel else None
        if url:
            data["clickAction"] = data["url"] = url
        await self._notify(list(self.notifier.targets), {"title": t["suggest_title"], "message": t["suggest"], "data": data})
        try:
            await client.call("boundary_suggestion", answer="sent")
        except AddonError:
            pass

    async def pressed(self, client, action: str) -> bool:
        """A suggestion button on the phone: "use" makes the line, "no" never asks again - the notification says so."""
        from .client import AddonError
        from .visits import quiet

        if not action.startswith(f"{ACTION}|"):
            return False
        use = action.endswith("|use")
        try:
            await client.call("boundary_suggestion", answer="use" if use else "refuse")
        except AddonError as err:
            _LOGGER.warning("EufyNest: the suggested line couldn't be answered: %s", err)
            return True
        t = tx(self.hass.config.language)
        await self._notify(list(self.notifier.targets), {"title": t["suggest_title"], "message": t["used" if use else "refused"],
                                                          "data": quiet({"tag": "eufy_nest_line_suggest", "group": "eufy_nest"})})
        return True
