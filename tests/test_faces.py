"""Faces in Home Assistant: the options (CompreFace checked by a test call), the per-camera switch, teach_face, the text and
"no notification for known people"."""

from datetime import timedelta
from unittest.mock import patch

import pytest

from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed, async_mock_service

from custom_components.eufy_nest.const import DOMAIN
from custom_components.eufy_nest.visits import summary, text

from .conftest import CAM, MAINS
from .test_entities import find
from .test_visits import visit


async def setup(hass, **options):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def faces_calls(addon):
    return [a for c, a in addon.instances[-1].calls if c == "set_faces"]


async def test_off_by_default_and_the_switch_follows(hass, addon):
    await setup(hass)
    assert hass.states.get(find(hass, "switch", f"{CAM}_faces")).state == "off"
    assert faces_calls(addon)[-1]["enabled"] is False


async def test_on_only_when_every_camera_switch_is_known(hass, addon):
    await setup(hass, faces=True, compreface_url="http://cf:8000", compreface_key="k")
    calls = faces_calls(addon)
    assert all(set(c["cameras"]) >= {CAM, MAINS} for c in calls), "sent only once every camera's switch is known (0.14.2)"
    last = calls[-1]
    assert last["enabled"] is True and last["url"] == "http://cf:8000" and last["threshold"] == 0.85
    assert last["cameras"][CAM] is True, "on by itself when faces are on"
    await hass.services.async_call("switch", "turn_off", {"entity_id": find(hass, "switch", f"{MAINS}_faces")}, blocking=True)
    assert faces_calls(addon)[-1]["cameras"][MAINS] is False, "a camera that sees the pavement: off"


async def test_options_check_compreface(hass, addon, aioclient_mock):
    entry = await setup(hass)
    aioclient_mock.get("http://bad:8000/api/v1/recognition/subjects", status=401)
    aioclient_mock.get("http://cf:8000/api/v1/recognition/subjects", json={"subjects": []})
    r = await hass.config_entries.options.async_init(entry.entry_id)
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"advanced": True})
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"faces": True, "compreface_url": "http://bad:8000", "compreface_key": "x"})
    assert r["errors"] == {"base": "compreface_failed"}
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"faces": True, "compreface_url": "http://cf:8000/", "compreface_key": "k",
                                                                          "face_threshold": 0.9})
    await hass.async_block_till_done()
    assert entry.options["faces"] is True and entry.options["compreface_url"] == "http://cf:8000" and entry.options["face_threshold"] == 0.9
    assert aioclient_mock.mock_calls[-1][3]["x-api-key"] == "k"
    r = await hass.config_entries.options.async_init(entry.entry_id)
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"advanced": True})
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"faces": True})
    assert entry.options["faces"] is True and entry.options["compreface_url"] == "", "Eufy's own names only: no CompreFace needed"


async def test_teach_face(hass, addon):
    await setup(hass)
    a = addon.instances[-1]
    a.visits["v1"] = visit(vid="v1")
    await hass.services.async_call(DOMAIN, "teach_face", {"visit_id": "v1", "name": "Alpha"}, blocking=True)
    assert ("teach_face", {"visit": "v1", "name": "Alpha"}) in a.calls
    with pytest.raises(HomeAssistantError):
        await hass.services.async_call(DOMAIN, "teach_face", {"visit_id": "nope", "name": "Alpha"}, blocking=True)


def test_text_with_names(hass):
    v = visit(kinds=("motion",), labels=("person",))
    v["people"] = [{"name": "Mor", "source": "eufy", "confidence": 0.9, "maybe": False}]
    assert text("da", v) == "Mor ved Garden"
    v["people"] = [{"name": "Far", "source": "compreface", "confidence": 0.8, "maybe": True}]
    assert text("da", v) == "Måske Far ved Garden"
    v["people"] = [{"name": None, "source": "compreface", "confidence": 0, "maybe": False}]
    assert text("da", v) == "Ukendt person ved Garden"
    v["people"] = []
    assert text("en", v) == "Unknown person at Garden", "faces on, a person, nobody known"
    del v["people"]
    assert text("da", v) == "Person ved Garden", "faces off: as before"
    v["people"] = [{"name": "Mor", "source": "eufy", "confidence": 0.9, "maybe": False}, {"name": "Far", "source": "compreface", "confidence": 0.95, "maybe": False}]
    assert text("da", v) == "Mor og Far ved Garden"
    assert summary(hass, None, {**v, "id": "x"})["names"] == ["Mor", "Far"]


async def test_no_notification_for_known_people(hass, addon):
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        await setup(hass, notify=["mobile_app_phone"], notify_skip_known=True)
        a = addon.instances[-1]
        known = visit(vid="20261226120000-7")
        known["people"] = [{"name": "Mor", "source": "eufy", "confidence": 0.9, "maybe": False}]
        a.push("visit", {"visit": known})
        stranger = visit(vid="20261226120000-8")
        stranger["people"] = [{"name": None, "source": "compreface", "confidence": 0, "maybe": False}]
        a.push("visit", {"visit": stranger})
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
        await hass.async_block_till_done()
        assert [c.data["message"] for c in calls] == [text(hass.config.language, stranger)], "only the unknown person"


async def test_regression_0142_no_faces_off_before_the_switches_are_known(hass, addon):
    """0.14.1 sent enabled=False to the add-on at each start (the camera switches weren't known yet): faces were skipped as
    "off for this camera" until the entry was reloaded. Now nothing is sent until they are - the add-on keeps its last."""
    from custom_components.eufy_nest import send_faces

    entry = await setup(hass, faces=True)
    a = addon.instances[-1]
    before = len(faces_calls(addon))
    a.face_cameras.clear()
    await send_faces(entry)
    assert len(faces_calls(addon)) == before, "not sent while a camera's switch is unknown"
    assert all(s["enabled"] for s in faces_calls(addon)), "never 'off' because of it"
