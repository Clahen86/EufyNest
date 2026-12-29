"""Teaching faces from the notification - the user never opens CompreFace.

A visit with an unknown or a "maybe" person - or someone there and nobody named - gets three buttons on its notification
(Android's limit): the most likely name, "Vælg…" and "Ukendt". A name teaches that visit's face to that
person (teach_face: the built-in engine, and CompreFace when set) and the same notification says "Lært: Mor ✓".
"Vælg…" opens EufyNest's own page at that visit: its face and ALL the household's names as big buttons, plus "Ny person…".
"Ukendt" only clears the notification - nothing is taught or kept. Without a usable face a name still names the visit, and
the notification says the face couldn't be learnt from it.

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
TEACH, UNKNOWN, PERSON = "EUFYNEST_TEACH", "EUFYNEST_UNKNOWN", "EUFYNEST_PERSON"
ENOUGH, ENOUGH_NIGHT = 5, 1
MAX_ACTIONS = 3  # Android's limit

TEXT = {
    "da": {"is": "{name}", "unknown": "Ukendt", "pick": "Vælg…", "no_face": "Kunne ikke finde et ansigt i klippet",
           "named": "Sat til {name} – ansigtet kunne ikke læres fra dette besøg", "ask": "Hvem er det?", "learnt": "Lært: {name} ✓",
           "count": "lært {n} billeder ({night} om natten)", "more": "flere billeder hjælper - også om natten",
           "who_in": "Hvem er i den {colour} ramme?", "colours": ["røde", "blå", "gule", "grønne"], "all_named": "Navngivet: {names} ✓"},
    "en": {"is": "{name}", "unknown": "Unknown", "pick": "Choose…", "no_face": "Couldn't find a face in the clip",
           "named": "Set to {name} – the face couldn't be learnt from this visit", "ask": "Who is it?", "learnt": "Learnt: {name} ✓",
           "count": "learnt {n} pictures ({night} at night)", "more": "more pictures help - also at night",
           "who_in": "Who is in the {colour} frame?", "colours": ["red", "blue", "yellow", "green"], "all_named": "Named: {names} ✓"},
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
    """An unknown or "maybe" face - or someone was there (Eufy's person, or a ring) and nobody is named yet."""
    if group_next(visit) is not None:
        return True  # several persons, one without a name yet (the red one, the blue one …)
    people = visit.get("people") or []
    if people:
        return any(not p.get("name") or p.get("maybe") for p in people)
    return "person" in (visit.get("kinds") or []) or "person" in (visit.get("labels") or []) or bool(visit.get("rang"))


def panel_uri(hass: HomeAssistant, slug: str | None, vid: str) -> str | None:
    """EufyNest's own page (the add-on's sidebar panel) opened at one visit. Supervisor registers the panel at /<slug>; the
    page reads ?eufynest_visit= from Home Assistant's address (it's opened in a frame of the same origin)."""
    if not slug:
        return None
    from homeassistant.components.frontend import DATA_PANELS

    panels = hass.data.get(DATA_PANELS) or {}
    base = f"/{slug}" if slug in panels or not panels else f"/hassio/ingress/{slug}"
    return f"{base}?eufynest_visit={vid}"


def group_next(visit: dict[str, Any]) -> int | None:
    """Several persons in one frame and no face found: the first person (red, blue …) without a name, else None. A box the
    add-on saw as an animal (kinds, from 0.26; none: all persons) is never asked here - animals are named on the page."""
    g = visit.get("group") or {}
    if (g.get("n") or 0) < 2 or visit.get("face_names"):
        return None
    kinds = g.get("kinds") or []
    return next((i for i, n in enumerate(g.get("names") or []) if not n and (kinds[i] if i < len(kinds) else "person") == "person"), None)


def ask_text(visit: dict[str, Any], lang: str | None) -> str:
    """The question under the notification: "Hvem er i den røde ramme?" for a group, else "Hvem er det?"."""
    tx = t(lang)
    i = group_next(visit)
    return tx["ask"] if i is None else tx["who_in"].format(colour=tx["colours"][min(i, len(tx["colours"]) - 1)])


def actions(visit: dict[str, Any], household: list[str], counts: dict[str, dict[str, int]], lang: str | None,
            uri: str | None = None) -> list[dict[str, str]]:
    """The notification's buttons: only for a visit with an unknown or maybe person AND a usable face. The most likely name,
    "Vælg…" (the page, at this visit: every name there) and "Ukendt" - never more than Android's 3."""
    # (no usable face: the buttons still name the visit - "Det er Mor" sets it, without teaching a face)
    tx = t(lang)
    vid = visit["id"]
    if (i := group_next(visit)) is not None:
        # who is in the red frame: the names not given yet, the most taught first - and "Vælg…" for the rest
        taken = set(n for n in (visit.get("group") or {}).get("names") or [] if n)
        left = sorted((n for n in household if n not in taken), key=lambda n: (-(counts.get(n) or {}).get("total", 0), n))
        out = [{"action": f"{PERSON}|{vid}|{i}|{n}", "title": tx["is"].format(name=n)} for n in left[:MAX_ACTIONS - (1 if uri else 0)]]
        if uri:
            out.append({"action": "URI", "title": tx["pick"], "uri": uri})
        return out[:MAX_ACTIONS] if left else []
    guesses = [p["name"] for p in visit.get("people") or [] if p.get("maybe") and p.get("name") in household]
    ranked = guesses + sorted((n for n in household if n not in guesses), key=lambda n: (-(counts.get(n) or {}).get("total", 0), n))
    if not ranked and not uri:
        return []
    if uri:
        out = [{"action": f"{TEACH}|{vid}|{n}", "title": tx["is"].format(name=n)} for n in ranked[:1]]
        out.append({"action": "URI", "title": tx["pick"], "uri": uri})
    else:
        out = [{"action": f"{TEACH}|{vid}|{n}", "title": tx["is"].format(name=n)} for n in ranked[:MAX_ACTIONS - 1]]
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
        elif action.startswith(f"{PERSON}|"):
            _, vid, idx, name = action.split("|", 3)
            await self.name_person(vid, int(idx), name)

    async def name_person(self, vid: str, index: int, name: str) -> bool:
        """One person of several (the red one …) named: the next one is asked in the same notification, or all are said."""
        client = self.entry.runtime_data.client
        try:
            res = await client.call("name_person", visit=vid, index=index, name=name)
        except AddonError as err:
            _LOGGER.warning("EufyNest: couldn't name the person: %s", err)
            return False
        names = list(res.get("names") or [])
        notifier = self.entry.runtime_data.notifier
        lang = self.hass.config.language
        if res.get("next") is not None:
            group = {"n": len(names), "names": names, "kinds": list(res.get("kinds") or [])}
            visit = {**(client.visits.get(vid) or {"id": vid}), "id": vid, "face_names": [], "group": group}
            acts = actions(visit, self.household(), self.counts, lang, panel_uri(self.hass, client.slug, vid))
            await notifier.ask(vid, ask_text(visit, lang), acts)
        else:
            await notifier.replace(vid, t(lang)["all_named"].format(names=", ".join(n for n in names if n)))
        return True

    def recount(self, wrong: str | None, right: str | None) -> None:
        """A wrong name undone: one picture less for `wrong`, one more for `right`."""
        if wrong and wrong in self.counts:
            c = self.counts[wrong]
            c["total"] = max(0, c.get("total", 0) - 1)
            c["night"] = min(c.get("night", 0), c["total"])
        if right:
            c = self.counts.setdefault(right, {"total": 0, "night": 0})
            c["total"] += 1
        self.store.async_delay_save(lambda: {"counts": self.counts}, 1)

    async def teach(self, vid: str, name: str, new: bool = False, face: int | None = None) -> bool:
        """-> taught or not; why not in self.last_error ("no_face", "no_visit", "not_household", "failed", "no_engine")."""
        self.last_error = None
        client = self.entry.runtime_data.client
        visit = client.visits.get(vid)
        if visit is None:
            self.last_error = "no_visit"
            return False
        if name not in self.household() and not new:
            self.last_error = "not_household"
            return False
        if not can_teach(client.capabilities, self.entry.options):
            # nothing in the add-on can learn: say what to turn on, instead of a line in the log nobody reads
            from homeassistant.components import persistent_notification

            msg = HINT.get((self.hass.config.language or "en")[:2], HINT["en"])
            persistent_notification.async_create(self.hass, msg, title="EufyNest", notification_id="eufy_nest_teach")
            await self.entry.runtime_data.notifier.replace(vid, msg)
            self.last_error = "no_engine"
            return False
        try:
            res = await client.call("teach_face", visit=vid, name=name, **({"face": int(face)} if face is not None else {}))
        except AddonError as err:
            if "no face" in str(err):
                # said where it was asked: the notification (and the page) - not only a line in the log
                self.last_error = "no_face"
                await self.entry.runtime_data.notifier.replace(vid, t(self.hass.config.language)["no_face"])
                return False
            _LOGGER.warning("EufyNest: couldn't teach %s: %s", name, err)
            self.last_error = "failed"
            return False
        if (res or {}).get("named"):
            # no face to learn from: the visit is named, nothing taught (and not counted)
            self.last_error = "named_only"
            await self.entry.runtime_data.notifier.replace(vid, t(self.hass.config.language)["named"].format(name=name))
            return True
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
