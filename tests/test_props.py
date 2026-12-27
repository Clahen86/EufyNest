"""0.14.0: Eufy's own camera and HomeBase settings as entities - only those the model has, the kind from Eufy's description."""

from pytest_homeassistant_custom_component.common import MockConfigEntry

from homeassistant.helpers import entity_registry as er

from custom_components.eufy_nest.const import DOMAIN

from .conftest import CAM, STATION


async def setup(hass):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN,
                            options={"addon_settings_adopted": True})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def eid(hass, platform, key):
    return er.async_get(hass).async_get_entity_id(platform, DOMAIN, key)


async def test_only_what_the_model_has_and_of_the_right_kind(hass, addon):
    await setup(hass)
    assert eid(hass, "sensor", f"{CAM}_prop_personName")
    assert eid(hass, "sensor", f"{CAM}_prop_batteryTemperature")
    assert eid(hass, "switch", f"{CAM}_prop_statusLed")
    assert eid(hass, "select", f"{CAM}_prop_powerWorkingMode")
    assert eid(hass, "number", f"{CAM}_prop_speakerVolume")
    assert eid(hass, "number", f"{STATION}_prop_alarmVolume")
    assert eid(hass, "button", f"{STATION}_button_reboot") and eid(hass, "button", f"{STATION}_button_alarm_off")
    assert not eid(hass, "sensor", f"{CAM}_prop_rtspStreamUrl"), "a property not on the list: no entity"
    assert not eid(hass, "switch", "T8224P0000000003_prop_statusLed"), "a model without it: no dead entity"


async def test_values_and_names(hass, addon):
    await setup(hass)
    assert hass.states.get(eid(hass, "sensor", f"{CAM}_prop_personName")).state == "unknown", "Eufy's 'Unknown' is unknown"
    temp = hass.states.get(eid(hass, "sensor", f"{CAM}_prop_batteryTemperature"))
    assert temp.state == "11" and temp.attributes["unit_of_measurement"] == "°C"
    sel = hass.states.get(eid(hass, "select", f"{CAM}_prop_powerWorkingMode"))
    assert sel.state == "Optimal Battery Life" and "Optimal Surveillance" in sel.attributes["options"]
    a = addon.instances[-1]
    a.devices[CAM]["props"]["personName"] = "Anna"
    a.push("device", {"device": a.devices[CAM]})
    await hass.async_block_till_done()
    assert hass.states.get(eid(hass, "sensor", f"{CAM}_prop_personName")).state == "Anna", "Eufy's name, also when it comes late"


async def test_changes_go_through_the_addon(hass, addon):
    await setup(hass)
    a = addon.instances[-1]
    await hass.services.async_call("select", "select_option", {"entity_id": eid(hass, "select", f"{CAM}_prop_powerWorkingMode"),
                                                                "option": "Optimal Surveillance"}, blocking=True)
    await hass.services.async_call("switch", "turn_on", {"entity_id": eid(hass, "switch", f"{CAM}_prop_statusLed")}, blocking=True)
    await hass.services.async_call("number", "set_value", {"entity_id": eid(hass, "number", f"{CAM}_prop_speakerVolume"), "value": 70},
                                   blocking=True)
    await hass.services.async_call("button", "press", {"entity_id": eid(hass, "button", f"{STATION}_button_reboot")}, blocking=True)
    sets = [x for c, x in a.calls if c in ("set_property", "station_command")]
    assert sets == [{"sn": CAM, "name": "powerWorkingMode", "value": 1}, {"sn": CAM, "name": "statusLed", "value": True},
                    {"sn": CAM, "name": "speakerVolume", "value": 70}, {"sn": STATION, "command": "reboot"}]
    assert hass.states.get(eid(hass, "switch", f"{CAM}_prop_statusLed")).state == "on", "shown at once"


async def test_noisy_diagnostics_are_off_by_default(hass, addon):
    a_entry = await setup(hass)
    reg = er.async_get(hass)
    for d in addon.instances[-1].devices.values():
        d.setdefault("props_meta", {})
    addon.instances[-1].devices[CAM]["props_meta"]["lastChargingTotalEvents"] = {"type": "number", "writeable": False}
    await hass.config_entries.async_reload(a_entry.entry_id)
    await hass.async_block_till_done()
    e = reg.async_get(eid(hass, "sensor", f"{CAM}_prop_lastChargingTotalEvents") or "sensor.none")
    assert e is None or e.disabled_by is not None


async def test_last_event(hass, addon):
    await setup(hass)
    a = addon.instances[-1]
    a.push("event", {"sn": CAM, "kind": "person", "state": True, "at": 1798000000000})
    await hass.async_block_till_done()
    st = hass.states.get(eid(hass, "sensor", f"{CAM}_last_event"))
    assert st.state.startswith("2026-") and st.attributes["kind"] == "person"
    from datetime import timedelta

    from homeassistant.util import dt as dt_util
    from pytest_homeassistant_custom_component.common import async_fire_time_changed

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=40))  # (the motion sensors' hold ends)
    await hass.async_block_till_done()
