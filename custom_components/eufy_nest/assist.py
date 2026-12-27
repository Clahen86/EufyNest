"""Ask Assist: "Hvem var ved døren i dag?", "Hvornår kom Bo hjem?", "Har postbudet været her?", "Er der nogen ved døren?".

Each question is an intent (EufyNestWhoAtDoor, EufyNestWhenHome, EufyNestPost, EufyNestAnyoneAtDoor) with its own
handler, and its Danish and English sentences are registered with Assist's built-in agent the way the conversation
trigger does it - nothing written to the configuration folder. Answers are short, in the asker's language.
"""

from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import intent
from homeassistant.util import dt as dt_util

from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)

SENTENCES = {
    "EufyNestWhoAtDoor": [
        "hvem (var|har været) ved [hoved]døren [i dag]", "hvem har ringet på [i dag]", "hvem har været her i dag",
        "who (was|has been) at the [front] door [today]", "who rang the [door]bell [today]", "who has been here today",
    ],
    "EufyNestWhenHome": [
        "hvornår kom {name} hjem [i dag]", "hvornår er {name} kommet hjem",
        "when did {name} (get|come) home [today]",
    ],
    "EufyNestPost": [
        "har (postbudet|posten|pakkebudet|budet|postmanden) været her [i dag]", "er posten kommet [i dag]", "hvornår kommer posten",
        "has the (postman|mailman|post|mail|courier|delivery) (been|come) [today]", "when does the (post|mail) come",
    ],
    "EufyNestAnyoneAtDoor": [
        "er der nogen ved [hoved]døren [nu]", "står der nogen ved døren [nu]",
        "is (anyone|someone|somebody) at the [front] door [now]",
    ],
}

T = {
    "da": {
        "and": "og", "unknown1": "en ukendt", "unknownN": "{n} ukendte", "at_door": "I dag har {w} været ved døren. Senest kl. {t}.",
        "nobody_today": "Ingen har været ved døren i dag.", "home_at": "{n} kom hjem kl. {t}.", "seen_at": "{n} blev sidst set kl. {t} ved {c}.",
        "not_seen": "{n} er ikke set i dag.", "who_is": "Det navn kender jeg ikke.",
        "post_came": "Ja, posten kom kl. {t}.", "post_not_yet": "Nej, ikke endnu. Den kommer nok mellem {a} og {b}.",
        "post_no": "Nej, ikke i dag.", "post_when": "Posten kommer nok mellem {a} og {b}.", "post_unknown": "Det ved jeg ikke endnu – jeg skal se posten et par gange mere.",
        "door_yes": "Ja, {w} ved {c} lige nu.", "door_no": "Nej, der er ingen ved døren.", "someone": "der er nogen", "unknown_person": "en ukendt person",
        "is": "er",
    },
    "en": {
        "and": "and", "unknown1": "one unknown person", "unknownN": "{n} unknown people", "at_door": "Today {w} came to the door. Last at {t}.",
        "nobody_today": "Nobody has been at the door today.", "home_at": "{n} came home at {t}.", "seen_at": "{n} was last seen at {t} at the {c}.",
        "not_seen": "{n} hasn't been seen today.", "who_is": "I don't know that name.",
        "post_came": "Yes, the post came at {t}.", "post_not_yet": "Not yet. It usually comes between {a} and {b}.",
        "post_no": "No, not today.", "post_when": "The post usually comes between {a} and {b}.", "post_unknown": "I don't know yet – I need to see the post a few more times.",
        "door_yes": "Yes, {w} at the {c} right now.", "door_no": "No, there's nobody at the door.", "someone": "someone is", "unknown_person": "an unknown person",
        "is": "is",
    },
}


def _t(lang: str | None) -> dict[str, str]:
    return T.get((lang or "en")[:2], T["en"])


def _clock(when, lang: str | None) -> str:
    return dt_util.as_local(when).strftime("%H.%M" if (lang or "")[:2] == "da" else "%H:%M")


def _join(names: list[str], lang: str | None) -> str:
    return f"{', '.join(names[:-1])} {_t(lang)['and']} {names[-1]}" if len(names) > 1 else (names[0] if names else "")


def _entries(hass: HomeAssistant) -> list:
    return list(hass.config_entries.async_loaded_entries(DOMAIN))


def _visits(hass: HomeAssistant) -> list[dict[str, Any]]:
    out = []
    for e in _entries(hass):
        out += list(e.runtime_data.client.visits.values())
    return sorted(out, key=lambda v: v.get("start") or 0)


def _at(v: dict[str, Any]):
    return dt_util.utc_from_timestamp((v.get("start") or 0) / 1000)


def _has_person(v: dict[str, Any]) -> bool:
    return bool(v.get("people")) or "person" in (v.get("labels") or []) or "person" in (v.get("kinds") or []) or bool(v.get("rang"))


def who_at_door(hass: HomeAssistant, lang: str | None, now=None) -> str:
    t, now = _t(lang), dt_util.as_local(now or dt_util.now())
    today = [v for v in _visits(hass) if dt_util.as_local(_at(v)).date() == now.date() and _has_person(v)]
    if not today:
        return t["nobody_today"]
    names: list[str] = []
    unknown = 0
    for v in today:
        people = v.get("people") or []
        for p in people:
            if p.get("name") and not p.get("maybe"):
                if p["name"] not in names:
                    names.append(p["name"])
            else:
                unknown += 1
        if not people:
            unknown += 1
    parts = names + ([t["unknown1"] if unknown == 1 else t["unknownN"].format(n=unknown)] if unknown else [])
    return t["at_door"].format(w=_join(parts, lang), t=_clock(_at(today[-1]), lang))


def when_home(hass: HomeAssistant, lang: str | None, name: str, now=None) -> str:
    t, now = _t(lang), dt_util.as_local(now or dt_util.now())
    known = set()
    for e in _entries(hass):
        known.update(e.runtime_data.teacher.household() if e.runtime_data.teacher else [])
    who = next((n for n in known if n.lower() == str(name or "").strip().lower()), None)
    if not who:
        return t["who_is"]
    # the presence tracker's comings and goings first, then the last visit with the name
    for st in hass.states.async_all("device_tracker"):
        if st.attributes.get("person") == who and "(EufyNest)" in str(st.attributes.get("friendly_name") or ""):
            for c in reversed(st.attributes.get("changes") or []):
                at = dt_util.parse_datetime(str(c.get("when") or ""))
                if c.get("home") and at and dt_util.as_local(at).date() == now.date():
                    return t["home_at"].format(n=who, t=_clock(at, lang))
    for v in reversed(_visits(hass)):
        if dt_util.as_local(_at(v)).date() == now.date() and any(p.get("name") == who and not p.get("maybe") for p in v.get("people") or []):
            cam = ((v.get("cameras") or [{}])[-1]).get("name") or ""
            return t["seen_at"].format(n=who, t=_clock(_at(v), lang), c=cam)
    return t["not_seen"].format(n=who)


def post_answer(hass: HomeAssistant, lang: str | None, now=None) -> str:
    t = _t(lang)
    from .post import hour_text

    for e in _entries(hass):
        p = e.runtime_data.post
        if not p:
            continue
        came = p.came_today(now)
        if came:
            return t["post_came"].format(t=_clock(came, lang))
        x = p.expected(now)
        if not x:
            return t["post_unknown"]
        nowl = dt_util.as_local(now or dt_util.now())
        if nowl.hour < x["to"]:
            return t["post_not_yet"].format(a=hour_text(x["from"], lang), b=hour_text(x["to"], lang))
        return t["post_no"]
    return t["post_unknown"]


def anyone_at_door(hass: HomeAssistant, lang: str | None, now=None) -> str:
    t, now = _t(lang), dt_util.as_local(now or dt_util.now())
    for v in reversed(_visits(hass)):
        recent = now - dt_util.as_local(dt_util.utc_from_timestamp((v.get("end") or v.get("start") or 0) / 1000)) < timedelta(minutes=2)
        if (v.get("open") or recent) and _has_person(v):
            names = [p["name"] for p in v.get("people") or [] if p.get("name") and not p.get("maybe")]
            cam = ((v.get("cameras") or [{}])[-1]).get("name") or ""
            who = f"{_join(names, lang)} {t['is']}" if names else (f"{t['unknown_person']} {t['is']}" if v.get("people") else t["someone"])
            return t["door_yes"].format(w=who, c=cam)
    return t["door_no"]


class _Handler(intent.IntentHandler):
    def __init__(self, intent_type: str, fn, slots: dict | None = None) -> None:
        self.intent_type = intent_type
        self._fn = fn
        self._slots = slots or {}

    @property
    def slot_schema(self) -> dict | None:
        return self._slots or None

    async def async_handle(self, intent_obj: intent.Intent) -> intent.IntentResponse:
        hass, lang = intent_obj.hass, intent_obj.language
        name = (intent_obj.slots.get("name") or {}).get("value")
        speech = self._fn(hass, lang, name) if "name" in self._slots else self._fn(hass, lang)
        r = intent_obj.create_response()
        r.async_set_speech(speech)
        return r


@callback
def register(hass: HomeAssistant) -> None:
    """The intents (once) and their sentences with Assist's built-in agent (when the conversation integration is there)."""
    if hass.data.get(f"{DOMAIN}_assist"):
        return
    import voluptuous as vol
    from homeassistant.helpers import config_validation as cv

    handlers = {
        "EufyNestWhoAtDoor": lambda h, lang: who_at_door(h, lang),
        "EufyNestWhenHome": lambda h, lang, name: when_home(h, lang, name),
        "EufyNestPost": lambda h, lang: post_answer(h, lang),
        "EufyNestAnyoneAtDoor": lambda h, lang: anyone_at_door(h, lang),
    }
    for kind, fn in handlers.items():
        intent.async_register(hass, _Handler(kind, fn, {vol.Required("name"): cv.string} if kind == "EufyNestWhenHome" else None))
    unsubs = []
    try:
        from homeassistant.components.conversation.agent_manager import get_agent_manager

        manager = get_agent_manager(hass)
        for kind, sentences in SENTENCES.items():

            async def answer(user_input, result, kind=kind) -> str | None:
                slots = {"name": {"value": e.text.strip()}} if (e := (result.entities or {}).get("name")) else {}
                r = await intent.async_handle(hass, DOMAIN, kind, slots, language=user_input.language)
                return r.speech.get("plain", {}).get("speech")

            unsubs.append(manager.register_trigger(sentences, answer))
    except Exception as err:  # noqa: BLE001 - Assist's internals moved: the intents still work for other agents
        _LOGGER.warning("EufyNest: Assist sentences not registered: %s", err)
    hass.data[f"{DOMAIN}_assist"] = unsubs
