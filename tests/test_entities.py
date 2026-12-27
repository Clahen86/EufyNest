"""Entities from the add-on's devices, events pushed, the alarm, and one repair when a HomeBase stays down."""

from homeassistant.helpers import issue_registry as ir
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.eufy_nest.const import DOMAIN

from .conftest import BELL, CAM, STATION


async def setup(hass):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def find(hass, domain, unique_id):
    from homeassistant.helpers import entity_registry as er

    return er.async_get(hass).async_get_entity_id(domain, DOMAIN, unique_id)


async def test_basic_entities(hass, addon):
    await setup(hass)
    cam = hass.states.get(find(hass, "camera", f"{CAM}_camera"))
    assert cam.attributes["serial"] == CAM and cam.attributes["battery_powered"] is True
    assert hass.states.get(find(hass, "sensor", f"{CAM}_battery")).state == "80"
    assert hass.states.get(find(hass, "binary_sensor", f"{CAM}_charging")).state == "on"
    assert hass.states.get(find(hass, "sensor", f"{CAM}_signal")).state == "strong"
    assert find(hass, "binary_sensor", f"{BELL}_ring") and not find(hass, "binary_sensor", f"{CAM}_ring")
    # a doorbell offline for a low battery: its camera unavailable, its battery still shown
    assert hass.states.get(find(hass, "camera", f"{BELL}_camera")).state == "unavailable"
    bat = hass.states.get(find(hass, "sensor", f"{BELL}_battery"))
    assert bat.state == "0" and bat.attributes["offline_low_battery"] is True
    assert hass.states.get(find(hass, "alarm_control_panel", f"{STATION}_guard")).state == "armed_home"
    assert hass.states.get(find(hass, "sensor", f"{STATION}_connection")).state == "ok"


async def test_motion_is_pushed_and_goes_off(hass, addon):
    await setup(hass)
    eid = find(hass, "binary_sensor", f"{CAM}_motion")
    a = addon.instances[-1]
    a.push("event", {"sn": CAM, "kind": "motion", "state": True, "at": 5})
    await hass.async_block_till_done()
    assert hass.states.get(eid).state == "on"
    assert hass.states.get(find(hass, "camera", f"{CAM}_camera")).attributes["last_event"] == "motion"
    a.push("event", {"sn": CAM, "kind": "motion", "state": False, "at": 9})
    await hass.async_block_till_done()
    assert hass.states.get(eid).state == "off"


async def test_alarm_buttons(hass, addon):
    await setup(hass)
    eid = find(hass, "alarm_control_panel", f"{STATION}_guard")
    await hass.services.async_call("alarm_control_panel", "alarm_disarm", {"entity_id": eid}, blocking=True)
    assert ("set_guard_mode", {"sn": STATION, "mode": 63}) in addon.instances[-1].calls


async def test_one_repair_while_the_homebase_is_down(hass, addon):
    entry = await setup(hass)
    a = addon.instances[-1]
    a.push("health", {"sn": STATION, "health": {"state": "down", "problem": "no_answer"}})
    await hass.async_block_till_done()
    reg = ir.async_get(hass)
    assert reg.async_get_issue(DOMAIN, f"station_down_{entry.entry_id}")
    assert hass.states.get(find(hass, "sensor", f"{STATION}_connection")).state == "down"
    a.push("health", {"sn": STATION, "health": {"state": "ok"}})
    await hass.async_block_till_done()
    assert not reg.async_get_issue(DOMAIN, f"station_down_{entry.entry_id}")


async def test_live_buttons_reach_the_addon(hass, addon):
    await setup(hass)
    cam = find(hass, "camera", f"{CAM}_camera")
    await hass.services.async_call(DOMAIN, "start_live", {"entity_id": cam}, blocking=True)
    await hass.services.async_call(DOMAIN, "stop_live", {"entity_id": cam}, blocking=True)
    calls = addon.instances[-1].calls
    assert ("live_start", {"sn": CAM}) in calls and ("live_stop", {"sn": CAM}) in calls


async def test_clip_method_sensor(hass, addon):
    await setup(hass)
    eid = find(hass, "sensor", f"{STATION}_clip_method")
    assert hass.states.get(eid).state == "none"
    a = addon.instances[-1]
    a.clip_methods = {STATION: "events"}
    a.push("clip", {"clip": {"id": "c1"}, "clip_methods": {STATION: "events"}})
    await hass.async_block_till_done()
    assert hass.states.get(eid).state == "events"


async def test_0170_package_sensor_only_on_cameras_that_see_packages(hass, addon):
    from pytest_homeassistant_custom_component.common import MockConfigEntry

    from custom_components.eufy_nest.const import DOMAIN
    from homeassistant.helpers import entity_registry as er

    from .conftest import BELL, FakeAddon

    orig = FakeAddon.__init__

    def init(self, *a, **k):
        orig(self, *a, **k)
        self.devices[BELL]["packages"] = True

    FakeAddon.__init__ = init
    try:
        entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN,
                                options={"addon_settings_adopted": True})
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
    finally:
        FakeAddon.__init__ = orig
    reg = er.async_get(hass)
    eid = reg.async_get_entity_id("binary_sensor", DOMAIN, f"{BELL}_package")
    assert eid and not reg.async_get_entity_id("binary_sensor", DOMAIN, "T8173P0000000002_package")
    a = addon.instances[-1]
    a.push("event", {"sn": BELL, "kind": "package_delivered", "state": True})
    await hass.async_block_till_done()
    assert hass.states.get(eid).state == "on"
    a.push("event", {"sn": BELL, "kind": "package_taken", "state": True})
    await hass.async_block_till_done()
    assert hass.states.get(eid).state == "off" and hass.states.get(eid).attributes["last"] == "taken"
