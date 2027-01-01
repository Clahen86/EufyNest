"""Away, and surely recognised at the door without a clear direction: home. And when it must not say so."""

from custom_components.eufy_nest.presence import at_door

from .conftest import BELL, CAM
from .test_presence_people import GROWS, ROLES, SHRINKS, got, leaving, now_ms, push, setup, tr, trackers, visit

STILL = [0.04, 0.04]


def home_again(at=0, vid="back", people=(("Anna", False),), name="Anna", areas=STILL):
    """Outside saw a person it couldn't name, the door knew her; two counted."""
    v = visit([CAM, BELL], [tr(CAM, None, now_ms(at - 30), [0.03, 0.03]), tr(BELL, name, now_ms(at - 5), areas)], people=people, vid=vid,
              start=now_ms(at - 30))
    return {**v, "crowd": 2}


async def away(hass, addon, at=-840):
    """Out with the dog: seen leaving 14 minutes ago."""
    await setup(hass)
    await push(hass, addon, leaving(at=at))
    assert trackers(hass)["Anna"].state == "not_home"


async def test_home_from_a_walk_the_door_knows_her_two_are_counted(hass, addon):
    await away(hass, addon)
    v = home_again()
    assert got(v) == ({}, {"Anna": "unclear"}), "the case: no clear direction"
    await push(hass, addon, v)
    t = trackers(hass)["Anna"]
    assert t.state == "home"
    assert (t.attributes["how"], t.attributes["direction"], t.attributes["last_seen"]) == ("at_door", "arriving", BELL[-4:])
    # the same visit told again (its clip): still home
    await push(hass, addon, {**v, "open": False})
    assert trackers(hass)["Anna"].state == "home"


async def test_a_maybe_or_somebody_else_at_the_door_changes_nothing(hass, addon):
    await away(hass, addon)
    await push(hass, addon, home_again(people=(("Anna", True),)))
    assert trackers(hass)["Anna"].state == "not_home", "only maybe her"
    await push(hass, addon, home_again(name="Bo", people=(("Bo", False),), vid="bo"))
    assert trackers(hass)["Anna"].state == "not_home"


async def test_clearly_walking_away_from_the_door_stays_away(hass, addon):
    await away(hass, addon)
    await push(hass, addon, home_again(areas=SHRINKS))
    assert trackers(hass)["Anna"].state == "not_home"


async def test_the_same_walk_out_is_not_a_return(hass, addon):
    await away(hass, addon, at=-700)
    # right after she left (a second look at the same walk), and an older visit named late: nothing changes
    await push(hass, addon, home_again(at=-640, vid="tail"))
    await push(hass, addon, home_again(at=-4000, vid="old"))
    assert trackers(hass)["Anna"].state == "not_home"


async def test_somebody_home_or_leaving_later_is_as_before(hass, addon):
    await away(hass, addon)
    await push(hass, addon, home_again(at=-400))
    assert trackers(hass)["Anna"].state == "home"
    await push(hass, addon, leaving(vid="again"))
    t = trackers(hass)["Anna"]
    assert t.state == "home" and t.attributes["leaving_pending"], "a new leaving waits its ten minutes as always"


def test_last_seen_outside_is_not_at_the_door():
    v = visit([BELL, CAM], [tr(BELL, "Anna", 1000, STILL), tr(CAM, "Anna", 9000, STILL)])
    assert at_door(v, ROLES, "Anna") is None
    # a face without a track: only when the door is the only camera that saw anybody
    assert at_door(visit([BELL], []), ROLES, "Anna")["camera"] == BELL[-4:]
    assert at_door(visit([CAM, BELL], []), ROLES, "Anna") is None
    assert at_door(visit([BELL], [tr(BELL, "Anna", 1000, GROWS)], people=(("Anna", True),)), ROLES, "Anna") is None
