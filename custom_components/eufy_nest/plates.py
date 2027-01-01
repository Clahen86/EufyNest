"""Number plates in Home Assistant - only the plates you save are ever kept.

A plate seen the first time (and not saved) gets one notification with the picture: "Ny bil: AB 12 345 – vil du gemme
den?" with buttons - a household name ("Mors bil"), "Skriv navn" (type a name in the notification) and "Nej tak" (forgotten
at once, and not asked again for 24 hours - kept in memory only). An unknown plate's text is never written to disk, a
log or an entity's attributes.

A saved plate is looked up once, by Home Assistant's country, and the result is kept: DK MotorAPI.dk, NL RDW open data,
NO Statens vegvesen, GB DVLA (each with your own key, except RDW). Other countries: just your name. Never looked up again,
unless you ask (eufy_nest.lookup_plate). Your name always wins: "Mors bil (hvid Tesla Model 3)".
"""

from __future__ import annotations

import logging
import re
import time
from typing import Any

import aiohttp

from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)
SAVE, TYPE, NO = "EUFYNEST_PLATE_SAVE", "EUFYNEST_PLATE_TYPE", "EUFYNEST_PLATE_NO"
MUTE_S = 24 * 3600
MIN_CONF = 0.6  # a read less sure than this isn't asked about

TEXT = {
    "da": {"new": "Ny bil: {plate} – vil du gemme den?", "type": "Skriv navn", "no": "Nej tak", "car": "{name}s bil",
           "saved": "Gemt: {name}", "placeholder": "Navn"},
    "en": {"new": "New car: {plate} – save it?", "type": "Type a name", "no": "No thanks", "car": "{name}'s car",
           "saved": "Saved: {name}", "placeholder": "Name"},
}


def tx(lang: str | None) -> dict[str, str]:
    return TEXT.get((lang or "en")[:2], TEXT["en"])


# the add-on's colour words, and what the car lookups (MotorAPI, RDW, Vegvesen, DVLA) call them
COLOURS = {
    "white": {"white", "hvid", "wit", "hvit"}, "black": {"black", "sort", "zwart", "svart"},
    "grey": {"grey", "gray", "grå", "grijs", "silver", "sølv", "zilver", "sølvgrå"}, "red": {"red", "rød", "rood"},
    "blue": {"blue", "blå", "blauw"}, "green": {"green", "grøn", "groen", "grønn"}, "yellow": {"yellow", "gul", "geel"},
    "brown": {"brown", "brun", "bruin", "beige"}, "orange": {"orange", "oranje"},
}


def normalise(text: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(text or "").upper())


# the plate shapes by country (a typed plate is fitted to them; anywhere else: 2-10 letters and digits)
PLATE_SHAPES = {
    "DK": r"[A-Z]{2}\d{5}", "NO": r"[A-Z]{2}\d{4,5}|[A-Z]{1,2}\d{3,5}", "NL": r"[A-Z0-9]{6}", "GB": r"[A-Z]{2}\d{2}[A-Z]{3}|[A-Z0-9]{2,7}",
    "SE": r"[A-Z]{3}\d{2}[A-Z0-9]", "DE": r"[A-Z]{1,3}[A-Z]{1,2}\d{1,4}[EH]?",
}


def fit(text: str, country: str | None) -> str | None:
    """A typed plate ("ab 12 345", "AB-12345") fitted to the country's shape -> "AB12345"; None when it can't be one.
    (O and 0, I and 1 swapped where the shape wants the other - a typo or a sticker's font.)"""
    p = normalise(text)
    shape = PLATE_SHAPES.get(str(country or "").upper())
    if not shape:
        return p if 2 <= len(p) <= 10 else None
    if re.fullmatch(shape, p):
        return p
    if str(country).upper() in ("DK", "NO") and len(p) >= 6:
        # letters first, then digits: "A812345" -> "AB12345" isn't guessable, but "AB1234S" -> 5 and O/0, I/1 are
        head = p[:2].replace("0", "O").replace("1", "I").replace("8", "B").replace("5", "S")
        tail = p[2:].replace("O", "0").replace("I", "1").replace("S", "5").replace("B", "8")
        if re.fullmatch(shape, head + tail):
            return head + tail
    return None


def pretty(plate: str) -> str:
    """'AB12345' -> 'AB 12 345' (the Danish/Norwegian shape); anything else as it is."""
    m = re.fullmatch(r"([A-Z]{2})(\d{2})(\d{3})", plate)
    return f"{m[1]} {m[2]} {m[3]}" if m else plate


def display(car: dict[str, Any]) -> str:
    """'Mors bil (hvid Tesla Model 3)' - the user's name first, always."""
    what = " ".join(str(car[k]) for k in ("colour", "make", "model") if car.get(k)).strip()
    return f"{car.get('name')} ({what})" if what else str(car.get("name"))


# ---- lookups: each -> {make, model, colour, year} or None; raise PermissionError on a wrong key, NotFound for no such
# plate (404 or an empty answer), NoAnswer(status) for anything else ----

class NotFound(Exception):
    """The lookup knows no such plate (404, or an empty answer)."""


class NoAnswer(Exception):
    """The lookup didn't answer usefully (network, timeout, or an unexpected status)."""

    def __init__(self, status: int | None = None) -> None:
        super().__init__(f"status {status}")
        self.status = status

async def _get_json(session, method: str, url: str, **kw) -> tuple[int, Any]:
    async with session.request(method, url, timeout=aiohttp.ClientTimeout(total=10), **kw) as r:
        try:
            return r.status, await r.json(content_type=None)
        except (ValueError, aiohttp.ContentTypeError):
            return r.status, None


def _ok(status: int) -> None:
    if status in (401, 403):
        raise PermissionError("the key was refused")


# what a car lookup may give (never the VIN / stelnummer - it is dropped wherever a lookup returns it)
CAR_FIELDS = ("make", "model", "variant", "colour", "year", "fuel_type", "power_kw", "hp", "engine_volume", "first_registration",
              "body", "doors", "seats", "own_weight", "total_weight", "coupling", "inspection_date", "inspection_result",
              "inspection_mileage", "next_inspection", "mot_status", "tax_status")


def _num(v: Any) -> float | int | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return int(f) if f.is_integer() else round(f, 1)


def _date(v: Any) -> str | None:
    """'2019-08-26+02:00', '20190826', '2019-08' -> '2019-08-26' / '2019-08' (the date part only)."""
    s = str(v or "").strip()
    if re.fullmatch(r"\d{8}", s):
        return f"{s[:4]}-{s[4:6]}-{s[6:]}"
    m = re.match(r"(\d{4}-\d{2}(-\d{2})?)", s)
    return m[1] if m else None


def _first(d: dict, *names: str) -> Any:
    for n in names:
        if d.get(n) not in (None, "", []):
            return d.get(n)
    return None


def _kw(car: dict[str, Any]) -> dict[str, Any]:
    """kW -> hp as well (kW x 1.36)."""
    if car.get("power_kw") is not None and car.get("hp") is None:
        car["hp"] = int(round(float(car["power_kw"]) * 1.36))
    return car


async def lookup_dk(session, plate: str, key: str) -> dict[str, Any] | None:
    """MotorAPI v1: one vehicle object (a list is read too); the inspection (syn) is its mot_info. Names read defensively."""
    status, d = await _get_json(session, "GET", f"https://v1.motorapi.dk/vehicles/{plate}", headers={"X-AUTH-TOKEN": key})
    _ok(status)
    if status == 404:
        raise NotFound
    if status != 200:
        raise NoAnswer(status)
    if isinstance(d, list):  # (an answer can come as a list of vehicles)
        d = d[0] if d else None
    if not isinstance(d, dict) or not d:
        raise NotFound
    mot = d.get("mot_info") if isinstance(d.get("mot_info"), dict) else {}
    reg = _date(_first(d, "first_registration", "first_registration_date"))
    return _kw({
        "make": _first(d, "make", "brand"), "model": d.get("model"), "variant": d.get("variant"),
        "colour": _first(d, "color", "colour", "farve"),
        "year": _first(d, "model_year", "year") or (reg[:4] if reg else None),
        "fuel_type": d.get("fuel_type"), "power_kw": _num(d.get("engine_power")), "engine_volume": _num(d.get("engine_volume")),
        "first_registration": reg, "body": _first(d, "chassis_type", "body_type"),
        "doors": _num(d.get("doors")), "seats": _num(d.get("seats")),
        "own_weight": _num(_first(d, "own_weight", "cerb_weight", "curb_weight")),
        "total_weight": _num(_first(d, "total_weight", "technical_total_weight")),
        "coupling": d.get("coupling") if isinstance(d.get("coupling"), bool) else None,
        "inspection_date": _date(mot.get("date")), "inspection_result": mot.get("result"),
        "inspection_mileage": _num(mot.get("mileage")), "next_inspection": _date(mot.get("next_inspection_date")),
    })


async def lookup_nl(session, plate: str, key: str | None = None) -> dict[str, Any] | None:
    """RDW open data (no key). Its fuel is in another dataset - left out."""
    status, d = await _get_json(session, "GET", "https://opendata.rdw.nl/resource/m9d7-ebf2.json", params={"kenteken": plate})
    if status != 200 or not isinstance(d, list) or not d:
        return None
    v = d[0]
    reg = _date(v.get("datum_eerste_toelating"))
    return {"make": v.get("merk"), "model": v.get("handelsbenaming"), "colour": v.get("eerste_kleur"), "year": reg[:4] if reg else None,
            "first_registration": reg, "body": v.get("inrichting"), "doors": _num(v.get("aantal_deuren")), "seats": _num(v.get("aantal_zitplaatsen")),
            "own_weight": _num(v.get("massa_ledig_voertuig")), "total_weight": _num(v.get("toegestane_maximum_massa_voertuig")),
            "engine_volume": _num(v.get("cilinderinhoud")), "next_inspection": _date(v.get("vervaldatum_apk"))}


async def lookup_no(session, plate: str, key: str) -> dict[str, Any] | None:
    status, d = await _get_json(session, "GET", "https://akfell-datautlevering.atlas.vegvesen.no/enkeltoppslag/kjoretoydata",
                                params={"kjennemerke": plate}, headers={"SVV-Authorization": f"Apikey {key}"})
    _ok(status)
    if status != 200 or not isinstance(d, dict):
        return None
    try:
        k = (d.get("kjoretoydataListe") or [])[0]
        tek = k["godkjenning"]["tekniskGodkjenning"]["tekniskeData"]
        gen = tek["generelt"]
        colour = ((tek.get("karosseriOgLasteplan") or {}).get("rFarge") or [{}])[0].get("kodeNavn")
        reg = _date((k.get("forstegangsregistrering") or {}).get("registrertForstegangNorgeDato"))
        out = {"make": (gen.get("merke") or [{}])[0].get("merke"), "model": (gen.get("handelsbetegnelse") or [None])[0],
               "colour": colour, "year": reg[:4] if reg else None, "first_registration": reg}
    except (KeyError, IndexError, TypeError, AttributeError):
        return None
    # the rest where it is (Vegvesen's tree is deep; anything missing is just left out)
    try:
        motor = ((tek.get("motorOgDrivverk") or {}).get("motor") or [{}])[0]
        fuel = (motor.get("drivstoff") or [{}])[0]
        out["power_kw"] = _num(fuel.get("maksNettoEffekt"))
        out["fuel_type"] = (fuel.get("drivstoffKode") or {}).get("kodeNavn")
        out["engine_volume"] = _num(motor.get("slagvolum"))
        out["seats"] = _num((tek.get("persontall") or {}).get("sitteplasserTotalt"))
        vekt = tek.get("vekter") or {}
        out["own_weight"], out["total_weight"] = _num(vekt.get("egenvekt")), _num(vekt.get("tillattTotalvekt"))
        pkk = k.get("periodiskKjoretoyKontroll") or {}
        out["next_inspection"], out["inspection_date"] = _date(pkk.get("kontrollfrist")), _date(pkk.get("sistGodkjent"))
    except (KeyError, IndexError, TypeError, AttributeError):
        pass
    return _kw(out)


async def lookup_gb(session, plate: str, key: str) -> dict[str, Any] | None:
    status, d = await _get_json(session, "POST", "https://driver-vehicle-licensing.api.gov.uk/vehicle-enquiry/v1/vehicles",
                                headers={"x-api-key": key}, json={"registrationNumber": plate})
    _ok(status)
    if status != 200 or not isinstance(d, dict):
        return None
    return {"make": d.get("make"), "model": None, "colour": d.get("colour"), "year": d.get("yearOfManufacture"),
            "fuel_type": d.get("fuelType"), "engine_volume": _num(d.get("engineCapacity")),
            "first_registration": _date(d.get("monthOfFirstRegistration")), "next_inspection": _date(d.get("motExpiryDate")),
            "mot_status": d.get("motStatus"), "tax_status": d.get("taxStatus")}


def next_inspection(car: dict[str, Any], country: str, today: str | None = None) -> str | None:
    """When the next inspection is: given by the lookup, or (Denmark) 4 years after first registration, then every 2."""
    if car.get("next_inspection"):
        return car["next_inspection"]
    reg = car.get("first_registration")
    if country != "DK" or not reg or len(reg) < 10:
        return None
    from datetime import date

    today_d = date.fromisoformat(today) if today else date.today()
    y, m, d = (int(x) for x in reg[:10].split("-"))
    yr = y + 4
    while True:
        try:
            due = date(yr, m, d)
        except ValueError:
            due = date(yr, m, 28)
        if due >= today_d:
            return due.isoformat()
        yr += 2


LOOKUPS = {"DK": (lookup_dk, "motorapi_key"), "NL": (lookup_nl, None), "NO": (lookup_no, "vegvesen_key"), "GB": (lookup_gb, "dvla_key")}


async def key_works(hass: HomeAssistant, country: str, key: str) -> bool:
    """A test call with a plate that doesn't exist: refused (401/403) is a wrong key; 'not found' is a working one."""
    fn, _ = LOOKUPS.get(country, (None, None))
    if not fn:
        return True
    try:
        await fn(async_get_clientsession(hass), "ZZ99999", key)
        return True
    except NotFound:
        return True  # (no such plate - the key was taken)
    except PermissionError:
        return False
    except NoAnswer:
        return False
    except (aiohttp.ClientError, TimeoutError):
        return False


class Plates:
    """Saved cars (Home Assistant's store), the new-car notification, its buttons, and the one lookup per saved car."""

    def __init__(self, hass: HomeAssistant, entry) -> None:
        self.hass, self.entry = hass, entry
        self.store = Store(hass, 1, f"{DOMAIN}.plates_{entry.entry_id}")
        self.saved: dict[str, dict[str, Any]] = {}
        self.last_reason: str | None = None  # why the last lookup found what it found (shown on the page)
        self._muted: dict[str, float] = {}  # plate -> until (memory only)
        self._asked: dict[str, dict[str, Any]] = {}  # plate -> the visit it was asked about (memory only)

    async def load(self) -> None:
        self.saved = dict((await self.store.async_load() or {}).get("cars") or {})

    def _save(self) -> None:
        self.store.async_delay_save(lambda: {"cars": self.saved}, 1)

    @property
    def on(self) -> bool:
        return bool(self.entry.options.get("plates"))

    def cars_of(self, visit: dict[str, Any]) -> list[dict[str, Any]]:
        """The visit's cars as shown anywhere: a saved one with its name and lookup; an unknown one without its plate."""
        out = []
        for c in visit.get("cars") or []:
            p = self.resolve(c.get("plate"))
            car = self.saved.get(p)
            if car:
                out.append({"plate": p, "name": car.get("name"), "display": display(car),
                            **{k: car.get(k) for k in ("make", "model", "colour", "year")}})
            else:
                # an unknown (or unreadable) plate: its text never leaves memory; its colour may point to a saved car
                colour = c.get("colour")
                likely = self.likely_by_colour(colour) if not c.get("plate") else None
                out.append({"plate": None, "name": None, "colour": colour, "unreadable": not c.get("plate"), "likely": likely})
        return out

    def likely_by_colour(self, colour: str | None) -> str | None:
        """"Sandsynligvis Mors bil": exactly one saved car of that colour (the lookups name colours in their own language)."""
        if not colour:
            return None
        words = COLOURS.get(colour, {colour})
        hits = [c.get("name") for c in self.saved.values() if c.get("name") and str(c.get("colour") or "").strip().lower() in words]
        return hits[0] if len(hits) == 1 else None

    @callback
    def drove(self, visit: dict[str, Any]) -> bool:
        """Who drove a saved car away (the add-on saw it leave): kept with the car - its last driver and the last 10 drives."""
        d = visit.get("drove") or {}
        p = self.resolve(d.get("plate"))
        car = self.saved.get(p)
        if not car or not d.get("names"):
            return False
        drives = car.setdefault("drives", [])
        names, maybe = list(d["names"])[:3], bool(d.get("maybe"))
        was = next((x for x in drives if x.get("visit") == visit.get("id")), None)
        if was is not None:
            # the same drive again: only a corrected name changes it ("Ikke Bo?" -> Anna) - and the last driver with it
            if was.get("names") == names and bool(was.get("maybe")) == maybe:
                return False
            was["names"], was["maybe"] = names, maybe
            if drives and drives[-1] is was:
                car["last_driver"] = {"names": names, "maybe": maybe, "at": was.get("at")}
            self._save()
            return True
        at = dt_util.utc_from_timestamp((d.get("at") or visit.get("start") or 0) / 1000).isoformat(timespec="seconds")
        drives.append({"visit": visit.get("id"), "names": names, "maybe": maybe, "at": at})
        del drives[:-10]
        car["last_driver"] = {"names": names, "maybe": maybe, "at": at}
        self._save()
        return True

    @callback
    def undrove(self, visit_id: str) -> bool:
        """"Bilen holdt stille": the drive kept for that visit goes - the last driver is the drive before it."""
        changed = False
        for car in self.saved.values():
            drives = car.get("drives") or []
            keep = [x for x in drives if x.get("visit") != visit_id]
            if len(keep) == len(drives):
                continue
            car["drives"] = keep
            last = keep[-1] if keep else None
            if last:
                car["last_driver"] = {"names": last.get("names"), "maybe": last.get("maybe"), "at": last.get("at")}
            else:
                car.pop("last_driver", None)
            changed = True
        if changed:
            self._save()
        return changed

    @callback
    def moved(self, visit: dict[str, Any]) -> bool:
        """A saved car over a car line (Grænser): when it last drove out (out_at) and came home (home_at)."""
        changed = False
        for m in visit.get("car_moves") or []:
            car = self.saved.get(self.resolve(m.get("plate")))
            if not car or m.get("dir") not in ("out", "in"):
                continue
            at = dt_util.utc_from_timestamp((m.get("at") or visit.get("start") or 0) / 1000).isoformat(timespec="seconds")
            key = "out_at" if m["dir"] == "out" else "home_at"
            if (car.get(key) or "") < at:
                car[key] = at
                changed = True
        if changed:
            self._save()
        return changed

    def visit(self, visit: dict[str, Any]) -> None:
        """Saved cars: last seen. A new plate (sure enough, not muted, not asked yet): one notification."""
        if not self.on:
            return
        self.drove(visit)
        self.moved(visit)
        now = dt_util.utcnow().isoformat(timespec="seconds")
        for c in visit.get("cars") or []:
            p = self.resolve(c.get("plate"))
            if not p:
                continue
            if p in self.saved:
                self.saved[p]["last_seen"] = now
                self._save()
            elif (c.get("conf") or 0) >= MIN_CONF and self._muted.get(p, 0) < time.time() and p not in self._asked:
                self._asked[p] = visit
                if len(self._asked) > 50:
                    self._asked.pop(next(iter(self._asked)))
                self.hass.async_create_task(self._ask(p, visit))

    def household(self) -> list[str]:
        teacher = getattr(self.entry.runtime_data, "teacher", None)
        return teacher.household() if teacher else []

    def actions(self, plate: str, visit: dict[str, Any]) -> list[dict[str, Any]]:
        """Never more than 3 (Android): the likeliest name, "Skriv navn" (typed in the notification), "Nej tak"."""
        t = tx(self.hass.config.language)
        names = self.household()
        seen = [p.get("name") for p in visit.get("people") or [] if p.get("name") in names and not p.get("maybe")]
        likely = (seen or names or [None])[0]
        out = []
        if likely:
            out.append({"action": f"{SAVE}|{plate}|{likely}", "title": t["car"].format(name=likely)})
        out.append({"action": f"{TYPE}|{plate}", "title": t["type"], "behavior": "textInput",
                    "textInputButtonTitle": t["type"], "textInputPlaceholder": t["placeholder"]})
        out.append({"action": f"{NO}|{plate}", "title": t["no"]})
        return out[:3]

    async def _ask(self, plate: str, visit: dict[str, Any]) -> None:
        from .visits import signed, visit_path

        notifier = self.entry.runtime_data.notifier
        if not notifier or not notifier.targets:
            return
        t = tx(self.hass.config.language)
        data: dict[str, Any] = {"tag": f"eufy_nest_plate_{plate}", "group": "eufy_nest", "actions": self.actions(plate, visit)}
        if visit.get("picture"):
            data["image"] = signed(self.hass, visit_path("visit", visit["id"]))
        await notifier._notify({"title": t["new"].split(":")[0], "message": t["new"].format(plate=pretty(plate)), "data": data})

    @callback
    def listen(self) -> None:
        self.entry.async_on_unload(self.hass.bus.async_listen("mobile_app_notification_action", self._event))

    async def _event(self, event: Event) -> None:
        a = str(event.data.get("action") or "")
        if a.startswith(f"{SAVE}|"):
            _, plate, name = a.split("|", 2)
            await self.save(plate, tx(self.hass.config.language)["car"].format(name=name))
        elif a.startswith(f"{TYPE}|"):
            text = str(event.data.get("reply_text") or "").strip()
            if text:
                await self.save(a.split("|", 1)[1], text[:60])
        elif a.startswith(f"{NO}|"):
            self.no(a.split("|", 1)[1])

    def no(self, plate: str) -> None:
        """'Nej tak': forgotten at once - and not asked again for 24 hours (in memory only)."""
        p = normalise(plate)
        self._asked.pop(p, None)
        self._muted[p] = time.time() + MUTE_S
        self.hass.async_create_task(self.entry.runtime_data.notifier.clear(f"plate_{p}"))

    async def save(self, plate: str, name: str) -> dict[str, Any]:
        p = normalise(plate)
        now = dt_util.utcnow().isoformat(timespec="seconds")
        car = self.saved.get(p) or {"first_seen": now}
        car.update({"name": name, "last_seen": now})
        self.saved[p] = car
        self._asked.pop(p, None)
        self._save()
        if not car.get("looked_up"):
            await self.lookup(p)  # once, now that it's saved
        notifier = self.entry.runtime_data.notifier
        if notifier and notifier.targets:
            await notifier._notify({"message": tx(self.hass.config.language)["saved"].format(name=display(self.saved[p])),
                                    "data": {"tag": f"eufy_nest_plate_{p}", "alert_once": True}})
        return self.saved[p]

    async def add(self, plate: str, name: str) -> dict[str, Any]:
        """A car typed in by hand (Cars -> "Add car"): fitted to the country's plate shape, saved, looked up at once.
        -> {ok, plate, reason, ...the lookup} or {ok: False, error: "bad_plate" | "no_name"}. From then on it's a saved car
        like any other: its reads, aliases and the snapping to it."""
        name = str(name or "").strip()[:60]
        p = fit(plate, self.hass.config.country)
        if not p:
            return {"ok": False, "error": "bad_plate"}
        if not name:
            return {"ok": False, "error": "no_name"}
        now = dt_util.utcnow().isoformat(timespec="seconds")
        car = self.saved.get(p) or {"first_seen": now, "manual": True}
        car["name"] = name
        self.saved[p] = car
        self._save()
        found = await self.lookup(p)
        return {"ok": True, "plate": p, "reason": self.last_reason,
                **{k: (found or {}).get(k) for k in ("colour", "make", "model", "year")}}

    def key(self, keyname: str | None) -> str | None:
        """The lookup key: the one saved in the app's own settings (its page) wins; else this integration's options."""
        if not keyname:
            return None
        client = getattr(self.entry.runtime_data, "client", None) if hasattr(self.entry, "runtime_data") else None
        there = (getattr(client, "addon_settings", None) or {}).get(keyname) if client else None
        return there or self.entry.options.get(keyname) or None

    async def lookup_old(self) -> int:
        """Cars looked up before 0.17.0 have only make/model/colour/year: looked up once more for the rest (with a key)."""
        _fn, keyname = LOOKUPS.get(str(self.hass.config.country or "").upper(), (None, None))
        if not _fn or (keyname and not self.key(keyname)):
            return 0
        n = 0
        for p, car in list(self.saved.items()):
            if car.get("lookup_v", 0) < 2:
                await self.lookup(p)
                n += 1
        return n

    async def lookup_missing(self, key: str | None = None) -> int:
        """A key that works (just saved on the app's page): every saved car without a make or model looked up at once."""
        n = 0
        for p, car in list(self.saved.items()):
            if not (car.get("make") or car.get("model")):
                car["looked_up"] = False
                if await self.lookup(p, key=key):
                    n += 1
        return n

    async def lookup(self, plate: str, key: str | None = None) -> dict[str, Any] | None:
        """The car's make, model, colour and year - by Home Assistant's country, once (or when asked). Saved plates only.
        Why it found nothing is kept in self.last_reason: ok / no_key / not_found / bad_key / no_answer / no_lookup_country."""
        p = normalise(plate)
        car = self.saved.get(p)
        self.last_reason = None
        if car is None:
            return None  # never for an unknown plate
        fn, keyname = LOOKUPS.get(str(self.hass.config.country or "").upper(), (None, None))
        key = key or self.key(keyname)
        car["looked_up"] = True
        status = None
        if not fn:
            reason = "no_lookup_country"
        elif keyname and not key:
            reason = "no_key"
        else:
            try:
                found = await fn(async_get_clientsession(self.hass), p, key)
                reason = "ok" if found else "not_found"
            except PermissionError:
                found, reason = None, "bad_key"
            except NotFound:
                found, reason = None, "not_found"
            except NoAnswer as err:
                found, reason, status = None, "no_answer", err.status
            except (aiohttp.ClientError, TimeoutError):
                found, reason = None, "no_answer"
            if found:
                car.update({k: v for k, v in found.items() if k in CAR_FIELDS and v not in (None, "")})
        car.pop("vin", None)
        car["lookup_v"] = 2  # (looked up with the full set of fields - older cars are looked up again once)
        self.last_reason = reason
        # (never the key or the plate in the log)
        _LOGGER.debug("EufyNest: car lookup: %s%s", reason, f" (HTTP {status})" if status else "")
        self._save()
        return car

    def resolve(self, plate: str | None) -> str:
        """A read that is a saved car's remembered misread (an alias) counts as that car. -> the saved plate, or the read."""
        p = normalise(plate)
        if not p or p in self.saved:
            return p
        for saved, car in self.saved.items():
            if p in (car.get("aliases") or []):
                return saved
        return p

    async def correct(self, plate: str, to: str, merge: bool = False) -> dict[str, Any]:
        """A saved car's plate was read wrong (a C taken for a G): kept under the right plate, the wrong one remembered as an
        alias (at most 5) so the same misread counts as this car, and looked up again. Already another saved car: merged,
        only when asked (merge). -> {ok, plate, conflict?, name?, reason?}"""
        p, n = normalise(plate), normalise(to)
        if p not in self.saved:
            return {"ok": False, "error": "no_car"}
        if not n or len(n) < 2 or len(n) > 10:
            return {"ok": False, "error": "bad_plate"}
        if n == p:
            return {"ok": True, "plate": n}
        car = self.saved.pop(p)
        aliases = [a for a in (car.get("aliases") or []) if a != n] + [p]
        if n in self.saved:
            if not merge:
                self.saved[p] = car  # (put back: asked first)
                return {"ok": False, "conflict": True, "name": self.saved[n].get("name"), "plate": n}
            other = self.saved[n]
            other["aliases"] = [a for a in (other.get("aliases") or []) + aliases if a != n][-5:]
            for k, pick in (("first_seen", min), ("last_seen", max)):
                vals = [v for v in (other.get(k), car.get(k)) if v]
                if vals:
                    other[k] = pick(vals)
            self._save()
            return {"ok": True, "plate": n, "merged": True, "name": other.get("name")}
        for k in ("make", "model", "colour", "year", "looked_up"):
            car.pop(k, None)
        car["aliases"] = aliases[-5:]
        self.saved[n] = car
        self._save()
        await self.lookup(n)
        return {"ok": True, "plate": n, "reason": self.last_reason, **{k: car.get(k) for k in ("colour", "make", "model", "year")}}

    def add_alias(self, plate: str, alias: str) -> bool:
        """A visit's car corrected to a saved one: what was read is remembered as its misread (at most 5)."""
        p, a = normalise(plate), normalise(alias)
        car = self.saved.get(p)
        if not car or not a or a == p:
            return False
        car["aliases"] = [x for x in (car.get("aliases") or []) if x != a][-4:] + [a]
        self._save()
        return True

    def rename(self, plate: str, name: str) -> bool:
        p = normalise(plate)
        if p not in self.saved:
            return False
        self.saved[p]["name"] = name
        self._save()
        return True

    def forget(self, plate: str) -> bool:
        p = normalise(plate)
        gone = self.saved.pop(p, None) is not None
        self._save()
        return gone
