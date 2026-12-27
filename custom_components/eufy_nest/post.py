"""Guess the post: when the post or a parcel carrier usually comes - "Posten kommer nok mellem 11 og 12".

Learnt from the visits themselves: a package delivered (Eufy's own package detection), or a package event on a visit with an
unknown person. By weekday when that weekday has enough of them, else over all days. Nothing is said before 5 of them.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .const import DOMAIN

MIN_OBS = 5
MAX_OBS = 300

TEXT = {
    "da": {"expected": "Posten kommer nok mellem {a} og {b}", "came": "Posten har været her kl. {t}"},
    "en": {"expected": "The post usually comes between {a} and {b}", "came": "The post came at {t}"},
}


def is_post(visit: dict[str, Any]) -> bool:
    """A visit that was (very likely) the post or a parcel carrier."""
    kinds = visit.get("kinds") or []
    if "package_delivered" in kinds:
        return True
    people = visit.get("people") or []
    unknown = any(not p.get("name") for p in people) or (not people and "person" in (visit.get("labels") or []) + kinds)
    return unknown and any(str(k).startswith("package_") and k != "package_taken" for k in kinds)


def hour_text(h: int, lang: str | None) -> str:
    return f"{h:02d}" if (lang or "en")[:2] != "da" else str(h)


class PostGuess:
    def __init__(self, hass: HomeAssistant, entry) -> None:
        self.hass = hass
        self.store = Store(hass, 1, f"{DOMAIN}.post_{entry.entry_id}")
        self.obs: list[dict[str, Any]] = []  # [{id, at}] (at: ISO, local time)

    async def load(self) -> None:
        self.obs = list((await self.store.async_load() or {}).get("obs") or [])

    def observe(self, visit: dict[str, Any]) -> bool:
        """A new or changed visit: kept when it was the post (once per visit)."""
        if not visit.get("start") or not is_post(visit) or any(o["id"] == visit["id"] for o in self.obs):
            return False
        at = dt_util.as_local(dt_util.utc_from_timestamp(visit["start"] / 1000))
        self.obs.append({"id": visit["id"], "at": at.isoformat(timespec="minutes")})
        self.obs = self.obs[-MAX_OBS:]
        self.store.async_delay_save(lambda: {"obs": self.obs}, 5)
        return True

    def _times(self) -> list[datetime]:
        return [dt_util.as_local(datetime.fromisoformat(o["at"])) for o in self.obs]

    def expected(self, now: datetime | None = None) -> dict[str, Any] | None:
        """The hour the post most often comes - by today's weekday when 5+ of those, else every day. None before 5."""
        now = dt_util.as_local(now or dt_util.now())
        times = self._times()
        same = [t for t in times if t.weekday() == now.weekday()]
        use, by_weekday = (same, True) if len(same) >= MIN_OBS else (times, False)
        if len(use) < MIN_OBS:
            return None
        counts: dict[int, int] = {}
        for t in use:
            counts[t.hour] = counts.get(t.hour, 0) + 1
        h = max(sorted(counts), key=lambda k: counts[k])
        return {"from": h, "to": (h + 1) % 24, "count": counts[h], "observations": len(use), "by_weekday": by_weekday}

    def came_today(self, now: datetime | None = None) -> datetime | None:
        now = dt_util.as_local(now or dt_util.now())
        today = [t for t in self._times() if t.date() == now.date()]
        return max(today) if today else None

    def text(self, lang: str | None, now: datetime | None = None) -> str | None:
        t = TEXT.get((lang or "en")[:2], TEXT["en"])
        came = self.came_today(now)
        if came:
            return t["came"].format(t=came.strftime("%H.%M" if (lang or "")[:2] == "da" else "%H:%M"))
        e = self.expected(now)
        return t["expected"].format(a=hour_text(e["from"], lang), b=hour_text(e["to"], lang)) if e else None
