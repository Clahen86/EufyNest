"""Natpatrulje in Home Assistant: a night round's findings notify (one per finding, its picture, "Forkert"), a tap sends
the fix to the add-on and the same notification says "Rettet ✓"; no phones - nothing."""

from unittest.mock import patch

from pytest_homeassistant_custom_component.common import async_mock_service

from custom_components.eufy_nest.fix import parse, patrol_action
from custom_components.eufy_nest.patrol import message, pos_text

from .conftest import CAM
from .test_fix import PHONE, setup

ALERT = {"id": "patrol-m4x1y2", "sn": CAM, "name": "Fordør", "at": 1,
         "findings": [{"i": 0, "kind": "person", "pos": "p1", "picture": "patrol-m4x1y2-0"},
                      {"i": 1, "kind": "car", "pos": "home", "picture": "patrol-m4x1y2-1"}]}


def test_the_texts_and_the_button():
    assert message({"kind": "person", "pos": "p2"}, "Fordør", "da") == "Ukendt person ved Fordør (position 3)"
    assert message({"kind": "person", "pos": "home"}, "Fordør", "en") == "Unknown person at Fordør"
    assert message({"kind": "car", "pos": "home"}, "Fordør", "da") == "En bil mangler på sin faste plads ved Fordør"
    assert pos_text("l2", "da") == " (position venstre 2)"
    a = patrol_action("patrol-m4x1y2", 1, "da")
    assert a == {"action": "EUFYNEST_FIX|patrol-m4x1y2|patrol|1", "title": "Forkert"}
    assert parse(a["action"]) == {"visit": "patrol-m4x1y2", "what": "patrol", "i": 1}
    assert parse("EUFYNEST_FIX|patrol-x|patrol|nope") is None


async def test_a_finding_notifies_and_forkert_says_rettet(hass, addon):
    calls = async_mock_service(hass, "notify", PHONE)
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=[PHONE])
        a = addon.instances[-1]
        a.push("patrol_alert", {"alert": ALERT})
        await hass.async_block_till_done()
        sent = [c.data for c in calls if str(c.data["data"].get("tag", "")).startswith("eufy_nest_patrol_")]
        assert [x["message"] for x in sent] == ["Ukendt person ved Fordør (position 2)", "En bil mangler på sin faste plads ved Fordør"]
        assert sent[0]["title"] == "Natpatrulje"
        assert "/api/eufy_nest/visit/patrol-m4x1y2-0.jpg" in sent[0]["data"]["image"]
        assert [x["title"] for x in sent[1]["data"]["actions"]] == ["Forkert"]
        # the same alert again (a reconnect): not told twice
        a.push("patrol_alert", {"alert": ALERT})
        await hass.async_block_till_done()
        assert len([c for c in calls if str(c.data["data"].get("tag", "")).startswith("eufy_nest_patrol_")]) == 2
        hass.bus.async_fire("mobile_app_notification_action", {"action": sent[1]["data"]["actions"][0]["action"]})
        await hass.async_block_till_done()
        assert ("fix", {"visit": "patrol-m4x1y2", "what": "patrol", "i": 1}) in a.calls
        last = calls[-1].data
        assert last["data"]["tag"] == sent[1]["data"]["tag"] and "actions" not in last["data"]
        assert last["message"] == "Rettet ✓ – det fortæller jeg ikke igen"


async def test_no_phones_no_notification(hass, addon):
    calls = async_mock_service(hass, "notify", PHONE)
    await setup(hass)
    addon.instances[-1].push("patrol_alert", {"alert": ALERT})
    await hass.async_block_till_done()
    assert calls == []
