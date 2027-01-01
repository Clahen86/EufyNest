""""Det var forkert": a correction button where EufyNest was sure - which buttons (never more than Android's 3, after the
teach buttons), what a tap sends to the add-on, and the notification saying "Rettet ✓"."""

from datetime import timedelta
from unittest.mock import patch

from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed, async_mock_service

from custom_components.eufy_nest.const import DOMAIN
from custom_components.eufy_nest.fix import line_action, parse, sure_names, visit_actions

from .conftest import CAM
from .test_lines import lined_visit, with_lines
from .test_visits import visit

PHONE = "mobile_app_phone"


async def setup(hass, **options):
    hass.config.language = "da"
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def sure_visit(vid="20261226120000-5", names=("Anna",), **extra):
    v = visit(vid=vid, labels=("person",))
    v["people"] = [{"name": n, "source": "builtin", "confidence": 0.9, "maybe": False} for n in names]
    return {**v, **extra}


def test_which_buttons_where_it_was_sure():
    v = sure_visit(names=("Anna", "Bo"))
    acts = visit_actions(v, "da")
    assert [a["title"] for a in acts] == ["Ikke Anna", "Ikke Bo"]
    assert acts[0]["action"] == f"EUFYNEST_FIX|{v['id']}|not|Anna"
    # a maybe, or a name the owner gave, is no sure answer of EufyNest's
    m = sure_visit()
    m["people"] = [{"name": "Anna", "maybe": True, "source": "hints"}, {"name": "Bo", "source": "manual", "maybe": False}]
    assert sure_names(m) == [] and visit_actions(m, "da") == []
    # one of each kind first: a name, the car, the animal - never more than the room left
    car = sure_visit(names=("Anna", "Bo", "Cy"), drove={"plate": "AB12345", "names": ["Anna"], "at": 1})
    car["animals"] = [{"name": "Felix", "maybe": False, "kind": "cat"}]
    assert [a["title"] for a in visit_actions(car, "da")] == ["Ikke Anna", "Bilen holdt stille", "Ikke Felix"]
    assert [a["title"] for a in visit_actions(car, "en", room=1)] == ["Not Anna"]
    assert visit_actions(car, "da", room=0) == []
    pet = visit(labels=("animal",))
    pet["animals"] = [{"name": None, "maybe": False, "kind": "dog"}]
    assert [a["title"] for a in visit_actions(pet, "da")] == ["Ikke et dyr"]
    moved = visit(labels=("car",))
    moved["car_moves"] = [{"line": "lc", "dir": "in", "at": 5}]
    assert [a["action"].split("|")[2] for a in visit_actions(moved, "da")] == ["parked"]


def test_parsing_the_actions():
    assert parse("EUFYNEST_FIX|v1|not|Anna") == {"visit": "v1", "what": "not", "name": "Anna"}
    assert parse("EUFYNEST_FIX|v1|parked") == {"visit": "v1", "what": "parked", "line": False}
    assert parse("EUFYNEST_FIX|v1|animal|0|") == {"visit": "v1", "what": "animal", "i": 0, "name": None}
    assert parse("EUFYNEST_FIX|v1|animal|1|Felix") == {"visit": "v1", "what": "animal", "i": 1, "name": "Felix"}
    assert parse("EUFYNEST_FIX|v1|line|la|200") == {"visit": "v1", "what": "line", "line": "la", "at": 200}
    assert parse(line_action("v1", "la", 200, "da")["action"])["what"] == "line"
    assert parse(line_action("v1", "lc", None, "da", car=True)["action"]) == {"visit": "v1", "what": "parked", "line": True}
    assert parse("EUFYNEST_TEACH|v1|Anna") is None and parse("EUFYNEST_FIX|v1|line|la|x") is None


async def test_a_sure_name_gets_ikke_x_and_a_tap_corrects_it(hass, addon):
    calls = async_mock_service(hass, "notify", PHONE)
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=[PHONE], household=["Anna", "Bo"], faces=True)
        a = addon.instances[-1]
        v = sure_visit()
        a.push("visit", {"visit": v})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        acts = calls[-1].data["data"]["actions"]
        assert [x["title"] for x in acts] == ["Ikke Anna"]
        hass.bus.async_fire("mobile_app_notification_action", {"action": acts[0]["action"]})
        await hass.async_block_till_done()
        assert ("fix", {"visit": v["id"], "what": "not", "name": "Anna"}) in a.calls
        done = calls[-1].data
        assert done["data"]["tag"] == f"eufy_nest_{v['id']}" and "actions" not in done["data"]
        assert done["message"].startswith("Rettet ✓")
        # the visit told again (now unknown): the correction stays said under its text
        a.push("visit", {"visit": {**v, "people": [{"name": None, "source": "builtin", "maybe": False}]}})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=15))
        await hass.async_block_till_done()
        assert "Rettet ✓ – ikke Anna" in calls[-1].data["message"]


async def test_teach_buttons_first_and_never_more_than_three(hass, addon):
    calls = async_mock_service(hass, "notify", PHONE)
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=[PHONE], household=["Anna", "Bo"], faces=True)
        a = addon.instances[-1]
        v = sure_visit(names=("Anna",))
        v["people"].append({"name": None, "source": "builtin", "maybe": False})  # (and someone unknown)
        v["teachable"] = True
        a.push("visit", {"visit": v})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        acts = calls[-1].data["data"]["actions"]
        assert len(acts) <= 3
        assert acts[0]["action"].startswith("EUFYNEST_TEACH"), "who is it? comes first"


async def test_the_car_stood_parked_and_its_drive_goes(hass, addon):
    calls = async_mock_service(hass, "notify", PHONE)
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        entry = await setup(hass, notify=[PHONE], notify_on=["person", "car"])
        a = addon.instances[-1]
        plates = entry.runtime_data.plates
        plates.saved["AB12345"] = {"plate": "AB12345", "name": "Familiebilen", "drives": [{"visit": "old", "names": ["Bo"], "at": "x"}]}
        v = visit(vid="20261226120000-7", labels=("car",))
        v["drove"] = {"plate": "AB12345", "names": ["Anna"], "maybe": False, "at": 1798286400000}
        plates.drove(v)
        assert plates.saved["AB12345"]["last_driver"]["names"] == ["Anna"]
        a.push("visit", {"visit": v})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        acts = calls[-1].data["data"]["actions"]
        assert [x["title"] for x in acts] == ["Bilen holdt stille"]
        hass.bus.async_fire("mobile_app_notification_action", {"action": acts[0]["action"]})
        await hass.async_block_till_done()
        assert ("fix", {"visit": v["id"], "what": "parked"}) in a.calls
        assert plates.saved["AB12345"]["last_driver"]["names"] == ["Bo"], "the drive before it is the last again"
        assert calls[-1].data["message"] == "Rettet ✓ – bilen holdt stille"


async def test_a_line_alert_gets_forkert_and_says_rettet(hass, addon):
    calls = async_mock_service(hass, "notify", PHONE)
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=[PHONE])
        a = addon.instances[-1]
        a.lines = {"la": {"id": "la", "sn": CAM, "name": "Hoveddøren", "kind": "alert", "enabled": True, "dir": "both", "night_only": False,
                          "notify": {"on": True, "targets": []}, "persons": []}}
        t = {"sn": CAM, "clip": "c1", "first": 100, "name": None}
        a.push("visit", {"visit": lined_visit("v9", [with_lines(t, ("la", "alert", "out", 200))])})
        await hass.async_block_till_done()
        sent = [c.data for c in calls if str(c.data["data"].get("tag", "")).startswith("eufy_nest_line_")]
        assert [x["title"] for x in sent[-1]["data"]["actions"]] == ["Forkert"]
        hass.bus.async_fire("mobile_app_notification_action", {"action": sent[-1]["data"]["actions"][0]["action"]})
        await hass.async_block_till_done()
        assert ("fix", {"visit": "v9", "what": "line", "line": "la", "at": 200}) in a.calls
        last = calls[-1].data
        assert last["data"]["tag"] == sent[-1]["data"]["tag"] and "actions" not in last["data"]
        assert last["message"] == "Rettet ✓ – ingen krydsning"


async def test_the_addon_refusing_is_said(hass, addon):
    from custom_components.eufy_nest.client import AddonError

    calls = async_mock_service(hass, "notify", PHONE)
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=[PHONE], faces=True)
        a = addon.instances[-1]
        v = sure_visit()
        a.push("visit", {"visit": v})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        real = a.call

        async def call(cmd, **args):
            if cmd == "fix":
                raise AddonError("no such visit")
            return await real(cmd, **args)

        a.call = call
        hass.bus.async_fire("mobile_app_notification_action", {"action": f"EUFYNEST_FIX|{v['id']}|not|Anna"})
        await hass.async_block_till_done()
        assert calls[-1].data["message"] == "Kunne ikke rettes"
