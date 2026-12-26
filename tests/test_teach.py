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


def unknown_visit(vid="20261226120000-9", maybe=None):
    v = visit(vid=vid, kinds=("motion",), labels=("person",))
    v["people"] = [{"name": maybe, "source": "compreface", "confidence": 0.8, "maybe": True}] if maybe else [
        {"name": None, "source": "compreface", "confidence": 0, "maybe": False}]
    return v


def test_buttons_never_more_than_three():
    v = unknown_visit()
    two = actions(v, ["Mor", "Far"], {}, "da")
    assert [a["title"] for a in two] == ["Det er Far", "Det er Mor", "Ukendt"], "2 names: all, and Ukendt"
    many = actions(v, ["Mor", "Far", "Ida", "Bo"], {"Ida": {"total": 4}, "Bo": {"total": 2}}, "da")
    assert [a["title"] for a in many] == ["Det er Ida", "Det er Bo", "Flere navne"], "more: the 2 most taught, and Flere navne"
    assert many[2]["action"] == "EUFYNEST_MORE|20261226120000-9|1"
    last = actions(v, ["Mor", "Far", "Ida", "Bo"], {"Ida": {"total": 4}, "Bo": {"total": 2}}, "da", page=1)
    assert [a["title"] for a in last] == ["Det er Far", "Det er Mor", "Ukendt"], "the last page: the rest, and Ukendt"
    seven = ["A", "B", "C", "D", "E", "F", "G"]
    seen = [a["title"] for p in range(4) for a in actions(v, seven, {}, "en", page=p) if a["action"].startswith("EUFYNEST_TEACH")]
    assert sorted(seen) == [f"It's {n}" for n in seven], "every one of 7 names can be reached"
    guess = actions(unknown_visit(maybe="Far"), ["Mor", "Far", "Ida"], {"Mor": {"total": 9}}, "da")
    assert guess[0]["title"] == "Det er Far", "the maybe guess first"
    assert guess[0]["action"] == "EUFYNEST_TEACH|20261226120000-9|Far"
    assert all(len(actions(v, ["A", "B", "C", "D", "E"][:n], {}, "en")) <= 3 for n in range(6))
    assert actions(v, [], {}, "da") == [], "no household names: no buttons"


def test_who_needs_teaching():
    assert needs_teaching(unknown_visit()) and needs_teaching(unknown_visit(maybe="Far"))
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
        assert [x["title"] for x in acts] == ["Det er Far", "Det er Mor", "Ukendt"] or [x["title"] for x in acts] == ["It's Far", "It's Mor", "Unknown"]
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


async def test_more_names_shows_the_next_page(hass):
    """#7 names: "Flere navne" shows the next two in the same notification, quietly."""
    from types import SimpleNamespace
    from custom_components.eufy_nest.teach import Teacher

    shown = []
    v = unknown_visit()
    notifier = SimpleNamespace(reshow=lambda vid, acts: shown.append((vid, acts)) or _done())
    entry = SimpleNamespace(options={"household": ["A", "B", "C", "D", "E"]}, entry_id="x",
                            runtime_data=SimpleNamespace(client=SimpleNamespace(visits={v["id"]: v}), notifier=notifier))
    t = Teacher(hass, entry)
    assert await t.more(v["id"], 1)
    assert [a["title"] for a in shown[0][1]][:2] == ["It's C", "It's D"]


async def _done():
    return None
