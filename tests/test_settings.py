"""All settings in one place: the integration takes over the add-on's old options once, sends its settings to the add-on,
and faces/plates bring clips and detection along."""

from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.eufy_nest.const import DOMAIN


async def setup(hass, **options):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def puts(addon):
    return [a for c, a in addon.instances[-1].calls if c == "put_settings"]


async def test_first_start_adopts_the_addons_old_options_then_sends_them(hass, addon):
    addon.addon_settings = {"settings": {**addon.addon_settings["settings"], "clips": True, "clip_hours": 48, "frigate": True}, "saved": False}
    entry = await setup(hass)
    assert entry.options["addon_settings_adopted"] is True
    assert entry.options["clips"] is True and entry.options["clip_hours"] == 48 and entry.options["frigate"] is True, "nothing changes for an existing install"
    assert puts(addon)[-1]["clip_hours"] == 48, "then sent to the add-on (and kept there)"


async def test_round_trip_from_the_form(hass, addon):
    entry = await setup(hass, addon_settings_adopted=True)
    r = await hass.config_entries.options.async_init(entry.entry_id)
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"app": {"clips": True, "clip_hours": 6, "visit_gap_seconds": 60},
                                                                          "live": {"live_max_seconds": 200, "frigate": True}})
    await hass.async_block_till_done()
    sent = puts(addon)[-1]
    assert sent["clips"] is True and sent["clip_hours"] == 6 and sent["visit_gap_seconds"] == 60
    assert sent["live_max_seconds"] == 200 and sent["frigate"] is True and sent["detect"] is False


async def test_faces_bring_clips_and_detection(hass, addon):
    entry = await setup(hass, addon_settings_adopted=True)
    r = await hass.config_entries.options.async_init(entry.entry_id)
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"faces": True, "app": {"clips": False, "detect": False}})
    await hass.async_block_till_done()
    assert entry.options["clips"] is True and entry.options["detect"] is True
    assert puts(addon)[-1]["detect"] is True


async def test_an_addon_already_set_from_here_is_not_overwritten_by_its_old_options(hass, addon):
    addon.addon_settings = {"settings": {**addon.addon_settings["settings"], "clips": True, "detect": True}, "saved": True}
    entry = await setup(hass)
    assert entry.options["addon_settings_adopted"] is True
    assert entry.options["clips"] is True and entry.options["detect"] is True, "the add-on's own settings from here are kept"
