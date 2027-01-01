"""Visits: the event entity, the last-visit sensor, one notification per visit updated by its tag, files behind login."""

import asyncio
from datetime import timedelta
from unittest.mock import patch

from homeassistant.core import ServiceCall
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed, async_mock_service

from custom_components.eufy_nest.const import DOMAIN

from .conftest import BELL, CAM, STATION
from .test_entities import find


def visit(vid="20261226120000-1", cams=(CAM,), rang=False, clips=(), open_=True, kinds=("motion", "person"), labels=(), none=False):
    return {"id": vid, "start": 1798286400000, "end": 1798286430000, "open": open_, "rang": rang,
            "kinds": list(kinds) + (["ring"] if rang else []), "labels": list(labels), "none": none,
            "picture": cams[-1], "picture_at": None, "cameras": [{"sn": sn, "name": {CAM: "Garden", BELL: "Door"}[sn]} for sn in cams],
            "clips": [{"id": c, "sn": CAM} for c in clips]}


async def setup(hass, notify=None):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN,
                            options={"notify": notify} if notify else {})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def test_visit_event_entity_steps(hass, addon):
    await setup(hass)
    eid = find(hass, "event", f"{STATION}_visit")
    a = addon.instances[-1]
    fired = []
    hass.bus.async_listen("state_changed", lambda e: e.data["entity_id"] == eid
                        and (t := e.data["new_state"].attributes.get("event_type")) and fired.append(t))
    # one at a time: an event entity's state is the time it fired - two in the same instant are one state change
    for v in (visit(), visit(cams=(CAM, BELL), rang=True), visit(cams=(CAM, BELL), rang=True, clips=("v-0002-1",)),
              visit(cams=(CAM, BELL), rang=True, clips=("v-0002-1",), open_=False)):
        a.push("visit", {"visit": v})
        await hass.async_block_till_done()
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(milliseconds=5))
        await asyncio.sleep(0.002)
    assert fired == ["started", "rang", "clip", "ended"]
    st = hass.states.get(eid)
    assert st.attributes["cameras"] == ["Garden", "Door"] and st.attributes["rang"] is True
    assert st.attributes["clips"] == ["/api/eufy_nest/clip/v-0002-1.mp4"]
    last = hass.states.get(find(hass, "sensor", f"{STATION}_last_visit"))
    assert last.state.startswith("2026-12-26") and last.attributes["cameras"] == ["Garden", "Door"]


async def test_no_notifications_unless_a_phone_is_picked(hass, addon):
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    await setup(hass)
    addon.instances[-1].push("visit", {"visit": visit()})
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()
    assert calls == []


async def test_one_notification_per_visit_updated_by_its_tag(hass, addon):
    calls: list[ServiceCall] = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=["mobile_app_phone"])
        a = addon.instances[-1]
        a.push("visit", {"visit": visit()})
        a.push("visit", {"visit": visit(cams=(CAM, BELL))})  # within the debounce: one message
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        assert len(calls) == 1
        first = calls[0].data
        assert first["message"].startswith("Person ved Garden → Door") or first["message"].startswith("Person at Garden → Door")
        assert first["data"]["tag"] == f"eufy_nest_{visit()['id']}"
        assert "authSig=" in first["data"]["image"] and first["data"]["image"].startswith("https://home.example/api/eufy_nest/visit/")
        a.push("visit", {"visit": visit(cams=(CAM, BELL), rang=True, clips=("v-0002-1",))})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=10))
        await hass.async_block_till_done()
        assert len(calls) == 2
        upd = calls[1].data
        assert upd["data"]["tag"] == first["data"]["tag"], "the same notification, updated"
        assert upd["data"]["alert_once"] is True
        assert "/api/eufy_nest/clip/v-0002-1.mp4" in upd["data"]["clickAction"] and "authSig=" in upd["data"]["clickAction"]
        a.push("visit", {"visit": visit(cams=(CAM, BELL), rang=True, clips=("v-0002-1",), open_=False)})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=20))
        await hass.async_block_till_done()
        assert len(calls) == 2, "only closed: nothing new to see, no new message"


async def test_files_only_with_login_or_signed(hass, addon, hass_client, hass_client_no_auth):
    await setup(hass)
    addon.instances[-1].files[("clip", "v-0002-1")] = b"mp4data"
    anon = await hass_client_no_auth()
    assert (await anon.get("/api/eufy_nest/clip/v-0002-1.mp4")).status == 401
    from homeassistant.components.http.auth import async_sign_path

    signed = async_sign_path(hass, "/api/eufy_nest/clip/v-0002-1.mp4", timedelta(minutes=5))
    r = await anon.get(signed)
    assert r.status == 200 and await r.read() == b"mp4data"
    user = await hass_client()
    assert (await user.get("/api/eufy_nest/clip/..%2Fsecret.mp4")).status in (400, 404)
    assert (await user.get("/api/eufy_nest/visit/nope-1.jpg")).status == 404


async def test_options_pick_phones(hass, addon):
    async_mock_service(hass, "notify", "mobile_app_phone")
    entry = await setup(hass)
    r = await hass.config_entries.options.async_init(entry.entry_id)
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"advanced": True})
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"notify": ["mobile_app_phone"]})
    await hass.async_block_till_done()
    assert entry.options["notify"] == ["mobile_app_phone"]
    assert entry.runtime_data.notifier.targets == ["mobile_app_phone"]


def test_0160_several_names_are_joined():
    """'Anna, Bo og Cy ved Fordør' - every named person in the notification."""
    from custom_components.eufy_nest.visits import text

    v = visit()
    v["people"] = [{"name": "Anna"}, {"name": "Bo"}, {"name": "Cy"}]
    assert text("da", v).startswith("Anna, Bo og Cy ved")
    v["people"] = [{"name": "Anna"}, {"name": "Bo"}]
    assert text("en", v).startswith("Anna and Bo at")


def test_0170_package_rules():
    """Delivered: always a notification; taken by someone known: quiet ("Anna tog pakken"); unknown: a clear one."""
    from custom_components.eufy_nest.visits import text, worth

    v = visit(kinds=("package_delivered",))
    on = ["person", "ring", "package"]
    assert worth(v, on) and text("da", v) == "Pakke leveret ved Garden"
    taken = visit(kinds=("package_taken", "person"))
    taken["people"] = [{"name": None}]
    assert worth(taken, on) and text("da", taken) == "Pakken ved Garden blev taget – ukendt person"
    taken["people"] = [{"name": "Anna", "maybe": False}]
    assert not worth(taken, on), "someone known took it: quiet"
    assert text("da", taken) == "Anna tog pakken"
    taken["people"] = [{"name": "Bo", "maybe": True, "source": "hints"}]
    assert not worth(taken, on), "probably Bo: quiet too"
    assert not worth(visit(kinds=("package_delivered",)), ["person"]), "packages off: no notification for it"


async def test_0170_stranded_reminder_once_and_not_at_night(hass):
    from datetime import datetime
    from unittest.mock import patch

    from custom_components.eufy_nest.visits import Notifier
    from homeassistant.util import dt as dt_util

    n = Notifier(hass, ["mobile_app_phone"], ["package"])
    sent = []

    async def fake_notify(payload):
        sent.append(payload["message"])

    n._notify = fake_notify
    day = dt_util.as_local(datetime(2026, 12, 27, 14, 0, tzinfo=dt_util.get_default_time_zone()))
    with patch("homeassistant.util.dt.now", return_value=day):
        n.stranded("Fordør", "CAM1")
        n.stranded("Fordør", "CAM1")
        await hass.async_block_till_done()
    assert sent == ["The package is still at Fordør"] or sent == ["Pakken ligger stadig ved Fordør"], "once"
    sent.clear()
    n.package_gone("CAM1")
    night = dt_util.as_local(datetime(2026, 12, 27, 23, 30, tzinfo=dt_util.get_default_time_zone()))
    with patch("homeassistant.util.dt.now", return_value=night):
        n.stranded("Fordør", "CAM1")
        await hass.async_block_till_done()
    assert sent == [], "not at night - it waits until 7"
    assert len(n._later) == 1, "the 07:00 reminder is planned"
    n.stop()


async def test_0180_last_visit_sensor_for_the_card(hass, addon):
    entry = await setup(hass)
    a = addon.instances[-1]
    # the saved cars: the integration's own list (an unknown plate isn't one)
    entry.runtime_data.client.plates.cars_of = lambda v: [{"name": "Familiebilen", "plate": "AB12345"}] if v.get("cars") else []
    v = visit(vid="20261227211600-3", cams=(CAM, BELL), rang=True, labels=("person", "car"))
    v["people"] = [{"name": "Anna"}, {"name": "Bo"}, {"name": "Anna", "maybe": True}, {"name": None}, {"name": "Ida", "maybe": True}]
    v["face_names"] = [None, "Bo", "Anna"]
    v["cars"] = [{"plate": "AB12345", "name": "Familiebilen"}, {"plate": "XY99999"}]  # (the second: an unknown plate)
    v["picture_ready"] = True
    a.push("visit", {"visit": v})
    await hass.async_block_till_done()
    st = hass.states.get("sensor.eufynest_last_visit")
    assert st is not None and st.state.startswith("2026-12-26")
    at = st.attributes
    assert at["visit_id"] == "20261227211600-3"
    assert at["names"] == ["Anna", "Bo"] and at["unknown"] == 1 and at["maybe"] == ["Anna", "Ida"]
    assert at["cameras"] == ["Garden", "Door"]
    assert at["kinds"] == ["person", "car", "rang"]
    assert "XY99999" not in str(at) and "AB12345" not in str(at), "no plates - only saved cars' names"
    assert at["cars"] == ["Familiebilen"]
    assert "authSig=" in at["picture"] and "/api/eufy_nest/visit/20261227211600-3.jpg" in at["picture"]
    assert "/api/eufy_nest/face/20261227211600-3_2.jpg" in at["faces"]["Anna"] and "_1.jpg" in at["faces"]["Bo"]
    lst = hass.states.get("sensor.eufynest_visits")
    assert lst.attributes["visits"][0]["visit_id"] == "20261227211600-3"
    # a newer visit replaces it
    a.push("visit", {"visit": {**visit(vid="20261227220000-4"), "start": 1798290000000}})
    await hass.async_block_till_done()
    assert hass.states.get("sensor.eufynest_last_visit").attributes["visit_id"] == "20261227220000-4"
    assert [x["visit_id"] for x in hass.states.get("sensor.eufynest_visits").attributes["visits"]] == ["20261227220000-4", "20261227211600-3"]


async def test_0180_face_pictures_only_with_login_or_signed(hass, addon, hass_client_no_auth):
    await setup(hass)
    anon = await hass_client_no_auth()
    assert (await anon.get("/api/eufy_nest/face/20261227211600-3_0.jpg")).status == 401
    from homeassistant.components.http.auth import async_sign_path

    for bad in ("/api/eufy_nest/face/..%2Fx_0.jpg", "/api/eufy_nest/face/v-1.mp4", "/api/eufy_nest/nope/v-0001.jpg"):
        assert (await anon.get(async_sign_path(hass, bad, timedelta(minutes=5)))).status in (401, 404)


def test_0190_quick_actions_pick_up_to_three():
    from custom_components.eufy_nest.visits import quick_actions

    v = [{"id": 1, "name": "Læg pakken ved døren"}, {"id": 2, "name": "Vi kommer nu"}, {"id": 3, "name": "Ingen hjemme"}, {"id": 4, "name": "Tak"}]
    assert [a["action"] for a in quick_actions(v, None, "S")] == ["EUFYNEST_QR|S|1", "EUFYNEST_QR|S|2", "EUFYNEST_QR|S|3"], "none picked: the first 3"
    assert [a["title"] for a in quick_actions(v, [4, 2], "S")] == ["Tak", "Vi kommer nu"]
    assert quick_actions([], [1], "S") == [], "a doorbell without quick responses: no buttons"


async def test_0190_a_ring_gets_quick_response_buttons_and_a_tap_plays_it(hass, addon):
    from unittest.mock import patch

    calls = async_mock_service(hass, "notify", "mobile_app_x")
    with patch("custom_components.eufy_nest.visits.DEBOUNCE_S", 0), patch("custom_components.eufy_nest.visits.PICTURE_WAIT_S", 0):
        await setup(hass, ["notify.mobile_app_x"])
        a = addon.instances[-1]
        a.voices = {BELL: [{"id": 7, "name": "Læg pakken ved døren"}, {"id": 8, "name": "Vi kommer nu"}]}
        a.push("visit", {"visit": visit(cams=(BELL,), rang=True)})
        await hass.async_block_till_done()
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=1))
        await hass.async_block_till_done()
    acts = calls[-1].data["data"]["actions"]
    assert [x["title"] for x in acts[:2]] == ["Læg pakken ved døren", "Vi kommer nu"]
    hass.bus.async_fire("mobile_app_notification_action", {"action": acts[1]["action"]})
    await hass.async_block_till_done()
    assert ("quick_response", {"sn": BELL, "voice": 8}) in a.calls
    # the service: by its words
    await hass.services.async_call("eufy_nest", "quick_response", {"camera": BELL, "voice": "læg pakken ved døren"}, blocking=True)
    assert ("quick_response", {"sn": BELL, "voice": 7}) in a.calls


async def test_0190_no_quick_buttons_without_quick_responses(hass, addon):
    from unittest.mock import patch

    calls = async_mock_service(hass, "notify", "mobile_app_x")
    with patch("custom_components.eufy_nest.visits.DEBOUNCE_S", 0), patch("custom_components.eufy_nest.visits.PICTURE_WAIT_S", 0):
        await setup(hass, ["notify.mobile_app_x"])
        addon.instances[-1].push("visit", {"visit": visit(cams=(BELL,), rang=True)})
        await hass.async_block_till_done()
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=1))
        await hass.async_block_till_done()
    assert not any(str(x.get("action", "")).startswith("EUFYNEST_QR") for x in calls[-1].data["data"].get("actions") or [])


def test_0190_the_households_animals_by_name_and_unknown_ones_optional():
    from custom_components.eufy_nest.visits import text, worth

    v = visit(labels=("animal",), kinds=("motion",))
    v["animals"] = [{"name": "Felix", "kind": "cat", "maybe": False}]
    assert text("da", v).startswith("Felix ved")
    v2 = {**v, "animals": [{"name": None, "kind": "cat", "maybe": False}]}
    assert text("da", v2).startswith("Dyr ved")
    assert not worth(v2, ["person"]) and worth(v2, ["person"], unknown_animal=True), "an unknown animal: only with the setting"
    assert not worth(v, ["person"], unknown_animal=True), "Felix isn't unknown"


def test_0191_quick_replies_off_and_in_the_users_language():
    from custom_components.eufy_nest.visits import quick_actions, voice_title

    v = [{"id": 1, "name": "Excuse me, can I help you"}, {"id": 2, "name": "Please leave it at the door"}, {"id": 3, "name": "We will be right there"}]
    assert quick_actions(v, [], "S") == [], "all picked off: no buttons"
    assert [a["title"] for a in quick_actions(v, None, "S", "da")] == ["Undskyld, kan jeg hjælpe?", "Læg den ved døren", "Vi kommer lige"]
    assert voice_title("Hej, vi kommer", "da") == "Hej, vi kommer", "a reply recorded in the Eufy app keeps its own name"
    assert voice_title("We will be right there", "en") == "We will be right there"


async def test_a_visit_split_afterwards_updates_the_first_and_notifies_the_new(hass, addon):
    """0.25.5: the add-on splits a visit afterwards (one came home, a car with two others later): the first visit's
    notification is updated (fewer clips, no new sound), the later part is a new visit with a notification of its own."""
    calls: list[ServiceCall] = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=["mobile_app_phone"])
        a = addon.instances[-1]
        a.push("visit", {"visit": visit(cams=(CAM, BELL), clips=("c1", "c2", "c3", "c4", "c5"), open_=False)})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=10))
        await hass.async_block_till_done()
        assert len(calls) == 1
        a.push("visit", {"visit": visit(vid="20261226120052-2", cams=(CAM, BELL), clips=("c3", "c4", "c5"), open_=False)})
        a.push("visit", {"visit": visit(cams=(CAM, BELL), clips=("c1", "c2"), open_=False)})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=20))
        await hass.async_block_till_done()
        assert len(calls) == 3
        by_tag = {c.data["data"]["tag"]: c.data["data"] for c in calls[1:]}
        assert by_tag[f"eufy_nest_{visit()['id']}"]["alert_once"] is True, "the first visit: updated, not sent again"
        assert by_tag["eufy_nest_20261226120052-2"]["alert_once"] is False, "the later part: a new visit's notification"
        assert "/clip/c2.mp4" in by_tag[f"eufy_nest_{visit()['id']}"]["clickAction"]


async def test_0260_the_name_read_later_updates_the_notification_silently(hass, addon):
    """The first notification goes 3 s in ("Person ved Garden"); the face is read from the clip later: the same notification
    (its tag) gets the name - no second sound on Android (alert_once) or iPhone (passive). Once only, never twice."""
    calls: list[ServiceCall] = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=["mobile_app_phone"])
        a = addon.instances[-1]
        a.push("visit", {"visit": visit()})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=10))
        await hass.async_block_till_done()
        assert len(calls) == 1 and calls[0].data["data"]["alert_once"] is False
        assert "interruption-level" not in calls[0].data["data"]["push"], "the first one sounds as before"
        named = visit()
        named["people"] = [{"name": "Anna", "source": "builtin", "confidence": 0.9, "maybe": False}]
        a.push("visit", {"visit": named})
        a.push("visit", {"visit": named})  # (the same again - from the crowd frame: nothing new to see)
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=20))
        await hass.async_block_till_done()
        assert len(calls) == 2, "one update, not two"
        upd = calls[1].data
        assert upd["message"].startswith("Anna")
        assert upd["data"]["tag"] == calls[0].data["data"]["tag"]
        assert upd["data"]["alert_once"] is True and upd["data"]["push"]["interruption-level"] == "passive"
        assert upd["data"]["push"]["thread-id"] == "eufy_nest"


async def test_0260_known_people_only_still_get_their_name_on_one_already_sent(hass, addon):
    """notify_skip_known: a visit already notified as "Person" (before the face was read) is updated with the name, quietly -
    not left saying "Person"; a known person read before the first one went: nothing is sent."""
    calls: list[ServiceCall] = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN,
                                options={"notify": ["mobile_app_phone"], "notify_skip_known": True})
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        a = addon.instances[-1]
        first = visit()
        first["people"] = [{"name": None, "source": "eufy", "confidence": 0, "maybe": False}]
        a.push("visit", {"visit": first})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=10))
        await hass.async_block_till_done()
        assert len(calls) == 1
        named = visit()
        named["people"] = [{"name": "Bo", "source": "builtin", "confidence": 0.9, "maybe": False}]
        a.push("visit", {"visit": named})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=20))
        await hass.async_block_till_done()
        assert len(calls) == 2 and calls[1].data["message"].startswith("Bo") and calls[1].data["data"]["alert_once"] is True
        # another visit: unknown at first, known within the debounce - nothing goes at all
        other, known = visit(vid="20261226120000-9"), visit(vid="20261226120000-9")
        other["people"] = [{"name": None, "source": "eufy", "confidence": 0, "maybe": False}]
        known["people"] = [{"name": "Cy", "source": "builtin", "confidence": 0.9, "maybe": False}]
        a.push("visit", {"visit": other})
        a.push("visit", {"visit": known})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=40))
        await hass.async_block_till_done()
        assert len(calls) == 2, "the waiting one dropped: only people the house knows"


async def _phone(hass, addon):
    calls = async_mock_service(hass, "notify", "mobile_app_x")
    await setup(hass, ["notify.mobile_app_x"])
    start = dt_util.utcnow()

    async def at(seconds):
        async_fire_time_changed(hass, start + timedelta(seconds=seconds))
        await hass.async_block_till_done()

    async def push(**more):
        kinds = more.pop("kinds", ("motion", "person"))
        addon.instances[-1].push("visit", {"visit": {**visit(cams=(BELL,), kinds=kinds, rang=more.pop("rang", False)), "picture_ready": True, **more}})
        await hass.async_block_till_done()

    return calls, at, push


HIM = {"kinds": ("motion",), "masked": True, "none": True, "mask_wait": False}


async def test_the_neighbour_in_an_ignored_area_sends_nothing(hass, addon):
    calls, at, push = await _phone(hass, addon)
    await push(mask_wait="first")
    await at(3.1)
    assert calls == [], "nobody has looked where the person is yet"
    await push(**HIM)
    await at(9)
    await at(60)
    assert calls == []


async def test_a_guest_is_told_about_as_soon_as_seen_and_never_later_than_before(hass, addon):
    calls, at, push = await _phone(hass, addon)
    await push(mask_wait="first")
    await at(3.1)
    await push(labels=["person"], mask_wait=False)
    assert len(calls) == 1, "at once, not at the deadline"
    await at(9)
    assert len(calls) == 1


async def test_nobody_could_look_in_time_it_comes_as_always_and_goes_when_it_was_only_him(hass, addon):
    calls, at, push = await _phone(hass, addon)
    await push(mask_wait="first")
    await at(8.1)
    assert len(calls) == 1, "eight seconds, as without an ignored area"
    await push(**HIM)
    assert calls[-1].data["message"] == "clear_notification" and calls[-1].data["data"]["tag"] == calls[0].data["data"]["tag"]
    n = len(calls)
    await push(**HIM)
    assert len(calls) == n
    # somebody at the door afterwards, the same visit: a new notification that rings
    await push(labels=["person"], mask_wait=False)
    await at(12)
    assert len(calls) == n + 1 and calls[-1].data["data"]["alert_once"] is False


async def test_he_is_flagged_again_a_little_longer_to_look_but_never_lost(hass, addon):
    calls, at, push = await _phone(hass, addon)
    await push(mask_wait="again")
    await at(8.1)
    assert calls == []
    await at(31)
    assert len(calls) == 1


async def test_a_ring_is_told_about_as_before(hass, addon):
    calls, at, push = await _phone(hass, addon)
    await push(kinds=("motion",), rang=True, masked=True, mask_wait=False)
    await at(3.1)
    assert len(calls) == 1
