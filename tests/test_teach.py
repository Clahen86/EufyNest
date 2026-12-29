"""Teaching faces from the notification: the buttons (never more than 3), a tap -> teach_face and "Lært ✓", the count per
person (day/night), and "Ukendt" that keeps nothing."""

from datetime import timedelta
from unittest.mock import patch

from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed, async_mock_service

from custom_components.eufy_nest.const import DOMAIN
from custom_components.eufy_nest.teach import actions, count_text, is_night, needs_teaching, wants_more

from .conftest import BELL, CAM
from .test_visits import visit

CF = {"faces": True, "compreface_url": "http://cf:8000", "compreface_key": "k"}


def unknown_visit(vid="20261226120000-9", maybe=None, teachable=True):
    v = visit(vid=vid, kinds=("motion",), labels=("person",))
    v["teachable"] = teachable  # (the add-on found a usable face)
    v["people"] = [{"name": maybe, "source": "compreface", "confidence": 0.8, "maybe": True}] if maybe else [
        {"name": None, "source": "compreface", "confidence": 0, "maybe": False}]
    return v


def test_buttons_never_more_than_three():
    v = unknown_visit()
    uri = "/abc_eufy_nest?eufynest_visit=20261226120000-9"
    seven = ["A", "B", "C", "D", "E", "F", "G"]
    acts = actions(v, seven, {"C": {"total": 4}}, "da", uri)
    assert [a["title"] for a in acts] == ["C", "Vælg…", "Ukendt"], "the most likely name, Vælg… and Ukendt"
    assert acts[1] == {"action": "URI", "title": "Vælg…", "uri": uri}, "Vælg… opens the page at this visit"
    guess = actions(unknown_visit(maybe="Far"), ["Mor", "Far", "Ida"], {"Mor": {"total": 9}}, "da", uri)
    assert guess[0]["title"] == "Far", "the maybe guess first"
    assert guess[0]["action"] == "EUFYNEST_TEACH|20261226120000-9|Far"
    assert all(len(actions(v, seven[:n], {}, "en", uri)) <= 3 for n in range(8))
    assert [a["title"] for a in actions(v, [], {}, "da", uri)] == ["Vælg…", "Ukendt"], "no names yet: the page can add one"
    two = actions(v, ["Mor", "Far"], {}, "da")
    assert [a["title"] for a in two] == ["Far", "Mor", "Ukendt"], "no page known: up to 2 names"
    assert not any("MORE" in a["action"] for a in acts), "no paging any more"


def test_regression_0141_buttons_without_a_usable_face_name_the_visit():
    """0.14.1: no usable face (dark, no clip) - the buttons still name the visit (0.13.0 showed none)."""
    acts = actions(unknown_visit(teachable=False), ["Mor"], {}, "da", "/x?eufynest_visit=1")
    assert [a["title"] for a in acts] == ["Mor", "Vælg…", "Ukendt"]


def test_who_needs_teaching():
    assert needs_teaching(unknown_visit()) and needs_teaching(unknown_visit(maybe="Far"))
    nobody_named = visit(kinds=("person",))
    nobody_named["people"] = None
    assert needs_teaching(nobody_named), "Eufy saw a person, no face read: still 'who is it?'"
    assert not needs_teaching(visit(kinds=("motion",))), "just motion: nothing to ask"
    known = visit(kinds=("person",))
    known["people"] = [{"name": "Mor", "maybe": False}]
    assert not needs_teaching(known)


def test_the_count():
    assert count_text({"total": 4, "night": 1}, "da") == "lært 4 billeder (1 om natten)"
    assert wants_more({"total": 4, "night": 1}) and wants_more({"total": 6, "night": 0}) and not wants_more({"total": 5, "night": 1})
    from datetime import datetime

    local = dt_util.get_default_time_zone()  # (night is by Home Assistant's own clock)
    assert is_night(datetime(2026, 12, 26, 23, 30, tzinfo=local)) and not is_night(datetime(2026, 12, 26, 12, 0, tzinfo=local))


async def setup(hass, **options):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def test_notification_buttons_then_a_tap_teaches(hass, addon):
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        entry = await setup(hass, notify=["mobile_app_phone"], household=["Mor", "Far"], **CF)
        a = addon.instances[-1]
        v = unknown_visit()
        a.push("visit", {"visit": v})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        acts = calls[-1].data["data"]["actions"]
        assert [x["title"] for x in acts][0] in ("Far", "Mor") and acts[-1]["action"].startswith("EUFYNEST_UNKNOWN")
        hass.bus.async_fire("mobile_app_notification_action", {"action": f"EUFYNEST_TEACH|{v['id']}|Mor"})
        await hass.async_block_till_done()
        assert ("teach_face", {"visit": v["id"], "name": "Mor"}) in a.calls
        done = calls[-1].data
        assert done["data"]["tag"] == f"eufy_nest_{v['id']}" and "actions" not in done["data"], "the same notification, no buttons"
        assert "Mor ✓" in done["message"]
        assert entry.runtime_data.teacher.counts["Mor"]["total"] == 1


async def test_ukendt_keeps_nothing(hass, addon):
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    entry = await setup(hass, notify=["mobile_app_phone"], household=["Mor"], **CF)
    a = addon.instances[-1]
    v = unknown_visit()
    a.visits[v["id"]] = v
    hass.bus.async_fire("mobile_app_notification_action", {"action": f"EUFYNEST_UNKNOWN|{v['id']}"})
    await hass.async_block_till_done()
    assert not any(c == "teach_face" for c, _ in a.calls), "nothing taught"
    assert calls[-1].data == {"message": "clear_notification", "data": {"tag": f"eufy_nest_{v['id']}"}}
    assert entry.runtime_data.teacher.counts == {}


async def test_buttons_without_compreface_and_names_only_from_the_household(hass, addon):
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=["mobile_app_phone"], household=["Mor"], faces=True)
        a = addon.instances[-1]
        a.push("visit", {"visit": unknown_visit()})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        assert "actions" in calls[-1].data["data"], "the built-in engine: buttons with faces on alone"
        hass.bus.async_fire("mobile_app_notification_action", {"action": "EUFYNEST_TEACH|20261226120000-9|Stranger"})
        await hass.async_block_till_done()
        assert not any(c == "teach_face" for c, _ in a.calls), "a name not in the household is never taught"


async def test_no_buttons_when_only_compreface_and_it_isnt_set(hass, addon):
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=["mobile_app_phone"], household=["Mor"], faces=True, face_engines="compreface")
        addon.instances[-1].push("visit", {"visit": unknown_visit()})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        assert "actions" not in calls[-1].data["data"]


async def test_forget_face_deletes_prints_and_count(hass, addon):
    entry = await setup(hass, household=["Mor"], faces=True)
    entry.runtime_data.teacher.counts["Mor"] = {"total": 3, "night": 1}
    await hass.services.async_call(DOMAIN, "forget_face", {"name": "Mor"}, blocking=True)
    assert ("forget_face", {"name": "Mor"}) in addon.instances[-1].calls
    assert "Mor" not in entry.runtime_data.teacher.counts


async def test_engines_reach_the_addon(hass, addon):
    await setup(hass, faces=True, face_engines="both", builtin_threshold=0.45, compreface_url="http://cf:8000", compreface_key="k")
    last = [args for c, args in addon.instances[-1].calls if c == "set_faces"][-1]
    assert last["engines"] == "both" and last["builtin_threshold"] == 0.45


async def test_count_on_the_person(hass, addon):
    entry = await setup(hass, presence=True, camera_roles={CAM: "outside_in", BELL: "door"}, household=["Mor"], **CF)
    a = addon.instances[-1]
    v = visit(vid="20261226230000-1", cams=(CAM, BELL), kinds=("person",))
    from datetime import datetime

    v["start"] = int(datetime(2026, 12, 26, 23, 30, tzinfo=dt_util.get_default_time_zone()).timestamp() * 1000)
    v["people"] = [{"name": "Mor", "source": "eufy", "confidence": 0.9, "maybe": False}]
    a.visits[v["id"]] = v
    await entry.runtime_data.teacher.teach(v["id"], "Mor")
    a.push("visit", {"visit": v})
    await hass.async_block_till_done()
    st = next(s for s in hass.states.async_all("device_tracker") if s.attributes.get("person") == "Mor")
    assert st.attributes["taught_pictures"] == 1 and st.attributes["taught_night"] == 1 and st.attributes["suggest_more"] is True


async def test_pick_link_opens_the_page_at_the_visit(hass, addon):
    """'Vælg…' is a link to the add-on's panel (/<slug>) at this visit; the page reads ?eufynest_visit=."""
    from custom_components.eufy_nest.teach import panel_uri
    from homeassistant.components.frontend import DATA_PANELS

    assert panel_uri(hass, None, "v1") is None
    hass.data[DATA_PANELS] = {"abc_eufy_nest": object()}
    assert panel_uri(hass, "abc_eufy_nest", "v1") == "/abc_eufy_nest?eufynest_visit=v1"
    hass.data[DATA_PANELS] = {"lovelace": object()}
    assert panel_uri(hass, "abc_eufy_nest", "v1") == "/hassio/ingress/abc_eufy_nest?eufynest_visit=v1"


async def test_no_face_in_the_clip_is_said_on_the_notification(hass, addon):
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        entry = await setup(hass, notify=["mobile_app_phone"], household=["Mor"], faces=True)
        a = addon.instances[-1]
        v = unknown_visit()
        a.push("visit", {"visit": v})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        from custom_components.eufy_nest.client import AddonError

        async def call(cmd, **args):
            a.calls.append((cmd, args))
            if cmd == "teach_face":
                raise AddonError("no face found in the clip")
            return {}

        a.call = call
        assert not await entry.runtime_data.teacher.teach(v["id"], "Mor")
        assert entry.runtime_data.teacher.last_error == "no_face"
        assert calls[-1].data["message"] == "Kunne ikke finde et ansigt i klippet" or "face" in calls[-1].data["message"]


async def _done():
    return None


async def test_regression_0141_a_name_without_a_face_names_the_visit(hass, addon):
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        entry = await setup(hass, notify=["mobile_app_phone"], household=["Mor"], faces=True)
        a = addon.instances[-1]
        v = unknown_visit(teachable=False)
        a.push("visit", {"visit": v})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()

        async def call(cmd, **args):
            a.calls.append((cmd, args))
            return {"subject": args.get("name"), "named": True} if cmd == "teach_face" else {}

        a.call = call
        assert await entry.runtime_data.teacher.teach(v["id"], "Mor")
        assert entry.runtime_data.teacher.last_error == "named_only"
        assert "Mor" in calls[-1].data["message"] and ("learnt" in calls[-1].data["message"] or "læres" in calls[-1].data["message"])
        assert "Mor" not in entry.runtime_data.teacher.counts, "nothing taught: not counted"


async def test_regression_0150_a_corrected_name_moves_the_count(hass, addon):
    entry = await setup(hass, household=["Mor", "Far"], faces=True)
    t = entry.runtime_data.teacher
    t.counts = {"Mor": {"total": 3, "night": 1}}
    a = addon.instances[-1]
    a.push("ui_action", {"event": "ui_action", "ref": "u9", "action": "corrected", "args": {"from": "Mor", "to": "Far"}})
    await hass.async_block_till_done()
    assert t.counts["Mor"]["total"] == 2 and t.counts["Far"]["total"] == 1
    assert ("ui_result", {"ref": "u9", "ok": True, "result": {}, "error": None}) in a.calls


def test_a_group_asks_per_colour():
    """Several persons, no face: "Hvem er i den røde ramme?" with the names not given yet - then the blue one."""
    from custom_components.eufy_nest.teach import PERSON, ask_text, group_next

    v = {"id": "20261228164124-27", "kinds": ["person"], "people": [], "face_names": [], "group": {"n": 3, "names": [None, None, None]}}
    assert group_next(v) == 0 and needs_teaching(v)
    assert ask_text(v, "da") == "Hvem er i den røde ramme?"
    acts = actions(v, ["Person C", "Person B", "Person A"], {}, "da", "/x")
    assert [a["action"] for a in acts[:2]] == [f"{PERSON}|{v['id']}|0|Person A", f"{PERSON}|{v['id']}|0|Person B"]
    assert acts[2]["action"] == "URI" and len(acts) == 3
    v["group"]["names"] = ["Person C", None, None]
    assert ask_text(v, "da") == "Hvem er i den blå ramme?"
    assert all("Person C" not in a["action"] for a in actions(v, ["Person C", "Person B", "Person A"], {}, "da", "/x"))
    v["face_names"] = ["Person C"]  # a face found: the faces decide, no frames asked
    assert group_next(v) is None


def test_a_group_never_asks_for_an_animal_box():
    """The add-on puts a coloured frame round the dog too (kinds, from 0.26): the notification asks only for the persons -
    animals are named on the page. A group from before (no kinds) is all persons."""
    from custom_components.eufy_nest.teach import ask_text, group_next

    v = {"id": "20261229120000-3", "kinds": ["person"], "people": [], "face_names": [],
         "group": {"n": 3, "names": [None, None, None], "kinds": ["animal", "person", "person"]}}
    assert group_next(v) == 1
    assert ask_text(v, "en") == "Who is in the blue frame?"
    v["group"]["names"] = [None, "Anna", "Bo"]
    assert group_next(v) is None and not needs_teaching({**v, "people": [{"name": "Anna"}, {"name": "Bo"}]})
    v["group"] = {"n": 2, "names": [None, "Anna"], "kinds": ["person", "animal"]}  # (the blue one named, the red one still asked)
    assert group_next(v) == 0
    v["group"] = {"n": 2, "names": [None, None]}  # (older add-on: no kinds)
    assert group_next(v) == 0
