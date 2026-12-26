"""Teaching faces from the notification - the user never opens CompreFace.

A visit with an unknown or a "maybe" person (faces on - the built-in engine needs nothing more) gets buttons on its notification: "Det er <navn>" and
"Ukendt". A name teaches that visit's best face to that person (teach_face: the built-in engine, and CompreFace when set) and the same notification says "Lært: Mor ✓".
"Ukendt" only clears the notification - nothing is taught or kept.

Android shows at most 3 buttons: up to 2 names are all shown with "Ukendt"; with more names, 2 at a time (the "maybe"
guess first, then whoever is taught most) and "Flere navne", which shows the next 2 in the same notification - the last
page has "Ukendt". (It opened Home Assistant before, where nothing could be picked: with 7 names the right one was missing.)

A small count per person - pictures taught, and how many at night - so it can say when a few more would help (about 5, and
at least one at night: the cameras see in black and white then).
"""

from __future__ import annotations

from datetime import datetime
import logging
from typing import Any

from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .client import AddonError
from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)
TEACH, UNKNOWN, MORE = "EUFYNEST_TEACH", "EUFYNEST_UNKNOWN", "EUFYNEST_MORE"
ENOUGH, ENOUGH_NIGHT = 5, 1
MAX_ACTIONS = 3  # Android's limit

TEXT = {
    "da": {"is": "{name}", "unknown": "Ukendt", "others": "Flere…", "ask": "Hvem er det?", "learnt": "Lært: {name} ✓",
           "count": "lært {n} billeder ({night} om natten)", "more": "flere billeder hjælper - også om natten"},
    "en": {"is": "{name}", "unknown": "Unknown", "others": "More…", "ask": "Who is it?", "learnt": "Learnt: {name} ✓",
           "count": "learnt {n} pictures ({night} at night)", "more": "more pictures help - also at night"},
}


def t(lang: str | None) -> dict[str, str]:
    return TEXT.get((lang or "en")[:2], TEXT["en"])


def is_night(when: datetime) -> bool:
    """Night by the clock (20-07): the cameras film in black and white with infrared then."""
    h = dt_util.as_local(when).hour
    return h >= 20 or h < 7


HINT = {"da": "Ansigter kan ikke læres endnu: slå 'Hent klip' og 'Genkend' til i EufyNest-appens Konfiguration.",
        "en": "Faces can't be taught yet: turn on 'Fetch clips' and 'Recognise' in the EufyNest app's Configuration."}


def can_teach(caps: dict[str, Any], options: dict[str, Any]) -> bool:
    """A face engine that can really learn: the built-in one (needs clips + detection in the add-on), or CompreFace (needs
    the person crops - clips + detection - and its address and key)."""
    engines = options.get("face_engines") or "builtin"
    cf = bool(options.get("compreface_url") and options.get("compreface_key")) and engines != "builtin" and caps.get("face_crops")
    builtin = engines != "compreface" and caps.get("face_builtin")
    return bool(options.get("faces") and (builtin or cf))


def needs_teaching(visit: dict[str, Any]) -> bool:
    people = visit.get("people") or []
    return any(not p.get("name") or p.get("maybe") for p in people)


def actions(visit: dict[str, Any], household: list[str], counts: dict[str, dict[str, int]], lang: str | None,
            page: int = 0) -> list[dict[str, str]]:
    """The notification's buttons for a visit with an unknown or maybe person - never more than Android's 3. With more
    than 2 names: 2 per page and "Flere navne" to the next; the last page (1-2 names) has "Ukendt"."""
    tx = t(lang)
    vid = visit["id"]
    guesses = [p["name"] for p in visit.get("people") or [] if p.get("maybe") and p.get("name") in household]
    ranked = guesses + sorted((n for n in household if n not in guesses), key=lambda n: (-(counts.get(n) or {}).get("total", 0), n))
    if not ranked:
        return []
    out = []
    if len(ranked) <= MAX_ACTIONS - 1:
        out = [{"action": f"{TEACH}|{vid}|{n}", "title": tx["is"].format(name=n)} for n in ranked]
        out.append({"action": f"{UNKNOWN}|{vid}", "title": tx["unknown"]})
    else:
        per = MAX_ACTIONS - 1
        pages = (len(ranked) + per - 1) // per
        page = page % pages
        names = ranked[page * per:(page + 1) * per]
        out = [{"action": f"{TEACH}|{vid}|{n}", "title": tx["is"].format(name=n)} for n in names]
        if page + 1 < pages:
            out.append({"action": f"{MORE}|{vid}|{page + 1}", "title": tx["others"]})
        else:
            out.append({"action": f"{UNKNOWN}|{vid}", "title": tx["unknown"]})
    return out[:MAX_ACTIONS]


def count_text(c: dict[str, int] | None, lang: str | None) -> str:
    c = c or {}
    return t(lang)["count"].format(n=c.get("total", 0), night=c.get("night", 0))


def wants_more(c: dict[str, int] | None) -> bool:
    c = c or {}
    return c.get("total", 0) < ENOUGH or c.get("night", 0) < ENOUGH_NIGHT


class Teacher:
    """The buttons' answers: teach (and count), or forget. One per config entry."""

    def __init__(self, hass: HomeAssistant, entry) -> None:
        self.hass, self.entry = hass, entry
        self.store = Store(hass, 1, f"{DOMAIN}.taught_{entry.entry_id}")
        self.counts: dict[str, dict[str, int]] = {}

    async def load(self) -> None:
        self.counts = dict((await self.store.async_load() or {}).get("counts") or {})

    def household(self) -> list[str]:
        """The household's names: typed in the options, and the names of the Home Assistant people linked there."""
        o = self.entry.options
        names = [n.strip() for n in o.get("household") or [] if n and n.strip()]
        for eid in o.get("household_persons") or []:
            st = self.hass.states.get(eid)
            n = (st.attributes.get("friendly_name") if st else None) or eid.split(".", 1)[-1].replace("_", " ").title()
            if n not in names:
                names.append(n)
        return names

    @callback
    def listen(self) -> None:
        self.entry.async_on_unload(self.hass.bus.async_listen("mobile_app_notification_action", self._event))

    async def _event(self, event: Event) -> None:
        action = str(event.data.get("action") or "")
        if action.startswith(f"{TEACH}|"):
            _, vid, name = action.split("|", 2)
            await self.teach(vid, name)
        elif action.startswith(f"{UNKNOWN}|"):
            await self.forget(action.split("|", 1)[1])
        elif action.startswith(f"{MORE}|"):
            _, vid, page = action.split("|", 2)
            await self.more(vid, int(page) if page.isdigit() else 0)

    async def more(self, vid: str, page: int) -> bool:
        """"Flere navne": the same notification again, quietly, with the next names."""
        rt = self.entry.runtime_data
        visit = rt.client.visits.get(vid)
        if visit is None:
            return False
        acts = actions(visit, self.household(), self.counts, self.hass.config.language, page)
        await rt.notifier.reshow(vid, acts)
        return True

    async def teach(self, vid: str, name: str) -> bool:
        client = self.entry.runtime_data.client
        visit = client.visits.get(vid)
        if visit is None or name not in self.household():
            return False
        if not can_teach(client.capabilities, self.entry.options):
            # nothing in the add-on can learn: say what to turn on, instead of a line in the log nobody reads
            from homeassistant.components import persistent_notification

            msg = HINT.get((self.hass.config.language or "en")[:2], HINT["en"])
            persistent_notification.async_create(self.hass, msg, title="EufyNest", notification_id="eufy_nest_teach")
            await self.entry.runtime_data.notifier.replace(vid, msg)
            return False
        try:
            await client.call("teach_face", visit=vid, name=name)
        except AddonError as err:
            _LOGGER.warning("EufyNest: couldn't teach %s: %s", name, err)
            return False
        when = dt_util.utc_from_timestamp((visit.get("start") or 0) / 1000) if visit.get("start") else dt_util.utcnow()
        c = self.counts.setdefault(name, {"total": 0, "night": 0})
        c["total"] += 1
        c["night"] += 1 if is_night(when) else 0
        self.store.async_delay_save(lambda: {"counts": self.counts}, 1)
        tx = t(self.hass.config.language)
        msg = tx["learnt"].format(name=name) + f" - {count_text(c, self.hass.config.language)}"
        if wants_more(c):
            msg += f" - {tx['more']}"
        await self.entry.runtime_data.notifier.replace(vid, msg)
        return True

    def forget_person(self, name: str) -> None:
        """forget_face: their count goes with their prints."""
        if self.counts.pop(name, None) is not None:
            self.store.async_delay_save(lambda: {"counts": self.counts}, 1)

    async def forget(self, vid: str) -> None:
        """'Ukendt': the notification goes - nothing is taught, nothing kept."""
        await self.entry.runtime_data.notifier.clear(vid)
