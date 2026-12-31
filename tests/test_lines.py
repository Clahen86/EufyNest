"""Grænser 2.0 in Home Assistant: presence reads only the home lines, a count line's sensor (today, from local midnight),
the alert and kids lines' notifications, the one-time suggestion with its buttons, and a car over a car line."""

from unittest.mock import patch

from pytest_homeassistant_custom_component.common import MockConfigEntry, async_mock_service

from homeassistant.util import dt as dt_util

from custom_components.eufy_nest.const import DOMAIN
from custom_components.eufy_nest.lines import crossings, line_name, wants
from custom_components.eufy_nest.presence import changes

from .conftest import CAM
from .test_presence_boundary import door_out, lined
from .test_presence_people import ROLES, SHRINKS, AWAY_DOWN, T0, tr, visit

PHONE = "mobile_app_phone"


async def setup(hass, **options):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def got(v):
    done, skipped = changes(v, ROLES)
    return {n: (s, i["how"]) for n, s, i in done}, dict(skipped)


def with_lines(t, *cross):
    return {**t, "lines": [{"id": i, "kind": k, "dir": d, "at": a} for i, k, d, a in cross]}


# ---- presence: only the home lines ----

def test_presence_never_reads_the_other_lines():
    """An alert or count line crossed outwards is no "away": with no home line it is as before, with one it still needs
    the home line's own crossing."""
    plain = door_out()
    alerted = {**plain, "person_tracks": [with_lines(t, ("l1", "alert", "out", T0 + 3000), ("l2", "count", "out", T0 + 3000))
                                          for t in plain["person_tracks"]]}
    assert got(alerted) == got(plain) == ({"Anna": ("not_home", "size+move")}, {})
    drive = with_lines({**tr(CAM, "Anna", T0 + 5000, SHRINKS, bottoms=AWAY_DOWN), "bounded": True}, ("l1", "alert", "out", T0 + 7000))
    assert got(lined(visit([CAM], [drive]))) == ({}, {"Anna": "no_crossing"}), "the home line wasn't crossed - an alert line doesn't count"


def test_crossings_and_wants():
    v = {"person_tracks": [with_lines({"name": None, "like": "Cy", "clip": "c1", "first": 5, "sn": CAM}, ("l1", "kids", "out", 9))]}
    assert crossings(v) == [{"line": "l1", "kind": "kids", "dir": "out", "at": 9, "name": "Cy", "clip": "c1", "first": 5, "sn": CAM}]
    kids = {"kind": "kids", "enabled": True, "notify": {"on": True}, "persons": ["Cy"]}
    assert wants(kids, "out", "Cy") and not wants(kids, "in", "Cy") and not wants(kids, "out", "Bo")
    alert = {"kind": "alert", "enabled": True, "notify": {"on": True}, "dir": "in", "night_only": True}
    assert not wants(alert, "in", None, False) and wants(alert, "in", None, True) and not wants(alert, "out", None, True)
    assert line_name({"kind": "count", "sn": CAM}, "da", {CAM: {"name": "Garden"}}) == "Tæller – Garden"
    assert line_name({"kind": "count", "name": "Stien"}, "en") == "Stien"


# ---- the count sensor ----

async def test_count_sensor_today_and_new_lines(hass, addon):
    today = dt_util.now().date().isoformat()
    fake_lines = {"lc1": {"id": "lc1", "sn": CAM, "name": "Stien", "kind": "count", "enabled": True,
                         "count": {"day": today, "in": 2, "out": 3, "last": {"dir": "out", "at": 1_767_000_000_000}}},
                 "la1": {"id": "la1", "sn": CAM, "name": "", "kind": "alert", "enabled": True}}
    with patch.object(addon, "lines", fake_lines, create=True):
        await setup(hass)
    a = addon.instances[-1]
    a.lines = dict(fake_lines)
    st = hass.states.get("sensor.eufynest_stien")
    assert st is not None and st.state == "5"
    assert st.attributes["in"] == 2 and st.attributes["out"] == 3 and st.attributes["camera"] == "Garden"
    assert st.attributes["last_direction"] == "out"
    assert not [s for s in hass.states.async_all("sensor") if "alert" in s.entity_id], "only count lines get a sensor"
    # a crossing: the add-on tells the lines again
    a.lines["lc1"] = {**a.lines["lc1"], "count": {"day": today, "in": 2, "out": 4}}
    a.lines["lc2"] = {"id": "lc2", "sn": CAM, "name": "", "kind": "count", "enabled": True, "count": {"day": "2020-01-01", "in": 9, "out": 9}}
    a.push("boundary_lines", {"lines": list(a.lines.values())})
    await hass.async_block_till_done()
    assert hass.states.get("sensor.eufynest_stien").state == "6"
    new = [s for s in hass.states.async_all("sensor") if s.attributes.get("camera") == "Garden" and s.entity_id != "sensor.eufynest_stien"
           and "in" in s.attributes]
    assert len(new) == 1, "a line made later gets its sensor at once"
    assert new[0].state == "0", "yesterday's count: 0 from local midnight"
    # the line deleted: its sensor unavailable
    del a.lines["lc1"]
    a.push("boundary_lines", {"lines": list(a.lines.values())})
    await hass.async_block_till_done()
    assert hass.states.get("sensor.eufynest_stien").state == "unavailable"


# ---- notifications ----

def lined_visit(vid, tracks, **extra):
    return {"id": vid, "start": 1_767_000_000_000, "end": 1_767_000_010_000, "open": True, "rang": False, "kinds": ["person"], "picture": None,
            "cameras": [{"sn": CAM, "name": "Garden"}], "clips": [], "person_tracks": tracks, **extra}


async def test_alert_and_kids_notify_once_and_the_name_follows(hass, addon):
    calls = async_mock_service(hass, "notify", PHONE)
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=[PHONE])
        a = addon.instances[-1]
        a.lines = {"la": {"id": "la", "sn": CAM, "name": "Hoveddøren", "kind": "alert", "enabled": True, "dir": "out", "night_only": False,
                          "notify": {"on": True, "targets": []}, "persons": []},
                   "lk": {"id": "lk", "sn": CAM, "name": "Lågen", "kind": "kids", "enabled": True, "dir": "out", "night_only": False,
                          "notify": {"on": True, "targets": []}, "persons": ["Cy"]}}
        t = {"sn": CAM, "clip": "c1", "first": 100, "name": None}
        crossing = [("la", "alert", "out", 200), ("lk", "kids", "out", 200)]
        a.push("visit", {"visit": lined_visit("v1", [with_lines(t, *crossing)])})
        await hass.async_block_till_done()
        line_msgs = [c.data for c in calls if str(c.data["data"].get("tag", "")).startswith("eufy_nest_line_")]
        assert len(line_msgs) == 1, "the alert at once; kids waits for a name"
        assert "Hoveddøren" in line_msgs[0]["message"]
        # the same visit again, now with the name: the alert updated quietly, the kids line fires (Cy is one of its persons)
        a.push("visit", {"visit": lined_visit("v1", [with_lines({**t, "name": "Cy"}, *crossing)])})
        await hass.async_block_till_done()
        a.push("visit", {"visit": lined_visit("v1", [with_lines({**t, "name": "Cy"}, *crossing)])})
        await hass.async_block_till_done()
        line_msgs = [c.data for c in calls if str(c.data["data"].get("tag", "")).startswith("eufy_nest_line_")]
        assert len(line_msgs) == 3, [m["message"] for m in line_msgs]
        assert "Cy" in line_msgs[1]["message"] and line_msgs[1]["data"].get("alert_once") is True, "the alert updated with the name, quietly"
        assert "Cy" in line_msgs[2]["message"] and "Lågen" in line_msgs[2]["message"]
        # in, not out: nothing (the alert only out, kids only out)
        a.push("visit", {"visit": lined_visit("v2", [with_lines({**t, "name": "Cy"}, ("la", "alert", "in", 300), ("lk", "kids", "in", 300))])})
        await hass.async_block_till_done()
        assert len([c for c in calls if str(c.data["data"].get("tag", "")).startswith("eufy_nest_line_")]) == 3


async def test_the_suggestion_once_and_its_buttons(hass, addon):
    calls = async_mock_service(hass, "notify", PHONE)
    await setup(hass, notify=[PHONE])
    a = addon.instances[-1]
    s = {"sn": CAM, "points": [[0.1, 0.75], [0.9, 0.75]], "out": -1, "caught": 17, "n": 18, "sent": False}
    a.push("boundary_suggest", {"suggest": s})
    a.push("boundary_suggest", {"suggest": s})
    await hass.async_block_till_done()
    sent = [c.data for c in calls if c.data["data"].get("tag") == "eufy_nest_line_suggest"]
    assert len(sent) == 1
    assert [x["action"] for x in sent[0]["data"]["actions"]] == ["EUFYNEST_BD|use", "EUFYNEST_BD|no"]
    assert ("boundary_suggestion", {"answer": "sent"}) in a.calls
    hass.bus.async_fire("mobile_app_notification_action", {"action": "EUFYNEST_BD|use"})
    await hass.async_block_till_done()
    assert ("boundary_suggestion", {"answer": "use"}) in a.calls
    assert calls[-1].data["data"].get("tag") == "eufy_nest_line_suggest", "the notification says it's done"


async def test_no_suggestion_without_phones(hass, addon):
    calls = async_mock_service(hass, "notify", PHONE)
    await setup(hass)
    addon.instances[-1].push("boundary_suggest", {"suggest": {"sn": CAM, "sent": False}})
    await hass.async_block_till_done()
    assert calls == []


# ---- a car over a car line ----

async def test_car_crossing_facts(hass, addon):
    entry = await setup(hass, plates=True)
    plates = entry.runtime_data.plates
    plates.saved["AB12345"] = {"name": "Familiebilen", "looked_up": True,
                               "last_driver": {"names": ["Bo"], "maybe": False, "at": "2026-12-31T07:00:00+00:00"}}
    a = addon.instances[-1]
    out_at, in_at = 1_767_164_400_000, 1_767_193_200_000  # 07:00 and 15:00 UTC on 2025-12-31
    a.push("visit", {"visit": lined_visit("v3", [], car_moves=[{"line": "lc", "name": "Indkørslen", "dir": "out", "at": out_at, "plate": "AB12345"}])})
    a.push("visit", {"visit": lined_visit("v4", [], car_moves=[{"line": "lc", "name": "Indkørslen", "dir": "in", "at": in_at, "plate": "AB12345"}])})
    await hass.async_block_till_done()
    car = plates.saved["AB12345"]
    assert car["out_at"] == dt_util.utc_from_timestamp(out_at / 1000).isoformat(timespec="seconds")
    assert car["home_at"] == dt_util.utc_from_timestamp(in_at / 1000).isoformat(timespec="seconds")
    # an older crossing read late never goes back in time
    assert plates.moved({"car_moves": [{"dir": "in", "at": out_at, "plate": "AB12345"}]}) is False
    st = hass.states.get("sensor.eufynest_last_driver")
    assert st.attributes["cars"]["Familiebilen"]["home_at"] == car["home_at"]
