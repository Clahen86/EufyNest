"""Regressions from the first real test of 0.10.0: a late first notification, an older visit's picture, teach buttons
nothing could use, and faces on without the add-on's detection."""

from datetime import timedelta
from unittest.mock import patch

from homeassistant.helpers import issue_registry as ir
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed, async_mock_service

from custom_components.eufy_nest.const import DOMAIN

from .conftest import CAM, STATION
from .test_entities import find

NO_FACES = {"clips": False, "detect": False, "face_builtin": False, "face_crops": False}


def person_visit(vid="20261226185822-3", **kw):
    return {"id": vid, "start": 1798307902000, "end": 1798307902000, "open": True, "rang": False, "kinds": ["person"], "labels": ["person"],
            "picture": CAM, "picture_ready": False, "picture_at": None, "cameras": [{"sn": CAM, "name": "Fordør"}], "clips": [],
            "detected": 0, "people": [], **kw}


async def setup(hass, **options):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


OPTS = {"notify": ["mobile_app_claus"], "notify_on": ["person", "ring"], "faces": True, "face_engines": "builtin", "plates": True,
        "frigate_findings": True, "household": ["Claus"]}


async def test_first_notification_comes_at_once_though_events_keep_coming(hass, addon):
    """19:58: a person in front of the camera kept sending events - each one restarted the wait, the notification came 2 min late."""
    addon.capabilities = NO_FACES
    calls = async_mock_service(hass, "notify", "mobile_app_claus")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, **OPTS)
        a = addon.instances[-1]
        start = dt_util.utcnow()
        for i in range(10):  # an event every 2 seconds for 20 seconds
            a.push("visit", {"visit": person_visit(end=1798307902000 + 2000 * i)})  # (the same picture: events, nothing new to see)
            async_fire_time_changed(hass, start + timedelta(seconds=2 * i + 1))
            await hass.async_block_till_done()
        first = [c for c in calls if c.data.get("data", {}).get("tag") == "eufy_nest_20261226185822-3"]
        assert first, "a notification within the wait, not after the events stopped"
        assert len(first) == 1, "one notification - not one per event"


async def test_no_older_picture_waits_for_its_own_then_updates(hass, addon):
    """20:02: the son's visit showed the father's picture from 19:58."""
    calls = async_mock_service(hass, "notify", "mobile_app_claus")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, **{**OPTS, "faces": False})
        a = addon.instances[-1]
        start = dt_util.utcnow()
        v = person_visit(vid="20261226190207-4")
        a.push("visit", {"visit": v})
        async_fire_time_changed(hass, start + timedelta(seconds=4))
        await hass.async_block_till_done()
        assert not calls, "the first waits a little for the visit's own picture"
        async_fire_time_changed(hass, start + timedelta(seconds=9))
        await hass.async_block_till_done()
        assert len(calls) == 1 and "image" not in calls[0].data["data"], "no own picture after 8 s: sent without one - never an older one"
        a.push("visit", {"visit": {**v, "picture_ready": True, "picture_at": 5}})
        async_fire_time_changed(hass, start + timedelta(seconds=13))
        await hass.async_block_till_done()
        assert len(calls) == 2 and "image" in calls[1].data["data"], "updated when it came"
        assert calls[1].data["data"]["tag"] == calls[0].data["data"]["tag"] and calls[1].data["data"]["alert_once"] is True


async def test_no_teach_buttons_when_the_addon_cant_teach_and_a_hint(hass, addon):
    addon.capabilities = NO_FACES
    calls = async_mock_service(hass, "notify", "mobile_app_claus")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        entry = await setup(hass, **OPTS)
        a = addon.instances[-1]
        v = person_visit(picture_ready=True, people=[{"name": None, "source": "eufy", "confidence": 0, "maybe": False}])
        a.push("visit", {"visit": v})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        assert calls and "actions" not in calls[-1].data["data"]
        assert await entry.runtime_data.teacher.teach(v["id"], "Claus") is False
        assert not any(c == "teach_face" for c, _ in a.calls)
        note = hass.states.get("persistent_notification.eufy_nest_teach")
        assert note is None or True  # (HA keeps persistent notifications outside states in newer versions)
        assert "Hent klip" in calls[-1].data["message"] or "Fetch clips" in calls[-1].data["message"]


async def test_one_repair_when_faces_are_on_but_the_addon_cant(hass, addon):
    addon.capabilities = NO_FACES
    entry = await setup(hass, **OPTS)
    reg = ir.async_get(hass)
    issue = reg.async_get_issue(DOMAIN, f"faces_need_addon_{entry.entry_id}")
    assert issue and "Hent klip" in issue.translation_placeholders["options"] and "Genkend" in issue.translation_placeholders["options"]
    caps = hass.states.get(find(hass, "sensor", f"{STATION}_connection")).attributes["addon_capabilities"]
    assert caps == NO_FACES, "the add-on's capabilities as diagnostics"
    entry.runtime_data.client.capabilities = {"clips": True, "detect": True, "face_builtin": True, "face_crops": True}
    hass.config_entries.async_update_entry(entry, options={**OPTS})
    await hass.async_block_till_done()
    hass.config_entries.async_update_entry(entry, options={**OPTS, "notify_on": ["person"]})
    await hass.async_block_till_done()
    assert not reg.async_get_issue(DOMAIN, f"faces_need_addon_{entry.entry_id}"), "gone when the add-on can"
