"""The boundary line (Grænse): with a line in the house, away needs the person's feet crossing it outwards - out of the
front door and straight back (the clip ended first) stays home. Crossing inwards is home. No line: as before."""

from homeassistant.util import dt as dt_util

from custom_components.eufy_nest.presence import LEAVE_GRACE_S, boundary, changes

from .conftest import BELL, CAM
from .test_presence_people import (AWAY_DOWN, GROWS, ROLES, SHRINKS, T0, arriving, later, now_ms, push, setup, tr, trackers,
                                   visit)


def lined(v, cams=(CAM,)):
    return {**v, "boundary": list(cams)}


def crossing(t, d, at):
    return {**t, "bounded": True, "crossed": {"dir": d, "at": at}, "crossings": [{"dir": d, "at": at}]}


def got(v):
    done, skipped = changes(v, ROLES)
    return {n: (s, i["how"]) for n, s, i in done}, dict(skipped)


def door_out(start=T0):
    """Anna out of the front door: her track at the door goes away from the camera (the clip ends there)."""
    return visit([BELL], [tr(BELL, "Anna", start, SHRINKS, bottoms=AWAY_DOWN)], start=start)


def test_no_line_anywhere_is_as_before():
    assert got(door_out()) == ({"Anna": ("not_home", "size+move")}, {})
    assert boundary(door_out(), []) is None


def test_out_of_the_door_and_back_without_crossing_stays_home():
    """The real case: the door clip says leaving, the drive's line was never crossed - nothing changes."""
    assert got(lined(door_out())) == ({}, {"Anna": "no_crossing"})
    # seen on the drive camera too, walking off, but not over the line before the clip ended
    v = lined(visit([BELL, CAM], [tr(BELL, "Anna", T0, [0.2, 0.2]), {**tr(CAM, "Anna", T0 + 5000, SHRINKS, bottoms=AWAY_DOWN), "bounded": True}]))
    assert got(v) == ({}, {"Anna": "no_crossing"})


def test_crossing_out_is_away_and_says_so():
    drive = crossing(tr(CAM, "Anna", T0 + 5000, SHRINKS, bottoms=AWAY_DOWN), "out", T0 + 7000)
    v = lined(visit([BELL, CAM], [tr(BELL, "Anna", T0, [0.2, 0.2]), drive]))
    done, _ = changes(v, ROLES)
    (name, state, info), = done
    assert (name, state, info["how"], info["confidence"]) == ("Anna", "not_home", "crossed", 0.95)
    assert info["crossed"] == {"dir": "out", "at": T0 + 7000, "camera": CAM[-4:]}
    # a later clip of the same visit: over the line after all (the first clip ended before it)
    v2 = lined(door_out())
    v2["person_tracks"].append(crossing(tr(CAM, "Anna", T0 + 20000, [0.03, 0.03]), "out", T0 + 21000))
    v2["cameras"].append({"sn": CAM, "name": CAM[-4:]})
    assert got(v2)[0] == {"Anna": ("not_home", "crossed")}


def test_crossing_in_is_home_and_the_last_crossing_wins():
    v = lined(visit([CAM], [crossing(tr(CAM, "Anna", T0, SHRINKS, bottoms=AWAY_DOWN), "in", T0 + 1000)]))
    assert got(v)[0] == {"Anna": ("home", "crossed")}, "over the line inwards - whatever the size says"
    t = tr(CAM, "Anna", T0, GROWS)
    t = {**t, "bounded": True, "crossings": [{"dir": "out", "at": T0 + 1000}, {"dir": "in", "at": T0 + 9000}], "crossed": {"dir": "in", "at": T0 + 9000}}
    assert got(lined(visit([CAM], [t])))[0] == {"Anna": ("home", "crossed")}, "out to the bin and back in"


def test_arriving_at_the_door_is_home_as_before():
    assert got(lined(visit([CAM, BELL], [tr(CAM, "Anna", T0, [0.03, 0.03]), tr(BELL, "Anna", T0 + 6000, [0.04, 0.04])])))[0] == {"Anna": ("home", "order")}
    assert got(lined(visit([BELL], [tr(BELL, "Anna", T0, [0.1, 0.1])], rang=True)))[0] == {"Anna": ("home", "ring")}


def test_the_line_never_usable_on_her_frames_falls_back_to_the_old_rules():
    """A turning camera that couldn't be matched: the line's camera saw her, but no frame could use the line."""
    v = lined(visit([BELL, CAM], [tr(BELL, "Anna", T0, [0.2, 0.2]), {**tr(CAM, "Anna", T0 + 5000, SHRINKS, bottoms=AWAY_DOWN), "bounded": False}]))
    assert got(v)[0] == {"Anna": ("not_home", "order")}


def test_an_untied_name_needs_someones_crossing_out():
    two = (("Anna", False), ("Bo", False))
    v = lined(visit([BELL, CAM], [], people=two))
    v["tracks"] = [{"sn": CAM, "areas": [0.06, 0.03, 0.02]}]
    assert got(v) == ({}, {"Anna": "no_crossing", "Bo": "no_crossing"})


async def test_the_tracker_says_why_and_a_door_leaving_is_dropped_by_the_line(hass, addon):
    await setup(hass)
    await push(hass, addon, arriving(at=-600))
    # the door clip came first, before the line's camera was read: it would have been leaving - no line in this visit yet
    v = door_out(start=now_ms(-30))
    await push(hass, addon, v)
    assert trackers(hass)["Anna"].attributes["leaving_pending"]
    # the same visit again, now with the house's line and the drive's clip (seen, never over the line)
    v = lined({**v, "person_tracks": [*v["person_tracks"], {**tr(CAM, "Anna", now_ms(-20), SHRINKS, bottoms=AWAY_DOWN), "bounded": True}],
               "cameras": [*v["cameras"], {"sn": CAM, "name": "Drive"}]})
    await push(hass, addon, v)
    await later(hass, LEAVE_GRACE_S + 5)
    t = trackers(hass)["Anna"]
    assert t.state == "home" and not t.attributes["leaving_pending"]
    assert t.attributes["uncertain"] == "no_crossing"
    assert t.attributes["reason"] == "seen_arriving"
    # out over the line: away after the usual wait, and the tracker says it was the line
    v2 = lined(visit([CAM], [crossing(tr(CAM, "Anna", now_ms(-10), SHRINKS, bottoms=AWAY_DOWN), "out", now_ms(-8))], vid="gone", start=now_ms(-10)))
    await push(hass, addon, v2)
    assert trackers(hass)["Anna"].state == "home", "leaving waits"
    await later(hass, LEAVE_GRACE_S + 5)
    t = trackers(hass)["Anna"]
    assert t.state == "not_home"
    assert t.attributes["reason"] == "crossed_boundary"
    assert t.attributes["crossed"]["dir"] == "out" and t.attributes["crossed"]["camera"] == CAM[-4:]
    assert dt_util.parse_datetime(t.attributes["crossed"]["when"]) is not None
