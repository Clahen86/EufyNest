"""Frigate: the YAML (valid, per camera kind), the service, Frigate's findings merged into visits (off by default), and
nothing needed without Frigate."""

import yaml

from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.eufy_nest.const import DOMAIN
from custom_components.eufy_nest.frigate import frigate_yaml, merge

from .conftest import BELL, CAM, MAINS
from .test_visits import visit

INFO = {"enabled": True, "port": 8554, "user": "frigate", "pass": "s3cret", "cameras": [
    {"sn": MAINS, "name": "Garage", "path": "garage", "power": "mains", "mode": "live"},
    {"sn": CAM, "name": "Garden", "path": "garden", "power": "solar", "mode": "replay"}]}


def test_yaml_is_valid_and_right_per_kind():
    text = frigate_yaml(INFO, "ha.local")
    cfg = yaml.safe_load(text)
    assert cfg["go2rtc"]["streams"]["garage"] == ["rtsp://frigate:s3cret@ha.local:8554/garage"]
    assert cfg["cameras"]["garage"]["record"]["enabled"] is True, "mains: Frigate records"
    assert cfg["cameras"]["garden"]["record"]["enabled"] is False, "battery/solar: EufyNest keeps the clips"
    assert cfg["cameras"]["garden"]["ffmpeg"]["retry_interval"] == 60, "empty between visits: quiet retries"
    assert cfg["cameras"]["garden"]["ffmpeg"]["inputs"][0]["input_args"] == "preset-rtsp-restream"
    assert "offline between visits" in text
    assert frigate_yaml({"enabled": False}, "x").startswith("# Turn on")


def test_merge_beside_eufynest_most_confident_wins():
    v = visit(kinds=("motion",), labels=("person",))
    v["people"] = [{"name": None, "source": "builtin", "confidence": 0, "maybe": False}]
    m = merge(v, {"labels": ["car"], "faces": [{"name": "Mor", "confidence": 0.82}], "plates": [{"plate": "AB12345", "conf": 0.9}]})
    assert m["labels"] == ["person", "car"]
    assert [(p["name"], p["source"]) for p in m["people"]] == [("Mor", "frigate")], "an unknown face named by Frigate"
    assert m["cars"] == [{"plate": "AB12345", "conf": 0.9, "source": "frigate"}]
    v["people"] = [{"name": "Far", "source": "eufy", "confidence": 0.9, "maybe": False}]
    assert [p["name"] for p in merge(v, {"faces": [{"name": "Mor", "confidence": 0.7}]})["people"]] == ["Far"], "EufyNest surer: stays"
    v["people"] = [{"name": "Mor", "source": "builtin", "confidence": 0.4, "maybe": True}]
    agreed = merge(v, {"faces": [{"name": "Mor", "confidence": 0.85}]})["people"][0]
    assert agreed["maybe"] is False and agreed["source"] == "builtin+frigate", "agreement: sure"


async def setup(hass, **options):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


EVENT = {"type": "update", "after": {"camera": "garden", "label": "person", "top_score": 0.8, "start_time": 1798286410.0,
                                      "sub_label": ["Mor", 0.88], "recognized_license_plate": None}}


async def test_frigate_findings_off_by_default_then_merged(hass, addon):
    addon.frigate_info = INFO
    entry = await setup(hass)
    a = addon.instances[-1]
    v = visit(cams=(CAM, BELL), kinds=("motion",))
    a.visits[v["id"]] = v
    assert entry.runtime_data.frigate.handle(EVENT) is None, "off by default: ignored"
    hass.config_entries.async_update_entry(entry, options={"frigate_findings": True})
    await hass.async_block_till_done()
    merged = entry.runtime_data.frigate.handle(EVENT)
    assert merged["labels"] == ["person"] and merged["people"][0]["name"] == "Mor"
    assert a.visits[v["id"]]["people"][0]["name"] == "Mor", "the visit everyone sees has it"
    assert entry.runtime_data.frigate.handle({"after": {"camera": "not_ours", "label": "car", "start_time": 1798286410.0}}) is None
    late = {**EVENT, "after": {**EVENT["after"], "start_time": 1798286400.0 + 3600}}
    assert entry.runtime_data.frigate.handle(late) is None, "an hour later: another visit, not this one"


async def test_frigate_config_service(hass, addon):
    addon.frigate_info = INFO
    await setup(hass)
    r = await hass.services.async_call(DOMAIN, "frigate_config", {}, blocking=True, return_response=True)
    cfg = yaml.safe_load(r["yaml"])
    assert set(cfg["cameras"]) == {"garage", "garden"}


async def test_without_frigate_everything_as_before(hass, addon):
    entry = await setup(hass)
    assert "mqtt" not in hass.config.components
    v = visit()
    assert entry.runtime_data.frigate.apply(v) is v
