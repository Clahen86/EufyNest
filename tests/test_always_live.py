"""Altid live: on by itself for mains cameras only, kept across restarts, told to the add-on; RTSP only for mains."""

from homeassistant.core import State
from pytest_homeassistant_custom_component.common import MockConfigEntry, mock_restore_cache

from custom_components.eufy_nest.const import DOMAIN

from .conftest import BELL, CAM, MAINS
from .test_entities import find


async def setup(hass):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def test_defaults_mains_on_battery_and_solar_off(hass, addon):
    await setup(hass)
    assert hass.states.get(find(hass, "switch", f"{MAINS}_always_live")).state == "on"
    assert hass.states.get(find(hass, "switch", f"{CAM}_always_live")).state == "off", "solar is not mains"
    assert hass.states.get(find(hass, "switch", f"{BELL}_always_live")).state == "off"
    calls = addon.instances[-1].calls
    assert ("set_always_live", {"sn": MAINS, "on": True}) in calls and ("set_always_live", {"sn": CAM, "on": False}) in calls
    cam = hass.states.get(find(hass, "camera", f"{MAINS}_camera"))
    assert cam.attributes["power_source"] == "mains" and cam.attributes["always_live"] is True
    sol = hass.states.get(find(hass, "camera", f"{CAM}_camera"))
    assert sol.attributes["power_source"] == "solar" and sol.attributes["always_live"] is False


async def test_the_user_turns_it_either_way(hass, addon):
    await setup(hass)
    sw = find(hass, "switch", f"{MAINS}_always_live")
    await hass.services.async_call("switch", "turn_off", {"entity_id": sw}, blocking=True)
    await hass.async_block_till_done()
    assert hass.states.get(sw).state == "off"
    assert addon.instances[-1].calls[-1] == ("set_always_live", {"sn": MAINS, "on": False})
    assert hass.states.get(find(hass, "camera", f"{MAINS}_camera")).attributes["always_live"] is False
    sol = find(hass, "switch", f"{CAM}_always_live")
    await hass.services.async_call("switch", "turn_on", {"entity_id": sol}, blocking=True)
    assert addon.instances[-1].calls[-1] == ("set_always_live", {"sn": CAM, "on": True})


async def test_kept_across_restarts(hass, addon):
    from homeassistant.helpers import entity_registry as er

    reg = er.async_get(hass)
    reg.async_get_or_create("switch", DOMAIN, f"{MAINS}_always_live", suggested_object_id="garage_always_live")
    reg.async_get_or_create("switch", DOMAIN, f"{CAM}_always_live", suggested_object_id="garden_always_live")
    mock_restore_cache(hass, [State("switch.garage_always_live", "off"), State("switch.garden_always_live", "on")])
    await setup(hass)
    assert hass.states.get("switch.garage_always_live").state == "off"
    assert hass.states.get("switch.garden_always_live").state == "on"
    calls = addon.instances[-1].calls
    assert ("set_always_live", {"sn": MAINS, "on": False}) in calls and ("set_always_live", {"sn": CAM, "on": True}) in calls


async def test_rtsp_only_for_mains_with_always_live(hass, addon):
    entry = await setup(hass)
    platform = hass.data["entity_components"]["camera"]
    mains = platform.get_entity(find(hass, "camera", f"{MAINS}_camera"))
    solar = platform.get_entity(find(hass, "camera", f"{CAM}_camera"))
    assert await mains.stream_source() == "rtsp://10.0.0.8/live0", "the camera's own RTSP: the HomeBase isn't loaded"
    await hass.services.async_call("switch", "turn_on", {"entity_id": find(hass, "switch", f"{CAM}_always_live")}, blocking=True)
    assert "/live/" in await solar.stream_source(), "a solar camera never streams from its RTSP - only on demand, via the add-on"
    await hass.services.async_call("switch", "turn_off", {"entity_id": find(hass, "switch", f"{MAINS}_always_live")}, blocking=True)
    assert "/live/" in await mains.stream_source()
    assert "rtsp" not in str(hass.states.get(find(hass, "camera", f"{MAINS}_camera")).attributes), "no RTSP address in attributes"
    del entry
