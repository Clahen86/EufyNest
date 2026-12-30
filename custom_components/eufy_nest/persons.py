"""EufyNest's names and Home Assistant's people: who is who, their phones, and "Brug til HA's personer".

A name is linked to a person by itself: a person picked under the household's people (household_persons - the manual
link) whose name is the same or starts with the same first name, else any person.* with the same name, else the one
person with the same first name (case ignored). Two people with that first name and no full match: no link.

The phone: the person's own trackers of a phone-like source (gps, router, bluetooth) - never EufyNest's own. With
"Brug til HA's personer" on (presence_persons), each linked person's trackers are set to EufyNest's combined tracker only,
through the person integration's storage (like the People page does); their own list is saved first and given back when
it's turned off or the integration is removed. The phone is then read from that saved list - never from the person
(which now holds our own tracker: it would read itself). People set in YAML can't be changed and are left alone.
"""

from __future__ import annotations

import logging
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.storage import Store

from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)
PHONE_SOURCES = ("gps", "router", "bluetooth", "bluetooth_le")
PERSON = "person"


def _first(n: str) -> str:
    return (n or "").strip().split(" ")[0].casefold()


def _name_of(hass: HomeAssistant, eid: str) -> str:
    st = hass.states.get(eid)
    return str((st.attributes.get("friendly_name") if st else None) or eid.split(".", 1)[-1].replace("_", " ").title())


def link(hass: HomeAssistant, options: dict[str, Any], name: str) -> str | None:
    """The person.* entity for one of EufyNest's names, or None."""
    want, first = (name or "").strip().casefold(), _first(name)
    if not want:
        return None
    picked = [e for e in options.get("household_persons") or [] if str(e).startswith("person.")]
    for eid in picked:
        if _name_of(hass, eid).casefold() == want:
            return eid
    for eid in picked:
        if _first(_name_of(hass, eid)) == first:
            return eid
    persons = [s.entity_id for s in hass.states.async_all(PERSON)]
    full = [e for e in persons if _name_of(hass, e).casefold() == want]
    if len(full) == 1:
        return full[0]
    same = [e for e in persons if _first(_name_of(hass, e)) == first]
    return same[0] if len(same) == 1 else None


def is_ours(hass: HomeAssistant, eid: str) -> bool:
    ent = er.async_get(hass).async_get(eid)
    return bool(ent and ent.platform == DOMAIN)


def phone_ok(hass: HomeAssistant, eid: str) -> bool:
    """A phone-like tracker (not EufyNest's, not another person's camera tracker)."""
    st = hass.states.get(eid)
    return bool(st and not is_ours(hass, eid) and str(st.attributes.get("source_type") or "") in PHONE_SOURCES)


def _collections(hass: HomeAssistant):
    """(yaml collection, storage collection) of the person integration. Newer Home Assistant keeps them in a
    PersonData object (2026.12: entity_component, storage_collection, yaml_collection), older ones in a tuple - read
    as a tuple only, "Brug til HA's personer" did nothing, without a word."""
    data = hass.data.get(PERSON)
    if data is None:
        return None, None
    if hasattr(data, "storage_collection"):
        return getattr(data, "yaml_collection", None), data.storage_collection
    if isinstance(data, tuple) and len(data) >= 2:
        return data[0], data[1]
    return None, None


class PersonLinks:
    """Which person each name is, the saved original trackers, and taking over / giving back the people's trackers."""

    def __init__(self, hass: HomeAssistant, entry) -> None:
        self.hass, self.entry = hass, entry
        self.store = Store(hass, 1, f"{DOMAIN}.persons_{entry.entry_id}")
        self.originals: dict[str, dict[str, Any]] = {}  # person entity -> {"id": storage id, "trackers": [...], "name": ...}
        self._yaml_said: set[str] = set()

    async def load(self) -> None:
        self.originals = dict((await self.store.async_load() or {}).get("originals") or {})

    async def _save(self) -> None:
        await self.store.async_save({"originals": self.originals})

    def link(self, name: str) -> str | None:
        return link(self.hass, self.entry.options, name)

    def phones(self, name: str, person: str | None = None) -> list[str]:
        """The phone trackers for a name: from the saved originals while EufyNest has the person, else the person's own."""
        pid = person or self.link(name)
        if not pid:
            return []
        if pid in self.originals:
            ids = list(self.originals[pid].get("trackers") or [])
        else:
            st = self.hass.states.get(pid)
            ids = list((st.attributes.get("device_trackers") if st else None) or [])
        return [e for e in ids if phone_ok(self.hass, e)]

    def _item(self, pid: str) -> tuple[str | None, dict | None, bool]:
        """(storage id, storage item, is yaml) for a person entity."""
        yaml, storage = _collections(self.hass)
        ent = er.async_get(self.hass).async_get(pid)
        uid = ent.unique_id if ent else None
        if storage is not None and uid and uid in storage.data:
            return uid, storage.data[uid], False
        is_yaml = bool(yaml is not None and uid and any(i.get("id") == uid for i in yaml.async_items()))
        return uid, None, is_yaml

    async def apply(self, ours: dict[str, str]) -> None:
        """ours: name -> our tracker's entity id. Each linked person's trackers become [ours]; people no longer linked get theirs back."""
        _yaml, storage = _collections(self.hass)
        if storage is None:
            if not getattr(self, "_no_store_said", False):
                self._no_store_said = True
                _LOGGER.warning("EufyNest: Home Assistant's people can't be found - \"Brug til HA's personer\" can't set their trackers")
            return
        taken: set[str] = set()
        for name, our in sorted(ours.items()):
            pid = self.link(name)
            if not pid or not our or pid in taken:
                continue
            uid, item, is_yaml = self._item(pid)
            if item is None:
                if is_yaml and pid not in self._yaml_said:
                    self._yaml_said.add(pid)
                    _LOGGER.info("EufyNest: %s is set in YAML - its trackers can't be changed from here, left alone", pid)
                continue
            taken.add(pid)
            cur = list(item.get("device_trackers") or [])
            mine = [t for t in cur if t != our and not is_ours(self.hass, t)]
            if pid not in self.originals:
                self.originals[pid] = {"id": uid, "trackers": mine, "name": name, "ours": our}
                await self._save()  # (saved before anything is changed)
            else:
                o = self.originals[pid]
                new = [t for t in mine if t not in o["trackers"]]  # (a phone added on the People page since: kept too)
                if new or o.get("id") != uid or o.get("ours") != our:
                    o["trackers"] = [*o["trackers"], *new]
                    o["id"], o["ours"] = uid, our
                    await self._save()
            if cur != [our]:
                await storage.async_update_item(uid, {"device_trackers": [our]})
                _LOGGER.info("EufyNest: %s now follows %s (camera and phone)", pid, our)
        for pid in [p for p in self.originals if p not in taken]:
            await self._give_back(pid)

    async def restore(self) -> None:
        """Every person EufyNest took over gets their own trackers back."""
        for pid in list(self.originals):
            await self._give_back(pid)

    async def _give_back(self, pid: str) -> None:
        o = self.originals.get(pid) or {}
        _yaml, storage = _collections(self.hass)
        uid = o.get("id")
        if storage is not None and uid and uid in storage.data:
            cur = list(storage.data[uid].get("device_trackers") or [])
            back = list(dict.fromkeys([*o.get("trackers", []), *(t for t in cur if t != o.get("ours") and not is_ours(self.hass, t))]))
            if back != cur:
                await storage.async_update_item(uid, {"device_trackers": back})
            _LOGGER.info("EufyNest: %s has its own trackers again", pid)
        self.originals.pop(pid, None)
        await self._save()
