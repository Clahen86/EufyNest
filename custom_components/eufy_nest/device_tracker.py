"""Home / away per known person: the cameras and the person's phone together (off unless "presence" is turned on).

A tracker is made by itself the first time a known name is seen (from Eufy or CompreFace) and kept across restarts. It
starts unknown. Two signals, and the newest clear one wins:
  - the cameras (presence.changes): a sure name with a clear direction, per person. "Arriving" counts at once; "leaving"
    counts after LEAVE_GRACE_S (10 minutes) without being seen arriving again - someone taking out the rubbish isn't
    away - or at once when the person's phone has left home too. The pending leaving is saved (it survives a restart).
  - the phone: the person's own phone trackers (gps, router, bluetooth - persons.py), not when off or stale. A phone
    leaving home makes the person away at once; a phone coming home makes them home. A camera arriving or leaving newer
    than the phone's last change wins - a phone left at home doesn't keep someone home after the cameras saw them go.
Guests (settings "guests": grandparents, friends - named and recognised, but they don't live here) never get a tracker
and never change anyone's home/away. A person moved to the guests loses their tracker (gone from the entity registry);
moved back, it returns at once (unknown until they are seen again).
No phone, or its location off: the cameras only. With "Brug til HA's personer" (presence_persons) the linked people of
Home Assistant follow this tracker (persons.py); otherwise it can be added to a person (Settings → People) like any tracker.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import re
from typing import Any

from homeassistant.components.device_tracker import ScannerEntity, SourceType
from homeassistant.const import EVENT_HOMEASSISTANT_STARTED, EVENT_STATE_CHANGED, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.event import async_call_later, async_track_point_in_utc_time
from homeassistant.helpers.restore_state import RestoreEntity
from homeassistant.helpers.storage import Store

from .const import DOMAIN, SIGNAL_UPDATE
from .presence import CONF, LEAVE_GRACE_S, at_door, came_back, changes

PHONE_STALE = timedelta(hours=24)  # a phone not heard from this long: its location is taken as off
AT_DOOR_AFTER_S = 120  # away, then recognised at the door this long after leaving: back home (sooner: may be the same walk out)
PHONE_HINT_S = 300  # "Telefonen kom lige hjem": a phone home within this of a visit (either side)


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "person"


def _iso(t: datetime) -> str:
    return t.astimezone(UTC).isoformat(timespec="seconds")


def _dt(v: Any) -> datetime | None:
    """An ISO string, a datetime or ms since 1970 -> an aware datetime."""
    if v is None or v == "":
        return None
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=UTC)
    if isinstance(v, (int, float)):
        return datetime.fromtimestamp(v / 1000, UTC)
    try:
        d = datetime.fromisoformat(str(v))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=UTC)


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    store = Store(hass, 1, f"{DOMAIN}.people_{entry.entry_id}")
    saved = await store.async_load() or {}
    rt = getattr(entry, "runtime_data", None)
    links = getattr(rt, "persons", None)
    known: dict[str, EufyNestPresence] = {}
    parked: set[str] = set(saved.get("parked") or [])  # had a tracker, then moved to the guests: it returns when moved back

    def data() -> dict[str, Any]:
        return {"names": sorted(known), "state": {n: t.dump() for n, t in known.items()}, "parked": sorted(parked)}

    def save() -> None:
        store.async_delay_save(data, 1)

    async def flush() -> None:
        await store.async_save(data())  # (a reload or restart: a waiting leaving and the names are never lost)

    from homeassistant.helpers import entity_registry as er

    reg = er.async_get(hass)
    for name in saved.get("names", []):
        if name in guests_of(entry):
            # (moved to the guests while Home Assistant was away: no tracker - its registry entry goes too)
            parked.add(name)
            if eid := reg.async_get_entity_id("device_tracker", DOMAIN, f"{entry.entry_id}_presence_{slug(name)}"):
                reg.async_remove(eid)
            continue
        known[name] = EufyNestPresence(entry, name, links, (saved.get("state") or {}).get(name), save)
    add(list(known.values()))
    if rt is not None:
        rt.presence = known  # (the phone hints and the page's mirror read them)

    # "Brug til HA's personer": the linked people follow these trackers (or get their own back) - a moment after a change
    unsub_sync: list = []

    async def sync_persons(_now=None) -> None:
        unsub_sync.clear()
        if links is None:
            return
        o = entry.options
        if o.get("presence") and o.get("presence_persons"):
            await links.apply({n: t.entity_id for n, t in known.items() if t.entity_id})
        elif links.originals:
            await links.restore()

    @callback
    def sync_soon() -> None:
        if not unsub_sync:
            unsub_sync.append(async_call_later(hass, 2, sync_persons))

    if rt is not None:
        rt.sync_persons = sync_soon

    async def guests_changed() -> None:
        """Someone moved between "Bor her" and "Gæster": a guest's tracker goes (cleanly, out of the registry); one moved
        back gets theirs again at once - unknown until the cameras or the phone say otherwise."""
        g = guests_of(entry)
        house = set(entry.options.get("household") or [])
        gone = [n for n in known if n in g]
        for name in gone:
            t = known.pop(name)
            t.stop()
            parked.add(name)
            if t.entity_id and reg.async_get(t.entity_id):
                reg.async_remove(t.entity_id)  # (removes the entity too)
            elif t.hass is not None:
                await t.async_remove(force_remove=True)
        back = [n for n in sorted(parked) if n not in g and n not in known and n in house]
        for name in back:
            parked.discard(name)
            known[name] = EufyNestPresence(entry, name, links, None, save, restore=False)
        parked.difference_update({n for n in parked if n not in house})  # (forgotten altogether: nothing to bring back)
        if back:
            add([known[n] for n in back])
        if gone or back:
            save()
            sync_soon()  # (a linked Home Assistant person gets their own trackers back - or ours again)
            from . import mirror

            hass.async_create_task(mirror(hass, entry))  # (the page's home/away shows only who lives here)

    if rt is not None:
        rt.guests_changed = guests_changed
    @callback
    def _stop_sync() -> None:
        for u in unsub_sync:
            u()

    entry.async_on_unload(_stop_sync)
    entry.async_on_unload(flush)

    @callback
    def visit(kind: str, data: dict[str, Any]) -> None:
        if kind != "visit" or not entry.options.get("presence") or not data.get("visit"):
            return
        v = data["visit"]
        roles = dict(entry.options.get("camera_roles") or {})
        guests = guests_of(entry)  # (a guest is never home or away here - no tracker made, nothing changed)
        new = [p["name"] for p in v.get("people") or [] if p.get("name") and not p.get("maybe") and p["name"] not in known
               and p["name"] not in guests]
        for name in new:
            known[name] = EufyNestPresence(entry, name, links, None, save)
        if new:
            add([known[n] for n in new])
            save()
            sync_soon()
        done, skipped = changes(v, roles)
        # a name corrected away from someone ("Ikke Bo?" -> Al): what this visit did to Bo is taken back
        here = {p["name"] for p in v.get("people") or [] if p.get("name")}  # (still there as a "maybe": left as it is)
        for name, t in known.items():
            if name not in here and t.from_visit(v.get("id")):
                t.retract(v.get("id"))
        for name, state, info in done:
            if name in known and name not in guests:
                known[name].camera(state, info, v.get("id"))
        for name, why in skipped:
            if name in known:
                # out and in again on this visit: home, also when its first clips had just set them away
                if name not in guests and (seen := came_back(v, roles, name)) and known[name].back(seen, v.get("id"), sure=True):
                    continue
                if why != "maybe_back" and name not in guests and (seen := at_door(v, roles, name)) and known[name].back(seen, v.get("id")):
                    continue
                known[name].uncertain(why, v)
        if phone_hints(hass, entry) != getattr(rt, "hints_sent", None):
            from . import mirror

            hass.async_create_task(mirror(hass, entry))  # ("Telefonen kom lige hjem": the page hears it)

    entry.async_on_unload(async_dispatcher_connect(hass, SIGNAL_UPDATE.format(entry.entry_id), visit))

    @callback
    def _is_tracker(data) -> bool:
        return str(data.get("entity_id") or "").startswith(("device_tracker.", "person."))

    @callback
    def state_changed(event: Event) -> None:
        if not entry.options.get("presence"):
            return
        eid = event.data["entity_id"]
        if eid.startswith("person."):
            # a person taken over got another tracker on the People page: taken in (its own list keeps it)
            new = event.data.get("new_state")
            if links and eid in links.originals and new is not None and entry.options.get("presence_persons"):
                ours = (links.originals[eid] or {}).get("ours")
                if list(new.attributes.get("device_trackers") or []) != [ours]:
                    sync_soon()
            return
        came_home = False
        for t in known.values():
            if eid in t.phone_ids():
                came_home = t.phone_changed(eid, event.data.get("new_state")) or came_home
        if came_home:
            from . import mirror

            hass.async_create_task(mirror(hass, entry))  # (a visit just before may get "sandsynligvis" this person)

    entry.async_on_unload(hass.bus.async_listen(EVENT_STATE_CHANGED, state_changed, event_filter=_is_tracker))
    sync_soon()
    if not hass.is_running:
        # (at a start the people may not be loaded yet: once more when Home Assistant has started)
        started: list = []

        @callback
        def _started(_e) -> None:
            started.clear()
            sync_soon()

        started.append(hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STARTED, _started))

        @callback
        def _forget_started() -> None:
            for u in started:
                u()

        entry.async_on_unload(_forget_started)


def guests_of(entry) -> set[str]:
    """The household's guests (they don't live here): no tracker, no home/away."""
    return {str(n).strip() for n in (entry.options.get("guests") or []) if str(n).strip()}


def phone_hints(hass: HomeAssistant, entry, now: datetime | None = None) -> dict[str, str]:
    """{visit id: name}: a visit of the last half hour with nobody surely named, not leaving, and exactly one household
    person whose phone came home within PHONE_HINT_S of it. The add-on gives that name as "sandsynligvis" (phonehint.js)."""
    from .presence import infer

    rt = getattr(entry, "runtime_data", None)
    known: dict[str, EufyNestPresence] = getattr(rt, "presence", None) or {}
    client = getattr(rt, "client", None)
    if not known or client is None or not entry.options.get("presence"):
        return {}
    now = now or datetime.now(UTC)
    roles = dict(entry.options.get("camera_roles") or {})
    out = {}
    for vid, v in list((client.visits or {}).items()):
        start = _dt(v.get("start"))
        if not start or now - start > timedelta(minutes=30):
            continue
        people = [p for p in v.get("people") or [] if p]
        sure = {p["name"] for p in people if p.get("name") and not p.get("maybe")}
        if sure or any(p.get("name") and p.get("maybe") and p.get("source") not in ("hints", "phone") for p in people):
            continue  # (a face always wins)
        if not (people or "person" in (v.get("kinds") or []) or v.get("rang")):
            continue
        if infer(v, roles).get("direction") == "leaving":
            continue
        cands = [n for n, t in known.items() if (h := t.phone_home_at()) and abs((h - start).total_seconds()) <= PHONE_HINT_S]
        if len(cands) == 1:
            out[vid] = cands[0]
    return out


class EufyNestPresence(ScannerEntity, RestoreEntity):
    _attr_should_poll = False
    _attr_icon = "mdi:account-eye"

    def __init__(self, entry, name: str, links=None, saved: dict[str, Any] | None = None, save=None, restore: bool = True) -> None:
        self.entry, self.person = entry, name
        self._restore = restore  # (False: back from the guests - starts unknown, not as it was before)
        self.links, self._save = links, save or (lambda: None)
        self._attr_name = f"{name} (EufyNest)"
        self._uid = f"{entry.entry_id}_presence_{slug(name)}"
        self._home: bool | None = None
        self._info: dict[str, Any] = {}
        self._changes: list[dict[str, Any]] = []  # the last home/away changes (for the person's timeline on the app's page)
        saved = saved or {}
        self._cam: dict[str, Any] | None = saved.get("camera")  # the cameras' last clear signal {state, at, camera, how, confidence}
        self._pending: dict[str, Any] | None = saved.get("pending")  # a leaving waiting {at, due, visit, info}
        self._phones: dict[str, dict[str, str]] = dict(saved.get("phones") or {})  # phone -> {state, at}: its last change seen
        self._source: str | None = saved.get("source")
        self._since: str | None = saved.get("since")
        self._cam_before: dict[str, Any] | None = saved.get("camera_before")  # the camera's signal before the last visit's
        self._timer = None

    def dump(self) -> dict[str, Any]:
        return {"camera": self._cam, "pending": self._pending, "phones": self._phones, "source": self._source, "since": self._since,
                "camera_before": self._cam_before}

    @property
    def unique_id(self) -> str:
        return self._uid

    @property
    def entity_registry_enabled_default(self) -> bool:
        return True  # (HA makes a tracker without a device disabled otherwise: home/away was never seen)

    @property
    def source_type(self) -> SourceType:
        return SourceType.ROUTER  # (a tracker that is only home or not home; the cameras are where it's seen)

    @property
    def is_connected(self) -> bool | None:
        return self._home  # None: not seen coming or going yet - unknown

    # ---- the phone

    def linked(self) -> str | None:
        return self.links.link(self.person) if self.links and self.hass else None

    def phone_ids(self) -> list[str]:
        return self.links.phones(self.person) if self.links and self.hass else []

    @staticmethod
    def _phone_state(st) -> str | None:
        if st is None or st.state in (STATE_UNKNOWN, STATE_UNAVAILABLE, "", None):
            return None
        return "home" if st.state == "home" else "not_home"  # (another zone is not home)

    def _phone(self, now: datetime | None = None) -> dict[str, Any] | None:
        """The phone's clear signal now {state, at, entity} - the newest change of the person's phones; None: no phone, off, stale."""
        if not self.hass:
            return None
        now = now or datetime.now(UTC)
        best = None
        for eid in self.phone_ids():
            st = self.hass.states.get(eid)
            s = self._phone_state(st)
            heard = getattr(st, "last_reported", None) or getattr(st, "last_updated", None) if st else None
            if not s or (heard and now - heard > PHONE_STALE):
                continue
            rec = self._phones.get(eid)
            if not rec or rec.get("state") != s:
                # (a change we didn't see - while Home Assistant was away: its own time. Seen ones keep theirs, so a
                # restart doesn't make an old "home" look new)
                rec = self._phones[eid] = {"state": s, "at": _iso(st.last_changed)}
                self._save()
            at = _dt(rec["at"])
            if best is None or at > best["at"]:
                best = {"state": s, "at": at, "entity": eid}
        return best

    def phone_home_at(self) -> datetime | None:
        """When a phone of this person last came home (a change seen), or None."""
        p = self._phone()
        return p["at"] if p and p["state"] == "home" else None

    @callback
    def phone_changed(self, eid: str, new) -> bool:
        """A phone's state changed: its change kept, home/away again. -> whether it came home."""
        s = self._phone_state(new)
        if not s:
            return False
        rec = self._phones.get(eid)
        if rec and rec.get("state") == s:
            return False
        self._phones[eid] = {"state": s, "at": _iso(new.last_changed)}
        self._save()
        self._update()
        return s == "home"

    # ---- the cameras

    @callback
    def camera(self, state: str, info: dict[str, Any], visit: str | None = None) -> None:
        """A clear direction from the cameras: arriving at once; leaving after the grace (or at once, the phone gone too)."""
        now = datetime.now(UTC)
        at = _dt(info.get("at")) or now
        if at > now:
            at = now
        # an older visit named later (the evening's leaving at 20.59 named after the 21.13 arrival): what is newer stays -
        # it put her back out after she came home
        cur = _dt((self._cam or {}).get("at"))
        if cur and at < cur and (self._cam or {}).get("visit") != visit:
            return
        if state == "home":
            self._cancel()
            self._set_cam("home", at, info, visit)
            return
        if self._pending and self._pending.get("visit") == visit and visit:
            return  # (the same visit told again: its leaving already waits)
        due = at + timedelta(seconds=LEAVE_GRACE_S)
        phone = self._phone(now)
        if self._home is False or (phone and phone["state"] == "not_home") or due <= now:
            self._cancel()
            self._set_cam("not_home", at, info, visit)
            return
        self._cancel()
        self._pending = {"at": _iso(at), "due": _iso(due), "visit": visit, "info": self._slim(info)}
        self._save()
        self._schedule()
        self._update()

    @callback
    def back(self, seen: dict[str, Any], visit: str | None, sure: bool = False) -> bool:
        """Away, and now surely recognised at the door without a clear direction: home. -> whether it was so. sure: their
        own tracks went out and came in again (came_back) - the same visit, or soon after leaving, is fine then."""
        at, left = _dt(seen.get("at")), _dt(self._since)
        if self._home is not False or not at or (not sure and visit and self.from_visit(visit)):
            return False
        if sure and left and at <= left:
            return False
        if not sure and left and at - left < timedelta(seconds=AT_DOOR_AFTER_S):
            return False
        self.camera("home", {"at": seen["at"], "camera": seen.get("camera"), "direction": "arriving", "how": "at_door",
                             "confidence": CONF["at_door"]}, visit)
        return self._home is True

    @staticmethod
    def _slim(info: dict[str, Any]) -> dict[str, Any]:
        return {k: info.get(k) for k in ("camera", "direction", "how", "confidence", "crossed") if k != "crossed" or info.get(k)}

    def from_visit(self, visit: str | None) -> bool:
        """Did this visit set (or start a waiting leaving for) this person's camera signal?"""
        return bool(visit) and (self._cam or {}).get("visit") == visit or bool(self._pending and visit and self._pending.get("visit") == visit)

    @callback
    def retract(self, visit: str | None) -> None:
        """The visit's name was corrected away from this person ("Ikke Bo?"): what it did to them is taken back - the
        camera's signal from before it, its waiting leaving dropped, its change off the timeline."""
        if not self.from_visit(visit):
            return
        if self._pending and self._pending.get("visit") == visit:
            self._cancel()
        if (self._cam or {}).get("visit") == visit:
            self._cam, self._cam_before = self._cam_before, None
            self._changes = [c for c in self._changes if c.get("visit") != visit]
            self._home = None if not self._cam else self._home
            self._info = {**self._info, "uncertain": None}
        self._save()
        self._update()

    def cancel_visit(self, visit: str | None) -> None:
        """A visit that said "leaving" says otherwise now (out and back): its waiting leaving is dropped."""
        if self._pending and visit and self._pending.get("visit") == visit:
            self._cancel()
            self._update()

    def stop(self) -> None:
        """Going away (moved to the guests): a waiting leaving is never applied afterwards."""
        self._stop_timer()
        self._pending = None

    @callback
    def _stop_timer(self) -> None:
        if self._timer:
            self._timer()
            self._timer = None

    def _cancel(self) -> None:
        if self._timer:
            self._timer()
            self._timer = None
        if self._pending:
            self._pending = None
            self._save()

    def _schedule(self) -> None:
        if not self._pending or not self.hass:
            return
        due = _dt(self._pending["due"])
        if self._timer:
            self._timer()
        self._timer = async_track_point_in_utc_time(self.hass, self._due, due)

    @callback
    def _due(self, _now=None) -> None:
        """Ten minutes and not seen arriving again: away (unless something newer said otherwise)."""
        self._timer = None
        p, self._pending = self._pending, None
        if p:
            self._set_cam("not_home", _dt(p["at"]) or datetime.now(UTC), p.get("info") or {}, p.get("visit"))
        self._save()

    def _set_cam(self, state: str, at: datetime, info: dict[str, Any], visit: str | None = None) -> None:
        if visit and (self._cam or {}).get("visit") != visit:
            self._cam_before = self._cam  # (a name corrected on this visit later puts it back: retract)
        self._cam = {"state": state, "at": _iso(at), **self._slim(info), **({"visit": visit} if visit else {})}
        self._info = {"last_seen": info.get("camera"), "direction": info.get("direction"), "how": info.get("how"),
                      "confidence": info.get("confidence"), "when": _iso(at), "uncertain": None}
        self._save()
        self._update()

    @callback
    def seen(self, state: str, info: dict[str, Any]) -> None:
        """A clear camera signal applied now (no waiting)."""
        self._set_cam(state, datetime.now(UTC), info)

    def _update(self) -> None:
        """Camera and phone together: a leaving phone settles a waiting leaving; then the newest clear signal wins."""
        now = datetime.now(UTC)
        phone = self._phone(now)
        if self._pending and phone and phone["state"] == "not_home":
            p, self._pending = self._pending, None
            if self._timer:
                self._timer()
                self._timer = None
            self._cam = {"state": "not_home", "at": p["at"], **(p.get("info") or {})}
            self._info = {**self._info, "last_seen": (p.get("info") or {}).get("camera"), "when": p["at"], "uncertain": None}
            self._save()
        cands = []
        if self._cam and self._cam.get("state") in ("home", "not_home"):
            cands.append((_dt(self._cam["at"]) or now, 1, self._cam["state"], "camera"))
        if phone:
            cands.append((phone["at"], 0, phone["state"], "phone"))  # (the same moment: the camera's)
        if cands:
            at, _, state, source = max(cands)
            home = state == "home"
            if self._home != home:
                cam = (self._cam or {}).get("camera") if source == "camera" else None
                via = (self._cam or {}).get("visit") if source == "camera" else None
                self._changes = (self._changes + [{"home": home, "when": _iso(at), "camera": cam, "source": source,
                                                   **({"visit": via} if via else {})}])[-20:]
            if (self._home, self._source, self._since) != (home, source, _iso(at)):
                self._home, self._source, self._since = home, source, _iso(at)
                self._save()
        if self.hass is not None and self.entity_id:
            self.async_write_ha_state()  # (just made: written when it is added)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        from .teach import count_text, wants_more

        teacher = getattr(getattr(self.entry, "runtime_data", None), "teacher", None)
        c = (teacher.counts.get(self.person) if teacher else None) or {}
        lang = self.hass.config.language if self.hass else None
        phone = self._phone()
        # how well its face is taught: "lært 4 billeder (1 om natten)" - more are suggested until about 5, one at night
        return {"person": self.person, **self._info, "taught": count_text(c, lang), "taught_pictures": c.get("total", 0),
                "taught_night": c.get("night", 0), "suggest_more": wants_more(c), "changes": self._changes[-20:],
                # camera and phone, and which said it last
                "camera_state": (self._cam or {}).get("state"), "camera_when": (self._cam or {}).get("at"),
                "phone_state": phone["state"] if phone else None, "phone_when": _iso(phone["at"]) if phone else None,
                "phone": phone["entity"] if phone else None, "source": self._source, "last_change": self._since,
                "linked_person": self.linked(), "leaving_pending": (self._pending or {}).get("due"),
                # why it is home/away: crossed_boundary (the feet crossed the boundary line), seen_leaving, seen_arriving,
                # phone - and the crossing itself {dir, at, camera} when it was the line
                "reason": self._reason(), "crossed": self._crossed()}

    def _crossed(self) -> dict[str, Any] | None:
        c = (self._cam or {}).get("crossed") if self._source == "camera" else None
        if not c:
            return None
        when = _dt(c.get("at"))
        return {"dir": c.get("dir"), "camera": c.get("camera"), "when": _iso(when) if when else None}

    def _reason(self) -> str | None:
        if self._source == "phone":
            return "phone"
        cam = self._cam or {}
        if cam.get("how") == "crossed":
            return "crossed_boundary"
        return {"not_home": "seen_leaving", "home": "seen_arriving"}.get(cam.get("state"))

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if self._restore and (last := await self.async_get_last_state()) is not None:
            if self._home is None and last.state in ("home", "not_home"):
                self._home = last.state == "home"
                if self._cam is None:  # (from before 0.25: the camera was all there was)
                    self._cam = {"state": last.state, "at": last.attributes.get("when") or _iso(last.last_changed),
                                 "camera": last.attributes.get("last_seen")}
                    self._source = self._source or "camera"
                    self._since = self._since or self._cam["at"]
            self._info = {k: v for k, v in last.attributes.items()
                          if k in ("last_seen", "direction", "how", "confidence", "when", "uncertain")}
            self._changes = list(last.attributes.get("changes") or [])[-20:]
        elif self._cam and self._home is None:
            self._home = self._cam.get("state") == "home"
        if self._pending:
            if (_dt(self._pending.get("due")) or datetime.now(UTC)) <= datetime.now(UTC):
                self._due()  # (it fell due while Home Assistant was away)
            else:
                self._schedule()
        self.async_on_remove(self._stop_timer)
        self._update()

    @callback
    def uncertain(self, why: str, visit: dict[str, Any]) -> None:
        """Seen, but not sure enough to change anything: said in the attributes, the state stays."""
        # (maybe_back: an unnamed walk back may be them - never away on it; no_crossing: a boundary line in the house and
        # their feet never crossed it outwards - an earlier clip's leaving of this visit is dropped)
        if why in ("out_and_back", "maybe_back", "no_crossing"):
            self.cancel_visit(visit.get("id"))
        cams = [c.get("name") for c in visit.get("cameras") or []]
        self._info = {**self._info, "uncertain": why, "uncertain_seen": cams[-1] if cams else None,
                      "uncertain_when": datetime.now(UTC).isoformat(timespec="seconds")}
        if self.hass is not None and self.entity_id:
            self.async_write_ha_state()
