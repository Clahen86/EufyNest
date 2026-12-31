"""Bor her / Gæster: a guest (grandparents, friends) is named like everyone, but never gets a home/away tracker and never
changes presence. Moved to the guests: the tracker goes, out of the entity registry; moved back: it returns at once.
Notifications mark a guest: "Cy (gæst) ved …"."""

from unittest.mock import patch

from pytest_homeassistant_custom_component.common import MockConfigEntry, async_mock_service

from homeassistant.helpers import entity_registry as er

from custom_components.eufy_nest.const import DOMAIN
from custom_components.eufy_nest.visits import text

from .conftest import BELL, CAM, MAINS
from .test_lines import PHONE, lined_visit, with_lines

ROLES = {CAM: "outside_in", BELL: "door", MAINS: "none"}


def v(cams, people, vid="x"):
    return {"id": vid, "rang": False, "cameras": [{"sn": sn, "name": sn[-4:]} for sn in cams], "tracks": [],
            "people": [{"name": n, "maybe": False, "source": "eufy", "confidence": 0.9} for n in people]}


async def setup(hass, **options):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def trackers(hass):
    return {s.attributes.get("person"): s for s in hass.states.async_all("device_tracker")}


async def test_a_guest_never_gets_a_tracker_nor_changes_presence(hass, addon):
    await setup(hass, presence=True, camera_roles=ROLES, household=["Anna", "Cy"], guests=["Cy"])
    addon.instances[-1].push("visit", {"visit": v([CAM, BELL], ["Anna", "Cy"])})  # outside, then the door: arriving
    await hass.async_block_till_done()
    t = trackers(hass)
    assert set(t) == {"Anna"}, "only who lives here"
    assert t["Anna"].state == "home"


async def test_moved_to_the_guests_the_tracker_goes_and_comes_back(hass, addon):
    entry = await setup(hass, presence=True, camera_roles=ROLES, household=["Anna", "Bo"])
    addon.instances[-1].push("visit", {"visit": v([CAM, BELL], ["Anna", "Bo"])})
    await hass.async_block_till_done()
    assert trackers(hass)["Bo"].state == "home"
    reg = er.async_get(hass)
    eid = trackers(hass)["Bo"].entity_id
    assert reg.async_get(eid)

    hass.config_entries.async_update_entry(entry, options={**entry.options, "guests": ["Bo"]})
    await hass.async_block_till_done()
    assert set(trackers(hass)) == {"Anna"}, "Bo's tracker is gone"
    assert reg.async_get(eid) is None, "out of the entity registry too - no unavailable leftover"
    assert hass.states.get(eid) is None
    addon.instances[-1].push("visit", {"visit": v([BELL, CAM], ["Bo"], vid="y")})  # seen again as a guest: nothing made
    await hass.async_block_till_done()
    assert "Bo" not in trackers(hass)
    assert "Bo" not in (entry.runtime_data.presence or {})

    hass.config_entries.async_update_entry(entry, options={**entry.options, "guests": []})
    await hass.async_block_till_done()
    t = trackers(hass)
    assert set(t) == {"Anna", "Bo"}, "moved back: the tracker returns at once"
    assert t["Bo"].state == "unknown", "not as it was weeks ago - until seen or the phone says"
    assert t["Anna"].state == "home", "the others untouched"


async def test_a_guest_saved_before_is_not_made_again_at_a_restart(hass, addon, hass_storage):
    hass_storage["eufy_nest.people_guest1"] = {"version": 1, "key": "eufy_nest.people_guest1",
                                               "data": {"names": ["Anna", "Cy"], "state": {}}}
    entry = MockConfigEntry(domain=DOMAIN, entry_id="guest1", data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN,
                            options={"presence": True, "camera_roles": ROLES, "household": ["Anna", "Cy"], "guests": ["Cy"]})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert set(trackers(hass)) == {"Anna"}
    hass.config_entries.async_update_entry(entry, options={**entry.options, "guests": []})
    await hass.async_block_till_done()
    assert set(trackers(hass)) == {"Anna", "Cy"}, "parked at the start: back when moved back"


def test_the_notification_marks_a_guest():
    visit = {"kinds": ["person"], "labels": ["person"], "rang": True, "cameras": [{"name": "Hoveddør"}],
             "people": [{"name": "Cy"}, {"name": "Anna"}]}
    assert text("da", visit, None, {"Cy"}) == "Cy (gæst) og Anna ved Hoveddør, ringede på"
    assert text("en", visit, None, {"Cy"}) == "Cy (guest) and Anna at Hoveddør, rang the bell"
    assert text("da", visit) == "Cy og Anna ved Hoveddør, ringede på", "no guests: as before"


async def test_a_line_and_a_visit_notification_mark_a_guest(hass, addon):
    calls = async_mock_service(hass, "notify", PHONE)
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=[PHONE], household=["Anna", "Cy"], guests=["Cy"])
        a = addon.instances[-1]
        a.lines = {"la": {"id": "la", "sn": CAM, "name": "Lågen", "kind": "alert", "enabled": True, "dir": "out", "night_only": False,
                          "notify": {"on": True, "targets": []}, "persons": []}}
        t = {"sn": CAM, "clip": "c1", "first": 100, "name": "Cy"}
        a.push("visit", {"visit": lined_visit("v1", [with_lines(t, ("la", "alert", "out", 200))])})
        await hass.async_block_till_done()
        msgs = [c.data["message"] for c in calls if str(c.data["data"].get("tag", "")).startswith("eufy_nest_line_")]
        assert msgs == ["Cy (guest) went out over Lågen"]
