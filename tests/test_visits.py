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
