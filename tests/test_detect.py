"""Detection in Home Assistant: Bil/Dyr sensors, the detection time, notifications only for what was asked, and the text."""

from datetime import timedelta
from unittest.mock import patch

from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import async_fire_time_changed, async_mock_service

from custom_components.eufy_nest.visits import text, worth

from .conftest import CAM, STATION
from .test_entities import find
from .test_visits import setup, visit


async def test_car_and_animal_sensors_from_the_clip(hass, addon):
    await setup(hass)
    car = find(hass, "binary_sensor", f"{CAM}_car")
    animal = find(hass, "binary_sensor", f"{CAM}_animal")
    assert hass.states.get(car).state == "off" and hass.states.get(animal).state == "off"
    addon.instances[-1].push("detected", {"sn": CAM, "labels": ["car"], "ms": 1300})
    await hass.async_block_till_done()
    assert hass.states.get(car).state == "on" and hass.states.get(animal).state == "off"
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=31))
    await hass.async_block_till_done()
    assert hass.states.get(car).state == "off", "off again after a while, like an event"


async def test_detection_time_sensor(hass, addon):
    await setup(hass)
    a = addon.instances[-1]
    eid = find(hass, "sensor", f"{STATION}_detect_time")
    assert hass.states.get(eid).state == "unavailable", "detection off: no time"
    a.detect = {"last_ms": 1333, "avg_ms": 1400, "per_frame_ms": 130, "clips": 2, "frames": 16, "skipped": 0}
    a.push("detected", {"sn": CAM, "labels": [], "ms": 1333, "stats": a.detect})
    await hass.async_block_till_done()
    st = hass.states.get(eid)
    assert st.state == "1333" and st.attributes["per_frame_ms"] == 130


def test_what_is_worth_a_notification():
    on = ["person", "ring"]
    assert worth(visit(kinds=("motion",)), on) is False, "only motion: no"
    assert worth(visit(kinds=("motion",), labels=("person",)), on) is True, "our model saw a person"
    assert worth(visit(kinds=("motion", "person")), on) is True, "Eufy's person counts too"
    assert worth(visit(kinds=("motion",), rang=True), on) is True
    assert worth(visit(kinds=("motion",), labels=("car",)), on) is False
    assert worth(visit(kinds=("motion",), labels=("car",)), ["car"]) is True
    assert worth(visit(kinds=("motion",), none=True), ["any"]) is False, "a false alarm (ingen): never"
    assert worth(visit(kinds=("motion",)), ["any"]) is True


def test_the_text():
    v = visit(cams=(CAM, "T8224P0000000003"), rang=True, kinds=("motion",), labels=("person",))
    assert text("da", v) == "Person ved Garden → Door, ringede på"
    assert text("en", visit(kinds=("motion",), labels=("car",))) == "Car at Garden"
    assert text("da", visit(kinds=("motion",))) == "Bevægelse ved Garden"


async def test_no_notification_for_a_false_alarm_or_unasked_kind(hass, addon):
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=["mobile_app_phone"])
        a = addon.instances[-1]
        a.push("visit", {"visit": visit(vid="20261226120000-2", kinds=("motion",), none=True)})
        a.push("visit", {"visit": visit(vid="20261226120000-3", kinds=("motion",), labels=("animal",))})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        assert calls == [], "ingen, and an animal when only person/ring was asked"
        # detection later finds a person on the same visit: now it comes
        a.push("visit", {"visit": visit(vid="20261226120000-3", kinds=("motion",), labels=("animal", "person"))})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=10))
        await hass.async_block_till_done()
        assert len(calls) == 1 and calls[0].data["message"].startswith(("Person ved", "Person at"))
