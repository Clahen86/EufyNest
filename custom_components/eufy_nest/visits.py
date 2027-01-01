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
from homeassistant.util import dt as dt_util

from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)
ID = re.compile(r"^[A-Za-z0-9-]{4,64}$")
LINK_LIFE = timedelta(hours=24)  # a link in a notification works this long (the clip may be gone sooner: clip_hours)
DEBOUNCE_S = 3  # the first notification goes this long after the visit begins - later changes never push it further out
MASK_AGAIN_S = 22  # (after something in an ignored area on the same visit: this much more to see where the next one is)
PICTURE_WAIT_S = 8  # without the visit's own picture yet, the first one waits for it this long at most (then goes without)

TEXT = {
    "da": {"title": "Besøg", "rang": "ringede på", "clip": "Tryk for klippet", "at": "ved", "and": "og", "maybe": "måske", "guest": "gæst",
           "unknown": "Ukendt person",
           "car_unknown": "Bil, ukendt plade", "likely": "sandsynligvis",
           "pkg_delivered": "Pakke leveret ved {c}", "pkg_taken": "Pakken ved {c} blev taget – ukendt person", "pkg_taken_by": "{n} tog pakken",
           "pkg_stranded": "Pakken ligger stadig ved {c}",
           "colours": {"white": "hvid", "black": "sort", "grey": "grå", "red": "rød", "blue": "blå", "green": "grøn", "yellow": "gul", "brown": "brun", "orange": "orange"},
           "labels": {"person": "Person", "car": "Bil", "bicycle": "Cykel", "motorcycle": "Motorcykel", "animal": "Dyr", "motion": "Bevægelse"}},
    "en": {"title": "Visit", "rang": "rang the bell", "clip": "Tap for the clip", "at": "at", "and": "and", "maybe": "maybe", "guest": "guest",
           "unknown": "Unknown person",
           "car_unknown": "Car, plate unknown", "likely": "probably",
           "pkg_delivered": "Package delivered at {c}", "pkg_taken": "The package at {c} was taken – unknown person", "pkg_taken_by": "{n} took the package",
           "pkg_stranded": "The package is still at {c}",
           "colours": {"white": "white", "black": "black", "grey": "grey", "red": "red", "blue": "blue", "green": "green", "yellow": "yellow", "brown": "brown", "orange": "orange"},
           "labels": {"person": "Person", "car": "Car", "bicycle": "Bicycle", "motorcycle": "Motorcycle", "animal": "Animal", "motion": "Motion"}},
}
NOTIFY_ON = ["person", "ring", "package"]  # the default: a person, a ring, a package (where a camera sees them) - not every bush

PACKAGE_KINDS = ("package_delivered", "package_taken", "package_stranded")


def package_known(visit: dict[str, Any]) -> list[str]:
    """Who took the package, when it is someone the house knows (a sure face, or "probably" from the clues)."""
    return [p["name"] for p in visit.get("people") or [] if p.get("name") and (not p.get("maybe") or p.get("source") == "hints")]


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
        ok = bool(m) and (m.group(2) == "mp4") == (kind == "clip")
        if ok and kind in ("clip", "visit", "group"):
            ok = bool(ID.match(m.group(1)))
        elif ok and kind == "face":  # (a face on a visit: <visit>_<n>)
            ok = bool(re.fullmatch(r"[A-Za-z0-9-]{4,64}_\d", m.group(1)))
        elif ok and kind == "person":  # (a person's newest learnt face)
            ok = 0 < len(m.group(1)) <= 60 and "/" not in m.group(1)
        else:
            ok = False
        if not ok:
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
        if kind == "clip":
            # the notification's tap link to a clip that was deleted (or has expired): said in words, not a bare 404
            lang = (hass.config.language or "en")[:2]
            text = "Klippet er slettet." if lang == "da" else "The clip has been deleted."
            return web.Response(status=404, content_type="text/html", charset="utf-8",
                                text=f'<!doctype html><meta name="viewport" content="width=device-width"><body style="font:18px system-ui;padding:24px">{text}</body>')
        return web.Response(status=404)


def summary(hass: HomeAssistant, client, visit: dict[str, Any]) -> dict[str, Any]:
    """What automations, the sensor and the notification see of a visit."""
    clips = visit.get("clips") or []
    return {
        "visit_id": visit["id"], "open": visit.get("open", False), "rang": visit.get("rang", False),
        "cameras": [c.get("name") or c.get("sn") for c in visit.get("cameras") or []],
        "kinds": visit.get("kinds") or [], "start": visit.get("start"), "end": visit.get("end"),
        # the visit's own picture only - never the camera's older one from a previous event (the add-on says when it's there)
        "picture": visit_path("visit", visit["id"]) if visit.get("picture") and visit.get("picture_ready", True) else None,
        "clips": [visit_path("clip", c["id"]) for c in clips],
        "labels": visit.get("labels") or [], "none": bool(visit.get("none")), "detected": visit.get("detected", 0),
        "detect_ms": visit.get("detect_ms", 0),
        # who it was (faces on): names - "maybe" for a weak match, None for an unknown face
        "people": [{"name": p.get("name"), "source": p.get("source"), "confidence": p.get("confidence"), "maybe": bool(p.get("maybe"))}
                   for p in visit.get("people") or []],
        "names": [p["name"] for p in visit.get("people") or [] if p.get("name") and not p.get("maybe")],
        # cars: a saved one with its name; an unknown plate never appears here (attributes are written to disk)
        "cars": (client.plates.cars_of(visit) if client is not None and getattr(client, "plates", None) else []),
    }


def worth(visit: dict[str, Any], on: list[str], unknown_animal: bool = False) -> bool:
    """Is this visit one the user wants to hear about? person / car / animal / ring - or "any" (all but a false alarm).
    unknown_animal: an animal the house hasn't named is worth it too (the page's setting, off by default)."""
    if visit.get("none"):
        return False  # nothing on any frame, no person from Eufy, no ring: "ingen"
    if unknown_animal and any(not a.get("name") for a in visit.get("animals") or []):
        return True
    labels = set(visit.get("labels") or [])
    if "person" in (visit.get("kinds") or []):
        labels.add("person")  # (Eufy's own person flag, when detection is off)
    kinds = visit.get("kinds") or []
    if "package" in on or "any" in on:
        # a package delivered: always worth it; taken: only when the one who took it isn't someone the house knows
        if "package_delivered" in kinds:
            return True
        if "package_taken" in kinds:
            return not package_known(visit)
    if "any" in on:
        return True
    return bool((visit.get("rang") and "ring" in on) or labels & set(on))


def text(lang: str, visit: dict[str, Any], cars: list[dict[str, Any]] | None = None, guests: set[str] | None = None) -> str:
    """'Person ved Fordør → Hoveddør, ringede på' - or 'Mors bil ved Indkørsel' for a saved car; a guest (who doesn't live
    here) is marked: 'Mormor (gæst) ved Hoveddør, ringede på'."""
    t = TEXT.get((lang or "en")[:2], TEXT["en"])
    guests = guests or set()
    kinds = visit.get("kinds") or []
    cam = (visit.get("cameras") or [{}])[-1].get("name") or ""
    if "package_taken" in kinds:
        # "Anna tog pakken" (quiet) - or "Pakken ved Fordør blev taget – ukendt person"
        known = package_known(visit)
        return t["pkg_taken_by"].format(n=f" {t['and']} ".join(known)) if known else t["pkg_taken"].format(c=cam)
    if "package_delivered" in kinds:
        return t["pkg_delivered"].format(c=cam)
    labels = set(visit.get("labels") or [])
    if "person" in (visit.get("kinds") or []):
        labels.add("person")
    top = next((l for l in ("person", "car", "bicycle", "motorcycle", "animal") if l in labels), None)  # the one that matters most
    what = t["labels"][top] if top else t["labels"]["motion"]
    people = visit.get("people")
    if people is not None and (top == "person" or people):
        # faces on: "Mor ved Fordør", "måske Mor ved …", "Ukendt person ved …"
        named = [(f"{t['likely'] if p.get('source') == 'hints' else t['maybe']} " if p.get("maybe") else "") + p["name"]
                 + (f" ({t['guest']})" if p["name"] in guests else "") for p in people if p.get("name")]
        what = (f"{', '.join(named[:-1])} {t['and']} {named[-1]}" if len(named) > 1 else named[0]) if named else t["unknown"]
        what = what[:1].upper() + what[1:]
    pets = [a["name"] for a in visit.get("animals") or [] if a.get("name") and not a.get("maybe")]
    if top == "animal" and pets:
        what = f"{', '.join(pets[:-1])} {t['and']} {pets[-1]}" if len(pets) > 1 else pets[0]  # "Felix ved Baghave"
    known_cars = [c["name"] for c in cars or [] if c.get("name")]
    if known_cars and top in (None, "car"):
        what = " / ".join(known_cars)  # a saved car, no one else: its name says it
    elif top == "car" and any(c.get("unreadable") for c in cars or []):
        c = next(c for c in cars if c.get("unreadable"))
        col = t["colours"].get(c.get("colour") or "", "")
        # "Bil, ukendt plade (hvid) – sandsynligvis Mors bil"
        what = t["car_unknown"] + (f" ({col})" if col else "") + (f" – {t['likely']} {c['likely']}" if c.get("likely") else "")
    cams = " → ".join(c.get("name") or c.get("sn") for c in visit.get("cameras") or [])
    return f"{what} {t['at']} {cams}" + (f", {t['rang']}" if visit.get("rang") else "")


def quiet(data: dict[str, Any]) -> dict[str, Any]:
    """The same notification updated without a sound: Android's alert_once, and iPhone's passive level (iPhone has no
    alert_once - an update with the same collapse id would sound again)."""
    return {**data, "alert_once": True, "push": {**(data.get("push") or {}), "interruption-level": "passive"}}


class Notifier:
    """One notification per visit (tag = the visit): a new camera, the ring, the clip - the same one is updated."""

    def __init__(self, hass: HomeAssistant, targets: list[str], on: list[str] | None = None, skip_known: bool = False) -> None:
        self.hass, self.targets = hass, [t.removeprefix("notify.") for t in targets]
        self.on_kinds = list(on) if on else list(NOTIFY_ON)
        self.skip_known = skip_known  # no notification when everyone in the visit is known (and nobody rang)
        self.actions_for = None  # visit -> the "Det er …" / "Ukendt" buttons (teach.py), when faces can be taught
        self.unknown_animal = False  # an animal nobody has named notifies too (animals_notify_unknown)
        self.guests: set[str] = set()  # the household's guests: marked "(gæst)" in the notification
        self.quick_for = None  # async visit -> a ring's quick-response buttons (the doorbell's own answers)
        self.fix_for = None  # (visit, room) -> "Ikke Anna" / "Bilen holdt stille" / "Ikke et dyr" (fix.py): where it was sure
        self.notes: dict[str, str] = {}  # visit -> a line kept under its text in later updates ("Rettet ✓ – ikke Anna")
        self._last: dict[str, dict[str, Any]] = {}  # visit -> the last notification's data (to replace it)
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
        if not worth(visit, self.on_kinds, self.unknown_animal):
            if visit.get("masked") and not visit.get("rang"):
                self._aside(vid)  # only in an ignored area (the neighbour's garden): nothing is sent, and what was goes
            return  # (not yet: detection may still find a person - then it comes)
        people = visit.get("people") or []
        if self.skip_known and people and not visit.get("rang") and all(p.get("name") and not p.get("maybe") for p in people):
            # only people the house knows: no notification - but one already on the phone ("Person ved …", sent before the
            # face was read) is still updated with the name, silently; one still waiting is dropped
            if vid not in self._sent:
                pend = self._pending.pop(vid, None)
                for cancel in (pend or {}).get("cancels", []):
                    cancel()
                return
        key = (tuple(c.get("sn") for c in visit.get("cameras") or []), visit.get("rang"), len(visit.get("clips") or []),
               visit.get("picture"), bool(visit.get("picture_ready", True)), visit.get("picture_at"), tuple(visit.get("labels") or []),
               tuple((p.get("name"), p.get("maybe")) for p in visit.get("people") or []),
               tuple((a.get("name"), a.get("maybe")) for a in visit.get("animals") or []))
        if self._sent.get(vid) == key:
            return  # nothing a person would see changed (only "closed")
        pend = self._pending.get(vid)
        if pend:
            # a newer change while one is waiting: it goes with it - the wait is NOT started again (a person moving in
            # front of the camera sends events all the time; resetting the wait held the first notification for 2 minutes)
            pend.update(visit=visit, key=key)
            if pend.get("late") and not self._early(visit):
                self._due(client, vid, False, None)  # (what it waited for is here: now, not at the deadline)
            return
        # two clocks from the first change: after DEBOUNCE_S it goes if the visit's own picture is there (or none is
        # expected, or it's an update); after PICTURE_WAIT_S it goes anyway - never later, whatever keeps coming
        first = vid not in self._sent
        self._pending[vid] = pend = {"visit": visit, "key": key, "first": first, "cancels": []}
        pend["cancels"].append(async_call_later(self.hass, DEBOUNCE_S, partial(self._due, client, vid, False)))
        if first:
            pend["cancels"].append(async_call_later(self.hass, PICTURE_WAIT_S, partial(self._due, client, vid, True)))

    @callback
    def stranded(self, camera_name: str, sn: str) -> None:
        """Eufy says the package is still there: one reminder per delivery - never at night (22-7: it waits until 7)."""
        if not self.on or ("package" not in self.on_kinds and "any" not in self.on_kinds):
            return
        reminded = getattr(self, "_reminded", None)
        if reminded is None:
            reminded = self._reminded = set()
        if sn in reminded:
            return
        reminded.add(sn)
        from homeassistant.helpers.event import async_track_point_in_time
        from homeassistant.util import dt as dt_util

        now = dt_util.now()
        t = TEXT.get((self.hass.config.language or "en")[:2], TEXT["en"])
        msg = {"message": t["pkg_stranded"].format(c=camera_name), "data": {"tag": f"eufy_nest_pkg_{sn}", "group": "eufy_nest"}}

        async def send(_now=None) -> None:
            await self._notify(msg)

        if now.hour >= 22 or now.hour < 7:
            at = now.replace(hour=7, minute=0, second=0, microsecond=0)
            if now.hour >= 22:
                at = at + timedelta(days=1)
            cancels = getattr(self, "_later", None)
            if cancels is None:
                cancels = self._later = []
            cancels.append(async_track_point_in_time(self.hass, send, at))  # (cancelled when the integration stops)
        else:
            self.hass.async_create_task(send())

    @callback
    def package_gone(self, sn: str) -> None:
        """Taken: the next delivery may be reminded about again."""
        if getattr(self, "_reminded", None):
            self._reminded.discard(sn)

    @staticmethod
    def _early(visit: dict[str, Any]) -> bool:
        """Too early for the first notification: its own picture isn't here, or nobody has looked yet whether the one Eufy
        flagged is in an ignored area."""
        return bool((visit.get("picture") and not visit.get("picture_ready", True)) or visit.get("mask_wait"))

    @callback
    def _aside(self, vid: str) -> None:
        pend = self._pending.pop(vid, None)
        for cancel in (pend or {}).get("cancels", []):
            cancel()
        if self._sent.pop(vid, None) is not None:
            self._last.pop(vid, None)
            self.hass.async_create_task(self.clear(vid))

    @callback
    def _due(self, client, vid: str, deadline: bool, _now) -> None:
        pend = self._pending.get(vid)
        if not pend:
            return
        v = pend["visit"]
        if not deadline and pend["first"] and self._early(v):
            pend["late"] = True
            return  # the first notification: give Eufy until the deadline to fetch this visit's own picture
        if deadline and v.get("mask_wait") == "again" and not pend.get("more"):
            # the neighbour was put aside on this visit already and Eufy flags again: most likely him still - a little longer
            pend["more"] = True
            pend["cancels"].append(async_call_later(self.hass, MASK_AGAIN_S, partial(self._due, client, vid, True)))
            return
        self._pending.pop(vid, None)
        for cancel in pend["cancels"]:
            cancel()
        self.hass.async_create_task(self._send(client, v, pend["key"]), eager_start=True)

    async def _send(self, client, visit: dict[str, Any], key: tuple) -> None:
        vid = visit["id"]
        first = vid not in self._sent
        self._sent[vid] = key
        if len(self._sent) > 50:
            for old in list(self._sent)[:-50]:
                self._sent.pop(old, None)
        t = TEXT.get((self.hass.config.language or "en")[:2], TEXT["en"])
        info = summary(self.hass, client, visit)
        msg = text(self.hass.config.language, visit, info.get("cars"), self.guests)
        data: dict[str, Any] = {
            "tag": f"eufy_nest_{vid}", "group": "eufy_nest", "alert_once": not first,  # (Android: an update doesn't ring again)
            "apns_headers": {"apns-collapse-id": f"eufy_nest_{vid}"},                  # (iPhone: the same one replaced)
            "push": {"thread-id": "eufy_nest"},
        }
        if not first:
            data = quiet(data)  # (an update - the name read from the face, the clip: never a second sound, iPhone too)
        if info["picture"]:
            data["image"] = signed(self.hass, info["picture"])
        if info["clips"]:
            url = signed(self.hass, info["clips"][-1])
            data["clickAction"] = url
            data["url"] = url
            msg += f"\n{t['clip']}"
        quick = await self.quick_for(visit) if self.quick_for and visit.get("rang") else []
        if quick:
            data["actions"] = quick  # a ring: the doorbell's own quick responses first - tap one and the doorbell says it
        if self.actions_for and (acts := self.actions_for(visit)):
            acts = (quick + acts) if quick else acts
            data["actions"] = acts  # an unknown or "maybe" face: teach it with one tap
            from .teach import ask_text, group_next

            msg += f"\n{ask_text(visit, self.hass.config.language)}"  # (the buttons hold just the names: room for them)
            if group_next(visit) is not None:
                data["image"] = signed(self.hass, visit_path("group", vid))  # a coloured frame round each person
        if vid in self.notes:
            msg += f"\n{self.notes[vid]}"  # (a correction made from the notification stays said when it is updated)
        if self.fix_for and len(data.get("actions") or []) < 3 and (fixes := self.fix_for(visit, 3 - len(data.get("actions") or []))):
            data["actions"] = [*(data.get("actions") or []), *fixes]  # "Det var forkert" in the room that is left (Android: 3)
        self._last[vid] = {"title": t["title"], "message": msg, "data": data}
        if len(self._last) > 50:
            self._last.pop(next(iter(self._last)))
        await self._notify({"title": t["title"], "message": msg, "data": data})

    async def _notify(self, payload: dict[str, Any]) -> None:
        for target in self.targets:
            try:
                await self.hass.services.async_call("notify", target, payload, blocking=False)
            except Exception:  # noqa: BLE001 - one phone gone: the others still get it
                _LOGGER.warning("EufyNest: notify.%s failed", target)

    async def replace(self, vid: str, message: str) -> None:
        """The same notification (its tag), with a new text and no buttons - "Lært: Mor ✓"."""
        last = self._last.get(vid) or {"title": TEXT["en"]["title"], "data": {"tag": f"eufy_nest_{vid}"}}
        data = quiet({k: v for k, v in last["data"].items() if k != "actions"})
        await self._notify({"title": last["title"], "message": message, "data": data})

    async def ask(self, vid: str, message: str, actions: list[dict[str, str]]) -> None:
        """The same notification (its tag and picture) with a new question and its buttons - the next person in a group."""
        last = self._last.get(vid) or {"title": TEXT["en"]["title"], "message": "", "data": {"tag": f"eufy_nest_{vid}"}}
        data = quiet({**last["data"], "actions": actions})
        last = {**last, "message": message, "data": data}
        self._last[vid] = last
        await self._notify({"title": last["title"], "message": message, "data": data})

    async def reshow(self, vid: str, actions: list[dict[str, str]]) -> None:
        """The same notification (its tag and text) with other buttons - "Flere navne" - without ringing again."""
        last = self._last.get(vid)
        if not last:
            return
        data = quiet({**last["data"], "actions": actions})
        last["data"] = data
        await self._notify({"title": last["title"], "message": last.get("message", ""), "data": data})

    async def clear(self, vid: str) -> None:
        """The visit's notification away (the "Ukendt" button)."""
        await self._notify({"message": "clear_notification", "data": {"tag": f"eufy_nest_{vid}"}})

    def stop(self) -> None:
        for pend in self._pending.values():
            for cancel in pend["cancels"]:
                cancel()
        self._pending.clear()
        for cancel in getattr(self, "_later", None) or []:
            cancel()  # (a package reminder planned for 07:00)
        self._later = []



QUICK = "EUFYNEST_QR"  # a notification button: "EUFYNEST_QR|<doorbell sn>|<voice id>"


# Eufy's own built-in quick responses are recorded in English: their buttons are shown in the phone's language (the
# doorbell still plays its English recording - a reply recorded in the Eufy app is shown as it is named)
VOICE_WORDS = {
    "excuse me, can i help you": {"da": "Undskyld, kan jeg hjælpe?", "de": "Entschuldigung, kann ich helfen?", "nl": "Pardon, kan ik helpen?",
                                  "sv": "Ursäkta, kan jag hjälpa till?", "nb": "Unnskyld, kan jeg hjelpe?", "fr": "Excusez-moi, je peux vous aider ?"},
    "please leave it at the door": {"da": "Læg den ved døren", "de": "Bitte vor der Tür ablegen", "nl": "Zet het bij de deur",
                                    "sv": "Lämna det vid dörren", "nb": "Legg den ved døren", "fr": "Laissez-le devant la porte"},
    "we will be right there": {"da": "Vi kommer lige", "de": "Wir kommen gleich", "nl": "We komen eraan",
                               "sv": "Vi kommer strax", "nb": "Vi kommer straks", "fr": "On arrive tout de suite"},
}


def voice_title(name: str, lang: str | None) -> str:
    """A quick response's words in the user's language when it is one of Eufy's built-in ones."""
    words = VOICE_WORDS.get(str(name or "").strip().rstrip("?.!").lower())
    code = str(lang or "en").lower().split("-")[0]
    code = "nb" if code in ("no", "nn") else code
    return (words or {}).get(code) or str(name or "")


def quick_actions(voices: list[dict[str, Any]], picked: list[int] | None, sn: str, lang: str | None = None) -> list[dict[str, str]]:
    """Up to 3 of the doorbell's quick responses as notification buttons - the ones picked on the page (none: its first 3)."""
    by_id = {int(v["id"]): v for v in voices or [] if isinstance(v.get("id"), int)}
    # none picked on the page (an empty list): no buttons at all - only never chosen gives its first 3
    ids = [i for i in (picked if picked is not None else list(by_id)[:3]) if i in by_id][:3]
    return [{"action": f"{QUICK}|{sn}|{i}", "title": voice_title(str(by_id[i].get("name") or i), lang)[:40]} for i in ids]
