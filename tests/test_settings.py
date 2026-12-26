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
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"advanced": True})
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"app": {"clips": True, "clip_hours": 6, "visit_gap_seconds": 60},
                                                                          "live": {"live_max_seconds": 200, "frigate": True}})
    await hass.async_block_till_done()
    sent = puts(addon)[-1]
    assert sent["clips"] is True and sent["clip_hours"] == 6 and sent["visit_gap_seconds"] == 60
    assert sent["live_max_seconds"] == 200 and sent["frigate"] is True
    assert "detect" not in sent, "only what changed is sent"
    assert addon.addon_settings["settings"]["detect"] is False


async def test_faces_bring_clips_and_detection(hass, addon):
    entry = await setup(hass, addon_settings_adopted=True)
    r = await hass.config_entries.options.async_init(entry.entry_id)
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"advanced": True})
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"faces": True, "app": {"clips": False, "detect": False}})
    await hass.async_block_till_done()
    assert entry.options["clips"] is True and entry.options["detect"] is True
    assert addon.addon_settings["settings"]["detect"] is True


async def test_an_addon_already_set_from_here_is_not_overwritten_by_its_old_options(hass, addon):
    addon.addon_settings = {"settings": {**addon.addon_settings["settings"], "clips": True, "detect": True}, "saved": True, "integration": True}
    entry = await setup(hass)
    assert entry.options["addon_settings_adopted"] is True
    assert entry.options["clips"] is True and entry.options["detect"] is True, "the add-on's own settings from here are kept"


async def test_options_only_point_to_the_page(hass, addon):
    entry = await setup(hass, addon_settings_adopted=True, notify=["mobile_app_x"])
    addon.instances[-1].slug = "abc_eufy_nest"
    r = await hass.config_entries.options.async_init(entry.entry_id)
    assert r["step_id"] == "init" and r["description_placeholders"]["link"] == "/hassio/ingress/abc_eufy_nest"
    assert [str(k) for k in r["data_schema"].schema] == ["advanced"], "nothing else to fill in"
    r = await hass.config_entries.options.async_configure(r["flow_id"], {})
    await hass.async_block_till_done()
    assert entry.options["notify"] == ["mobile_app_x"], "nothing changes"


async def test_a_change_on_the_page_is_mirrored_here(hass, addon):
    entry = await setup(hass, addon_settings_adopted=True)
    a = addon.instances[-1]
    n = len(puts(addon))
    a.addon_settings = {**addon.addon_settings["settings"], "household": ["Alfa", "Beta"], "notify": ["mobile_app_y"]}
    addon.addon_settings = {"settings": dict(a.addon_settings), "saved": True, "integration": True}  # (what the add-on now answers)
    a.push("settings", {"settings": a.addon_settings, "capabilities": a.capabilities})
    await hass.async_block_till_done()
    assert entry.options["household"] == ["Alfa", "Beta"] and entry.options["notify"] == ["mobile_app_y"]
    assert entry.runtime_data.notifier.targets == ["mobile_app_y"], "applied here too"
    assert len(puts(addon)) == n, "not sent back (no loop)"


async def test_a_page_change_while_home_assistant_was_away_is_kept(hass, addon):
    addon.addon_settings = {"settings": {**addon.addon_settings["settings"], "plates": True, "clips": True, "detect": True},
                            "saved": True, "integration": True}
    entry = await setup(hass, addon_settings_adopted=True, plates=False)
    assert entry.options["plates"] is True, "the add-on's (newer) value wins at a start"
    assert not puts(addon)


async def test_page_actions_are_carried_out_and_answered(hass, addon):
    entry = await setup(hass, addon_settings_adopted=True)
    a = addon.instances[-1]
    plates = entry.runtime_data.plates
    plates.saved["AB12345"] = {"name": "Testbil"}
    a.push("ui_action", {"event": "ui_action", "ref": "ui1", "action": "rename_plate", "args": {"plate": "AB12345", "name": "Ny bil"}})
    await hass.async_block_till_done()
    assert plates.saved["AB12345"]["name"] == "Ny bil"
    assert ("ui_result", {"ref": "ui1", "ok": True, "result": {}, "error": None}) in a.calls
    mirrors = [x for c, x in a.calls if c == "mirror"]
    assert mirrors and mirrors[-1]["data"]["cars"][0]["name"] == "Ny bil", "the page sees it at once"
    a.push("ui_action", {"event": "ui_action", "ref": "ui2", "action": "nonsense", "args": {}})
    await hass.async_block_till_done()
    assert ("ui_result", {"ref": "ui2", "ok": False, "result": {}, "error": "unknown action"}) in a.calls


async def test_regression_0121_a_form_change_settles_after_one_round_trip(hass, addon):
    """0.12.0 pushed settings back and forth (13 times in a row in a real log). One change here: one PUT, the add-on's
    answer (its 'settings' event) is taken in, nothing goes back."""
    entry = await setup(hass, addon_settings_adopted=True)
    a = addon.instances[-1]
    n = len(puts(addon))
    hass.config_entries.async_update_entry(entry, options={**entry.options, "clip_hours": 6})
    await hass.async_block_till_done()
    assert puts(addon)[n:] == [{"clip_hours": 6}], "only what changed, once"
    # the add-on tells everyone (the real one broadcasts after a PUT)
    a.addon_settings = dict(addon.addon_settings["settings"])
    a.push("settings", {"settings": a.addon_settings, "capabilities": a.capabilities})
    await hass.async_block_till_done()
    assert len(puts(addon)) == n + 1, "its answer isn't sent back"
    assert entry.runtime_data.last_by == "addon" or entry.runtime_data.last_by == "integration"


async def test_regression_0121_two_quick_page_changes_never_bring_the_older_back(hass, addon):
    """The race behind 'Frigate on, then off': the older change's handler must not push its stale value."""
    entry = await setup(hass, addon_settings_adopted=True)
    a = addon.instances[-1]
    n = len(puts(addon))
    base = dict(addon.addon_settings["settings"])
    for v in ({**base, "frigate": True}, {**base, "frigate": True, "clip_hours": 12}):
        a.addon_settings = dict(v)
        addon.addon_settings = {"settings": dict(v), "saved": True, "integration": True}
        a.push("settings", {"settings": dict(v), "capabilities": a.capabilities})
    await hass.async_block_till_done()
    assert len(puts(addon)) == n, "nothing sent back"
    assert entry.options["frigate"] is True and entry.options["clip_hours"] == 12
    assert entry.runtime_data.last_by == "addon"


async def test_regression_0121_types_are_not_taken_for_a_change(hass, addon):
    addon.addon_settings = {"settings": {**addon.addon_settings["settings"], "face_threshold": 0.85, "household": ["Anna"]},
                            "saved": True, "integration": True}
    entry = await setup(hass, addon_settings_adopted=True, clip_hours=24.0, face_threshold="0.85", household=["Anna "])
    n = len(puts(addon))
    hass.config_entries.async_update_entry(entry, options={**entry.options, "notify_skip_known": False})
    await hass.async_block_till_done()
    assert len(puts(addon)) == n, "24.0 is 24, '0.85' is 0.85, 'Anna ' is 'Anna'"


async def test_regression_0123_the_mirror_timer_runs_in_the_event_loop(hass, addon):
    """0.12.2: a lambda on async_track_time_interval called async_create_task from a worker thread (Home Assistant warned)."""
    from datetime import timedelta

    from homeassistant.util import dt as dt_util
    from pytest_homeassistant_custom_component.common import async_fire_time_changed

    await setup(hass, addon_settings_adopted=True)
    a = addon.instances[-1]
    n = len([c for c, _ in a.calls if c == "mirror"])
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=3))
    await hass.async_block_till_done()
    assert len([c for c, _ in a.calls if c == "mirror"]) == n + 1, "the page's data sent again, from the loop"
