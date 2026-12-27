"""Home / away per known person, from the cameras only (off unless "presence" is turned on in the options).

A tracker is made by itself the first time a known name is seen (from Eufy or CompreFace) and kept across restarts. It
starts unknown; it changes only on a clear direction with a sure name (presence.changes). It can be added to a Home
Assistant person (Settings → People) like any tracker.
"""

from __future__ import annotations

from datetime import UTC, datetime
import re
from typing import Any

from homeassistant.components.device_tracker import ScannerEntity, SourceType
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.restore_state import RestoreEntity
from homeassistant.helpers.storage import Store

from .const import DOMAIN, SIGNAL_UPDATE
from .presence import changes


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "person"


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    store = Store(hass, 1, f"{DOMAIN}.people_{entry.entry_id}")
    known: dict[str, EufyNestPresence] = {}
    for name in (await store.async_load() or {}).get("names", []):
        known[name] = EufyNestPresence(entry, name)
    add(list(known.values()))

    @callback
    def visit(kind: str, data: dict[str, Any]) -> None:
        if kind != "visit" or not entry.options.get("presence") or not data.get("visit"):
            return
        v = data["visit"]
        roles = dict(entry.options.get("camera_roles") or {})
        new = [p["name"] for p in v.get("people") or [] if p.get("name") and not p.get("maybe") and p["name"] not in known]
        for name in new:
            known[name] = EufyNestPresence(entry, name)
        if new:
            add([known[n] for n in new])
            store.async_delay_save(lambda: {"names": sorted(known)}, 1)
        done, skipped = changes(v, roles)
        for name, state, info in done:
            if name in known:
                known[name].seen(state, info)
        for name, why in skipped:
            if name in known:
                known[name].uncertain(why, v)

    entry.async_on_unload(async_dispatcher_connect(hass, SIGNAL_UPDATE.format(entry.entry_id), visit))


class EufyNestPresence(ScannerEntity, RestoreEntity):
    _attr_should_poll = False
    _attr_icon = "mdi:account-eye"

    def __init__(self, entry, name: str) -> None:
        self.entry, self.person = entry, name
        self._attr_name = f"{name} (EufyNest)"
        self._uid = f"{entry.entry_id}_presence_{slug(name)}"
        self._home: bool | None = None
        self._info: dict[str, Any] = {}
        self._changes: list[dict[str, Any]] = []  # the last home/away changes (for the person's timeline on the app's page)

    @property
    def unique_id(self) -> str:
        return self._uid

    @property
    def source_type(self) -> SourceType:
        return SourceType.ROUTER  # (a tracker that is only home or not home; the cameras are where it's seen)

    @property
    def is_connected(self) -> bool | None:
        return self._home  # None: not seen coming or going yet - unknown

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        from .teach import count_text, wants_more

        teacher = getattr(self.entry.runtime_data, "teacher", None)
        c = (teacher.counts.get(self.person) if teacher else None) or {}
        lang = self.hass.config.language if self.hass else None
        # how well its face is taught: "lært 4 billeder (1 om natten)" - more are suggested until about 5, one at night
        return {"person": self.person, **self._info, "taught": count_text(c, lang), "taught_pictures": c.get("total", 0),
                "taught_night": c.get("night", 0), "suggest_more": wants_more(c), "changes": self._changes[-20:]}

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if self._home is None and (last := await self.async_get_last_state()) is not None:
            if last.state in ("home", "not_home"):
                self._home = last.state == "home"
            self._info = {k: v for k, v in last.attributes.items()
                          if k in ("last_seen", "direction", "how", "confidence", "when", "uncertain")}
            self._changes = list(last.attributes.get("changes") or [])[-20:]

    @callback
    def seen(self, state: str, info: dict[str, Any]) -> None:
        if self._home != (state == "home"):
            self._changes = (self._changes + [{"home": state == "home", "when": datetime.now(UTC).isoformat(timespec="seconds"),
                                               "camera": info.get("camera")}])[-20:]
        self._home = state == "home"
        self._info = {"last_seen": info.get("camera"), "direction": info.get("direction"), "how": info.get("how"),
                      "confidence": info.get("confidence"), "when": datetime.now(UTC).isoformat(timespec="seconds"), "uncertain": None}
        if self.hass is not None and self.entity_id:
            self.async_write_ha_state()  # (just made: written when it is added)

    @callback
    def uncertain(self, why: str, visit: dict[str, Any]) -> None:
        """Seen, but not sure enough to change anything: said in the attributes, the state stays."""
        cams = [c.get("name") for c in visit.get("cameras") or []]
        self._info = {**self._info, "uncertain": why, "uncertain_seen": cams[-1] if cams else None,
                      "uncertain_when": datetime.now(UTC).isoformat(timespec="seconds")}
        if self.hass is not None and self.entity_id:
            self.async_write_ha_state()
