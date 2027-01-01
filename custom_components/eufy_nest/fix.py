""""Det var forkert" in the notifications: a correction button where EufyNest was SURE.

The teach buttons (teach.py) ask about unknown and "maybe" persons. Where EufyNest gave a sure answer, the notification
gets one or two of these instead (Android's 3 buttons in all - teach buttons and a ring's quick responses come first):
  - a sure name:            "Ikke Anna"           -> the page's "Ikke X?" (what this visit taught Anna taken back)
  - a car that drove/came:  "Bilen holdt stille"  -> the car stood parked: its spot learnt, no drive, no car on the visit
  - an animal:              "Ikke Felix" / "Ikke et dyr"
  - a line's notification:  "Forkert"             -> that crossing is none (lines.py)
  - a Natpatrulje finding:  "Forkert"             -> that place / that car spot isn't told again (patrol.py)
After the tap the same notification says "Rettet ✓" (no buttons), as teaching says "Lært: Mor ✓". The add-on keeps each
one in its corrections log.
"""

from __future__ import annotations

import logging
from typing import Any

from homeassistant.core import Event, HomeAssistant, callback

from .client import AddonError

_LOGGER = logging.getLogger(__name__)
FIX = "EUFYNEST_FIX"  # "EUFYNEST_FIX|<visit>|not|<name>" · "|parked" · "|animal|<i>|<name or empty>" · "|line|<line>|<at>"
#                      · "EUFYNEST_FIX|<patrol round>|patrol|<i>"
MAX_ACTIONS = 3  # Android's limit

TEXT = {
    "da": {"not": "Ikke {name}", "parked": "Bilen holdt stille", "not_animal": "Ikke et dyr", "wrong": "Forkert",
           "fixed": "Rettet ✓", "fixed_not": "Rettet ✓ – ikke {name}", "fixed_parked": "Rettet ✓ – bilen holdt stille",
           "fixed_animal": "Rettet ✓ – intet dyr", "fixed_line": "Rettet ✓ – ingen krydsning", "fixed_patrol": "Rettet ✓ – det fortæller jeg ikke igen",
           "failed": "Kunne ikke rettes"},
    "en": {"not": "Not {name}", "parked": "The car was parked", "not_animal": "Not an animal", "wrong": "Wrong",
           "fixed": "Fixed ✓", "fixed_not": "Fixed ✓ – not {name}", "fixed_parked": "Fixed ✓ – the car was parked",
           "fixed_animal": "Fixed ✓ – no animal", "fixed_line": "Fixed ✓ – no crossing", "fixed_patrol": "Fixed ✓ – I won't tell that again",
           "failed": "Couldn't be fixed"},
}


def t(lang: str | None) -> dict[str, str]:
    return TEXT.get((lang or "en")[:2], TEXT["en"])


def sure_names(visit: dict[str, Any]) -> list[str]:
    """The names EufyNest gave by itself and was sure of (never a "maybe", never one the owner gave)."""
    out: list[str] = []
    for p in visit.get("people") or []:
        n = p.get("name")
        if n and not p.get("maybe") and p.get("source") != "manual" and n not in out:
            out.append(n)
    return out


def car_moved(visit: dict[str, Any]) -> bool:
    """A car "kørte" or "kom" on this visit: a drive, or a car over a car line."""
    return bool(visit.get("drove") or visit.get("car_moves"))


def visit_actions(visit: dict[str, Any], lang: str | None, room: int = MAX_ACTIONS) -> list[dict[str, str]]:
    """The visit notification's correction buttons, at most `room`: one of each kind first (the first sure name, the car,
    the animal), then the other sure names."""
    if room <= 0:
        return []
    tx, vid = t(lang), visit["id"]
    names = sure_names(visit)
    first: list[dict[str, str]] = []
    if names:
        first.append({"action": f"{FIX}|{vid}|not|{names[0]}", "title": tx["not"].format(name=names[0])[:40]})
    if car_moved(visit):
        first.append({"action": f"{FIX}|{vid}|parked", "title": tx["parked"]})
    animals = visit.get("animals") or []
    named = next(((i, a) for i, a in enumerate(animals) if a.get("name") and not a.get("maybe")), None)
    if named:
        first.append({"action": f"{FIX}|{vid}|animal|{named[0]}|{named[1]['name']}", "title": tx["not"].format(name=named[1]["name"])[:40]})
    elif "animal" in (visit.get("labels") or []) and not any(a.get("name") for a in animals):
        first.append({"action": f"{FIX}|{vid}|animal|0|", "title": tx["not_animal"]})
    rest = [{"action": f"{FIX}|{vid}|not|{n}", "title": tx["not"].format(name=n)[:40]} for n in names[1:]]
    return (first + rest)[:room]


def line_action(visit_id: str, line_id: str, at: int | None, lang: str | None, car: bool = False) -> dict[str, str]:
    """A line notification's button: "Forkert" (a person's crossing) - "Bilen holdt stille" for a car over a car line."""
    tx = t(lang)
    if car:
        return {"action": f"{FIX}|{visit_id}|parked|line", "title": tx["parked"]}
    return {"action": f"{FIX}|{visit_id}|line|{line_id}|{int(at or 0)}", "title": tx["wrong"]}


def patrol_action(round_id: str, i: int, lang: str | None) -> dict[str, str]:
    """A Natpatrulje notification's button: "Forkert" (that finding was nothing)."""
    return {"action": f"{FIX}|{round_id}|patrol|{int(i)}", "title": t(lang)["wrong"]}


def parse(action: str) -> dict[str, Any] | None:
    """A button's action -> {visit, what, ...} (None: not ours)."""
    if not action.startswith(f"{FIX}|"):
        return None
    parts = action.split("|")
    if len(parts) < 3:
        return None
    vid, what = parts[1], parts[2]
    if what == "not" and len(parts) >= 4:
        return {"visit": vid, "what": "not", "name": "|".join(parts[3:])}
    if what == "parked":
        return {"visit": vid, "what": "parked", "line": len(parts) > 3}
    if what == "animal" and len(parts) >= 4:
        try:
            i = int(parts[3])
        except ValueError:
            return None
        return {"visit": vid, "what": "animal", "i": i, "name": "|".join(parts[4:]) or None}
    if what == "patrol" and len(parts) >= 4:
        try:
            return {"visit": vid, "what": "patrol", "i": int(parts[3])}
        except ValueError:
            return None
    if what == "line" and len(parts) >= 5:
        try:
            at = int(parts[4])
        except ValueError:
            return None
        return {"visit": vid, "what": "line", "line": parts[3], "at": at}
    return None


class Fixer:
    """The buttons' answers: the add-on corrects, the notification says so. One per config entry."""

    def __init__(self, hass: HomeAssistant, entry, notifier, linewatch=None, plates=None, patrol=None) -> None:
        self.hass, self.entry, self.notifier, self.linewatch, self.plates = hass, entry, notifier, linewatch, plates
        self.patrol = patrol  # (Natpatrulje's notifications - patrol.py)

    @callback
    def listen(self) -> None:
        self.entry.async_on_unload(self.hass.bus.async_listen("mobile_app_notification_action", self._event))

    async def _event(self, event: Event) -> None:
        a = parse(str(event.data.get("action") or ""))
        if a:
            await self.fix(a)

    async def fix(self, a: dict[str, Any]) -> bool:
        client = self.entry.runtime_data.client
        tx = t(self.hass.config.language)
        args = {k: v for k, v in a.items() if k in ("visit", "what", "name", "i", "line", "at") and v is not None}
        if a["what"] == "parked":
            args.pop("line", None)
        try:
            await client.call("fix", **args)
        except AddonError as err:
            _LOGGER.warning("EufyNest: the correction couldn't be made: %s", err)
            await self._tell(a, tx["failed"])
            return False
        if a["what"] == "parked" and self.plates is not None:
            self.plates.undrove(a["visit"])  # (the drive it kept for the car goes too)
        msg = {"not": tx["fixed_not"].format(name=a.get("name") or ""), "parked": tx["fixed_parked"],
               "animal": tx["fixed"] if a.get("name") else tx["fixed_animal"], "line": tx["fixed_line"],
               "patrol": tx["fixed_patrol"]}.get(a["what"], tx["fixed"])
        await self._tell(a, msg)
        return True

    async def _tell(self, a: dict[str, Any], msg: str) -> None:
        """The notification the button was on, with the answer: a line's (lines.py), a patrol's (patrol.py) or the visit's."""
        if a["what"] == "patrol":
            if self.patrol is not None:
                await self.patrol.fixed(a["visit"], int(a.get("i") or 0), msg)
            return
        if a["what"] == "line" or (a["what"] == "parked" and a.get("line")):
            if self.linewatch is not None:
                await self.linewatch.fixed(a["visit"], msg, a["line"] if a["what"] == "line" else None)
            return
        self.notifier.notes[a["visit"]] = msg
        if len(self.notifier.notes) > 50:
            self.notifier.notes.pop(next(iter(self.notifier.notes)))
        await self.notifier.replace(a["visit"], msg)
