"""Away, and surely recognised at the door without a clear direction: home. And when it must not say so."""

from custom_components.eufy_nest.presence import at_door, came_back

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


def round_trip(at=-60, vid="trip", back=48, last=(0.32, 0.28), more=(), name="Anna"):
    """The case: out at the front door, 48 s later in again - one visit, alone."""
    s = now_ms(at)
    return {**visit([BELL, CAM], [tr(BELL, name, s, [0.31, 0.37, 0.5]), tr(CAM, name, s + 5000, [0.16, 0.008, 0.007]),
                                  tr(BELL, name, s + back * 1000, list(last)), *more], people=((name, False),), vid=vid, start=s), "crowd": 1}


def first_clips(v):
    return {**v, "person_tracks": v["person_tracks"][:2]}


async def test_out_and_in_again_on_one_visit_is_home(hass, addon):
    """He was away by mistake; the visit's first clips said "leaving" at once, its last that he came in: he stayed away."""
    await away(hass, addon)
    v = round_trip()
    await push(hass, addon, first_clips(v))
    assert trackers(hass)["Anna"].state == "not_home"
    await push(hass, addon, v)
    t = trackers(hass)["Anna"]
    assert (t.state, t.attributes["how"]) == ("home", "at_door")
    await push(hass, addon, {**v, "open": False})  # told again: still home
    assert trackers(hass)["Anna"].state == "home"


async def test_somebody_home_taking_the_bin_out_stays_home(hass, addon):
    await away(hass, addon)
    await push(hass, addon, home_again(at=-400))
    v = round_trip()
    await push(hass, addon, first_clips(v))
    assert trackers(hass)["Anna"].attributes["leaving_pending"]
    await push(hass, addon, v)
    t = trackers(hass)["Anna"]
    assert t.state == "home" and not t.attributes["leaving_pending"]


async def test_out_again_after_coming_in_counts(hass, addon):
    await away(hass, addon)
    v = round_trip()
    await push(hass, addon, v)
    assert trackers(hass)["Anna"].state == "home"
    await push(hass, addon, round_trip(more=(tr(CAM, "Anna", now_ms(-5), SHRINKS),)))
    assert trackers(hass)["Anna"].attributes["leaving_pending"], "the way after the last time in counts"


def test_what_is_not_coming_back():
    assert came_back(round_trip(), ROLES, "Anna")["camera"] == BELL[-4:]
    assert came_back(round_trip(back=9), ROLES, "Anna") is None, "the door's second look at the same walk out"
    assert came_back(round_trip(last=(0.3, 0.1)), ROLES, "Anna") is None, "walking away from the door"
    assert came_back({**round_trip(), "people": [{"name": "Anna", "maybe": True}]}, ROLES, "Anna") is None
    # from outside and to the door, slowly: simply arriving, as before
    v = visit([CAM, BELL], [tr(CAM, "Anna", 1000, STILL), tr(BELL, "Anna", 41000, STILL)])
    assert came_back(v, ROLES, "Anna") is None and got(v)[0] == {"Anna": "home"}


def test_a_line_crossed_outwards_only_does_not_hide_the_way_in():
    v = round_trip()
    v["boundary"] = [CAM]
    v["person_tracks"][1].update(bounded=True, crossed={"dir": "out", "at": v["person_tracks"][1]["first"]})
    assert got(v) == ({}, {"Anna": "out_and_back"})
    assert got(first_clips(v))[0] == {"Anna": "not_home"}
