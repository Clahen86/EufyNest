"""0.19.0: guess the post, and ask Assist."""

from datetime import datetime, timedelta

from homeassistant.core import Context
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.eufy_nest.const import DOMAIN

from .conftest import BELL
from .test_visits import visit


def ms(d: datetime) -> int:
    return int(d.timestamp() * 1000)


def post_visit(vid: str, at: datetime) -> dict:
    v = visit(vid=vid, cams=(BELL,), kinds=("package_delivered",))
    v["start"] = v["end"] = ms(at)
    return v


async def setup(hass, household=("Anna", "Bo")):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN,
                            options={"household": list(household)})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def test_0190_post_guess_after_five_and_by_weekday(hass, addon):
    await hass.config.async_set_time_zone("Europe/Copenhagen")
    entry = await setup(hass)
    p = entry.runtime_data.post
    tz = dt_util.get_default_time_zone()
    monday = datetime(2026, 11, 16, 11, 20, tzinfo=tz)
    for k in range(4):
        assert p.observe(post_visit(f"2026120{k}-1", monday + timedelta(days=7 * k, minutes=k * 5)))
    now = datetime(2026, 12, 28, 9, 0, tzinfo=tz)  # a Monday
    assert p.expected(now) is None, "not before 5"
    assert not p.observe(post_visit("20261200-1", monday)), "once per visit"
    assert not p.observe({**visit(vid="x-1", cams=(BELL,)), "people": [{"name": "Anna"}]}), "not the post"
    p.observe(post_visit("20261205-1", monday + timedelta(days=28, minutes=-5)))  # 11:15 on 14 December
    e = p.expected(now)
    assert (e["from"], e["to"], e["by_weekday"]) == (11, 12, True)
    assert p.text("da", now) == "Posten kommer nok mellem 11 og 12"
    # the unknown person with a package event counts too; came today
    v = {**post_visit("20261228-1", now.replace(hour=11, minute=7)), "kinds": ["person", "package_stranded"], "people": [{"name": None}]}
    assert p.observe(v)
    assert p.text("da", now.replace(hour=12)) == "Posten har været her kl. 11.07"


async def test_0190_post_sensor_appears(hass, addon):
    entry = await setup(hass)
    tz = dt_util.get_default_time_zone()
    base = dt_util.now().replace(hour=10, minute=30, second=0, microsecond=0)
    a = addon.instances[-1]
    for k in range(5):
        a.push("visit", {"visit": post_visit(f"20261101{k}-1", base - timedelta(days=7 * (k + 1)))})
    await hass.async_block_till_done()
    st = hass.states.get("sensor.eufynest_post_expected")
    assert st.state == "10-11" and st.attributes["observations"] == 5 and tz


async def test_0190_assist_answers_in_danish(hass, addon):
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "conversation", {})
    entry = await setup(hass)
    from homeassistant.components import conversation

    a = addon.instances[-1]
    now = dt_util.now()
    v1 = {**visit(vid="20261228090000-1", cams=(BELL,)), "start": ms(now - timedelta(minutes=50)), "open": False,
          "people": [{"name": "Bo"}, {"name": None}]}
    v2 = {**visit(vid="20261228094500-2", cams=(BELL,)), "start": ms(now - timedelta(seconds=30)), "open": True, "people": [{"name": "Anna"}]}
    for v in (v1, v2):
        a.push("visit", {"visit": v})
    await hass.async_block_till_done()

    async def ask(text, lang="da"):
        r = await conversation.async_converse(hass, text, None, Context(), language=lang)
        return r.response.speech["plain"]["speech"]

    said = await ask("Hvem var ved døren i dag?")
    assert said.startswith("I dag har Bo, Anna og en ukendt været ved døren") or said.startswith("I dag har Bo og Anna"), said
    assert "Anna" in said and "Bo" in said and "ukendt" in said
    assert (await ask("Er der nogen ved døren?")) == "Ja, Anna er ved Door lige nu."
    assert (await ask("Hvornår kom Bo hjem?")).startswith("Bo blev sidst set kl.")
    assert (await ask("Hvornår kom Cy hjem?")) == "Det navn kender jeg ikke."
    assert (await ask("Har postbudet været her?")).startswith("Det ved jeg ikke endnu")
    assert (await ask("Who was at the door today?", "en")).startswith("Today ")
    assert entry
