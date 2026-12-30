"""0.25: home/away per person (their own tracks), quick trips (leaving waits 10 minutes), camera + phone together, the
"Telefonen kom lige hjem" clue, and "Brug til HA's personer" (the people follow EufyNest, and get theirs back)."""

from datetime import timedelta

from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed

from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.eufy_nest.const import DOMAIN
from custom_components.eufy_nest.presence import LEAVE_GRACE_S, changes, move_cue, person_direction, size_cue

from .conftest import BELL, CAM, MAINS

ROLES = {CAM: "outside_in", BELL: "door", MAINS: "none"}
T0 = 1_800_000_000_000  # (ms)


def tr(sn, name, first, areas, bottoms=None, edges=None, cx=0.5):
    n = len(areas)
    bottoms = bottoms or [0.8] * n
    edges = edges or [False] * n
    return {"sn": sn, "clip": f"c-{sn[-4:]}", "name": name, "first": first, "last": first + 1000 * (n - 1), "t": list(range(n)),
            "areas": areas, "bottoms": bottoms, "centers": [[cx, b - 0.2] for b in bottoms], "edges": edges,
            "edge_start": edges[0], "edge_end": edges[-1]}


def visit(cams, tracks=(), people=(("Anna", False),), rang=False, vid="v1", start=None):
    return {"id": vid, "rang": rang, "start": start or T0, "end": (start or T0) + 20e3, "kinds": ["person"],
            "cameras": [{"sn": sn, "name": sn[-4:]} for sn in cams], "tracks": [], "person_tracks": list(tracks),
            "people": [{"name": n, "maybe": m, "source": "builtin", "confidence": 0.9} for n, m in people]}


GROWS, SHRINKS = [0.02, 0.03, 0.05], [0.06, 0.04, 0.02]


def got(v):
    done, skipped = changes(v, ROLES)
    return {n: s for n, s, _ in done}, dict(skipped)


def test_two_people_two_ways_on_one_visit():
    """Anna comes in at the front door while Bo goes out: Anna home, Bo away - each by their own track."""
    v = visit([BELL], [tr(BELL, "Anna", T0, GROWS), tr(BELL, "Bo", T0 + 2000, SHRINKS)], people=(("Anna", False), ("Bo", False)))
    assert got(v)[0] == {"Anna": "home", "Bo": "not_home"}


def test_order_by_when_the_person_was_seen_not_by_eufys_events():
    # Eufy's events came door first (the battery camera outside reported late) - the clips say outside first: arriving
    v = visit([BELL, CAM], [tr(BELL, "Anna", T0 + 8000, [0.04, 0.04]), tr(CAM, "Anna", T0, [0.03, 0.03])])
    done, _ = changes(v, ROLES)
    assert [(n, s, i["how"]) for n, s, i in done] == [("Anna", "home", "order")]
    v = visit([CAM, BELL], [tr(BELL, "Anna", T0, [0.04, 0.04]), tr(CAM, "Anna", T0 + 9000, [0.03, 0.03])])
    assert got(v)[0] == {"Anna": "not_home"}


def test_out_and_back_in_one_visit_changes_nothing():
    v = visit([BELL, CAM], [tr(BELL, "Anna", T0, SHRINKS), tr(CAM, "Anna", T0 + 5000, [0.03, 0.03]), tr(BELL, "Anna", T0 + 40000, GROWS)])
    assert got(v) == ({}, {"Anna": "out_and_back"})
    # one camera: out, then in again
    v = visit([BELL], [tr(BELL, "Anna", T0, SHRINKS), tr(BELL, "Anna", T0 + 30000, GROWS)])
    assert got(v) == ({}, {"Anna": "out_and_back"})


def test_walking_out_of_the_picture_is_not_away():
    # the box shrinks only because it is cut off at the border on the last frames: no size cue
    assert size_cue([0.06, 0.05, 0.02], [False, False, True]) is None
    assert size_cue([0.06, 0.04, 0.02], [False, False, False]) == "away"
    # stepping into the picture: grows only from the edge - measured from the first box inside
    assert size_cue([0.01, 0.04, 0.042], [True, False, False]) is None
    assert size_cue([0.02, 0.03, 0.08], [False, False, True]) == "towards", "close up (cut off) at the end is fine"
    # out at the side, feet going up: not away from the camera either
    assert move_cue([0.9, 0.7], [[0.5, 0.6], [0.95, 0.5]], edge_end=True) is None
    assert move_cue([0.9, 0.7], [[0.5, 0.6], [0.5, 0.5]]) == "away"


def test_feet_coming_down_the_picture_is_towards_and_cues_have_confidence():
    d = person_direction([tr(BELL, "Anna", T0, [0.04, 0.041, 0.04], bottoms=[0.5, 0.6, 0.7])], ROLES)
    assert d["direction"] == "arriving" and d["how"] == "move" and d["confidence"] == 0.6
    d = person_direction([tr(BELL, "Anna", T0, GROWS, bottoms=[0.5, 0.6, 0.7])], ROLES)
    assert d["how"] == "size+move" and d["confidence"] == 0.8, "two cues agreeing: surer"
    d = person_direction([tr(BELL, "Anna", T0, GROWS, bottoms=[0.8, 0.7, 0.6])], ROLES)
    assert d["direction"] is None and d["cues"][0]["cue"] == "cues_disagree"


def test_ring_maybe_unknown_and_untied_names():
    # a known person ringing is arriving - unless their own track clearly goes away
    assert got(visit([BELL], [tr(BELL, "Anna", T0, [0.04, 0.04])], rang=True))[0] == {"Anna": "home"}
    v = visit([BELL], [tr(BELL, "Anna", T0, GROWS), tr(BELL, "Bo", T0, SHRINKS)], people=(("Anna", False), ("Bo", False)), rang=True)
    assert got(v)[0] == {"Anna": "home", "Bo": "not_home"}
    # a maybe never changes anything; an unknown gets nothing
    v = visit([BELL], [tr(BELL, "Anna", T0, GROWS)], people=(("Anna", True),))
    assert got(v) == ({}, {"Anna": "maybe"})
    v = visit([BELL], [tr(BELL, None, T0, GROWS)], people=())
    v["people"] = [{"name": None}]
    assert changes(v, ROLES) == ([], [])
    # a name not tied to a track: the visit's own rule (outside, then the door)
    v = visit([CAM, BELL], [tr(BELL, "Anna", T0, GROWS), tr(BELL, None, T0, [0.04, 0.04])], people=(("Anna", False), ("Bo", False)))
    assert got(v)[0] == {"Anna": "home", "Bo": "home"}
    # alone on the visit: the unnamed tracks are that person's
    v = visit([CAM, BELL], [tr(CAM, None, T0, [0.03, 0.03]), tr(BELL, "Anna", T0 + 6000, [0.04, 0.04])])
    assert got(v)[0] == {"Anna": "home"}


# ---- the tracker: quick trips, the phone, a restart

async def setup(hass, **options):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN,
                            options={"presence": True, "camera_roles": ROLES, **options})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def trackers(hass):
    return {s.attributes.get("person"): s for s in hass.states.async_all("device_tracker") if "(EufyNest)" in str(s.attributes.get("friendly_name"))}


def now_ms(sec=0):
    return int((dt_util.utcnow() + timedelta(seconds=sec)).timestamp() * 1000)


def arriving(name="Anna", vid="in", at=0):
    return visit([CAM, BELL], [tr(CAM, name, now_ms(at - 10), [0.03, 0.03]), tr(BELL, name, now_ms(at - 5), [0.04, 0.04])], people=((name, False),), vid=vid,
                 start=now_ms(at - 10))


def leaving(name="Anna", vid="out", at=0):
    return visit([BELL, CAM], [tr(BELL, name, now_ms(at - 10), [0.04, 0.04]), tr(CAM, name, now_ms(at - 5), [0.03, 0.03])], people=((name, False),), vid=vid,
                 start=now_ms(at - 10))


async def push(hass, addon, v):
    addon.instances[-1].push("visit", {"visit": v})
    await hass.async_block_till_done()


async def later(hass, seconds):
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=seconds))
    await hass.async_block_till_done()


async def test_quick_trip_with_the_rubbish(hass, addon):
    await setup(hass)
    await push(hass, addon, arriving())
    assert trackers(hass)["Anna"].state == "home"
    await push(hass, addon, leaving(vid="out1"))
    assert trackers(hass)["Anna"].state == "home", "leaving waits"
    await push(hass, addon, arriving(vid="back1"))
    await later(hass, LEAVE_GRACE_S + 5)
    t = trackers(hass)["Anna"]
    assert t.state == "home" and not t.attributes["leaving_pending"], "back within 10 minutes: never away"
    assert [c["home"] for c in t.attributes["changes"]] == [True]
    await push(hass, addon, leaving(vid="out2"))
    await later(hass, LEAVE_GRACE_S + 5)
    assert trackers(hass)["Anna"].state == "not_home"


async def test_a_corrected_name_takes_back_what_the_visit_did(hass, addon):
    """0.25.1: the face said Bo, the owner corrected it to Anna ("Ikke Bo?"): Bo goes back to away, Anna is home."""
    await setup(hass)
    await push(hass, addon, leaving(name="Bo", vid="early", at=-1200))
    await later(hass, LEAVE_GRACE_S + 5)
    assert trackers(hass)["Bo"].state == "not_home"
    await push(hass, addon, arriving(name="Bo", vid="wrong"))
    assert trackers(hass)["Bo"].state == "home"
    v = arriving(name="Anna", vid="wrong")
    await push(hass, addon, v)
    t = trackers(hass)
    assert t["Bo"].state == "not_home", "back to what Bo was before that visit"
    assert all(c.get("visit") != "wrong" for c in t["Bo"].attributes["changes"])
    assert t["Anna"].state == "home"
    # a leaving that waits is dropped the same way
    await push(hass, addon, leaving(name="Anna", vid="w2"))
    await push(hass, addon, leaving(name="Cy", vid="w2"))
    await later(hass, LEAVE_GRACE_S + 5)
    assert trackers(hass)["Anna"].state == "home"


async def test_an_older_visit_named_later_doesnt_undo_a_newer_one(hass, addon):
    """0.25.4: Anna went out at 20.59 and came back at 21.13; the owner named the 21.13 visit first, then the 20.59 one -
    the older leaving put her out again."""
    await setup(hass)
    await push(hass, addon, arriving(name="Anna", vid="back", at=-60))
    assert trackers(hass)["Anna"].state == "home"
    await push(hass, addon, leaving(name="Anna", vid="out", at=-900))
    await later(hass, LEAVE_GRACE_S + 5)
    assert trackers(hass)["Anna"].state == "home", "the newer arrival stays"


async def test_the_phone_and_the_camera_newest_wins(hass, addon, freezer):
    hass.states.async_set("person.anna", "unknown", {"friendly_name": "Anna", "device_trackers": ["device_tracker.anna_phone"]})
    hass.states.async_set("device_tracker.anna_phone", "home", {"source_type": "gps"})
    await setup(hass)
    freezer.tick(timedelta(seconds=60))
    await push(hass, addon, arriving())
    t = trackers(hass)["Anna"]
    assert t.state == "home" and t.attributes["linked_person"] == "person.anna" and t.attributes["phone_state"] == "home"
    assert t.attributes["source"] == "camera", "the camera's arrival is newer than the phone's last change"
    # the phone leaves home: away at once (beats the older camera "home")
    hass.states.async_set("device_tracker.anna_phone", "not_home", {"source_type": "gps"})
    await hass.async_block_till_done()
    t = trackers(hass)["Anna"]
    assert t.state == "not_home" and t.attributes["source"] == "phone"
    # the phone comes home: home
    hass.states.async_set("device_tracker.anna_phone", "home", {"source_type": "gps"})
    await hass.async_block_till_done()
    assert trackers(hass)["Anna"].state == "home"
    # she goes out without the phone: after 10 minutes the camera's leaving (newer than the phone's change) wins
    freezer.tick(timedelta(seconds=60))
    await push(hass, addon, leaving(vid="out"))
    freezer.tick(timedelta(seconds=LEAVE_GRACE_S + 5))
    await later(hass, 0)
    t = trackers(hass)["Anna"]
    assert t.state == "not_home" and t.attributes["source"] == "camera" and t.attributes["phone_state"] == "home"


async def test_leaving_with_the_phone_counts_at_once(hass, addon):
    hass.states.async_set("person.anna", "unknown", {"friendly_name": "Anna Hansen", "device_trackers": ["device_tracker.anna_phone"]})
    hass.states.async_set("device_tracker.anna_phone", "home", {"source_type": "gps"})
    await setup(hass)
    await push(hass, addon, arriving())
    await push(hass, addon, leaving())
    assert trackers(hass)["Anna"].attributes["leaving_pending"]
    hass.states.async_set("device_tracker.anna_phone", "not_home", {"source_type": "gps"})
    await hass.async_block_till_done()
    t = trackers(hass)["Anna"]
    assert t.state == "not_home" and not t.attributes["leaving_pending"], "the phone left too: no waiting"


async def test_no_phone_or_location_off_is_camera_only(hass, addon):
    hass.states.async_set("person.anna", "unknown", {"friendly_name": "Anna", "device_trackers": ["device_tracker.anna_phone"]})
    hass.states.async_set("device_tracker.anna_phone", "unavailable", {"source_type": "gps"})
    await setup(hass)
    await push(hass, addon, arriving())
    t = trackers(hass)["Anna"]
    assert t.state == "home" and t.attributes["phone_state"] is None and t.attributes["source"] == "camera"
    hass.states.async_set("device_tracker.anna_phone", "unknown", {"source_type": "gps"})
    await hass.async_block_till_done()
    assert trackers(hass)["Anna"].state == "home"


async def test_a_waiting_leaving_survives_a_restart(hass, addon):
    entry = await setup(hass)
    await push(hass, addon, arriving())
    await push(hass, addon, leaving())
    assert trackers(hass)["Anna"].attributes["leaving_pending"]
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    t = trackers(hass)["Anna"]
    assert t.state == "home" and t.attributes["leaving_pending"], "still waiting after the restart"
    await later(hass, LEAVE_GRACE_S + 5)
    assert trackers(hass)["Anna"].state == "not_home"


def test_the_state_is_saved_with_the_pending_leaving():
    from types import SimpleNamespace

    from custom_components.eufy_nest.device_tracker import EufyNestPresence

    t = EufyNestPresence(SimpleNamespace(entry_id="x"), "Anna")
    t.seen("home", {"camera": "Fordør"})
    t._pending = {"at": "2026-12-29T10:00:00+00:00", "due": "2026-12-29T10:10:00+00:00", "visit": "v", "info": {}}
    again = EufyNestPresence(SimpleNamespace(entry_id="x"), "Anna", saved=t.dump())
    assert again._pending == t._pending and again._cam["state"] == "home"


# ---- names and people

async def test_names_link_to_people_by_themselves(hass, addon):
    from custom_components.eufy_nest.persons import link

    hass.states.async_set("person.anna_hansen", "home", {"friendly_name": "Anna Hansen"})
    hass.states.async_set("person.bo", "home", {"friendly_name": "Bo"})
    hass.states.async_set("person.bo_2", "home", {"friendly_name": "Bo Berg"})
    hass.states.async_set("person.mor", "home", {"friendly_name": "Karin"})
    assert link(hass, {}, "anna") == "person.anna_hansen", "first name, case ignored"
    assert link(hass, {}, "Bo") == "person.bo", "the full name wins"
    assert link(hass, {}, "Bo Berg") == "person.bo_2"
    assert link(hass, {}, "Mor") is None
    assert link(hass, {"household_persons": ["person.mor"]}, "Karin") == "person.mor", "the manual link"
    hass.states.async_set("person.cy1", "home", {"friendly_name": "Cy One"})
    hass.states.async_set("person.cy2", "home", {"friendly_name": "Cy Two"})
    assert link(hass, {}, "Cy") is None, "two with that first name: no guess"


async def _people(hass):
    assert await async_setup_component(hass, "person", {"person": [{"id": "yaml_bo", "name": "Bo", "device_trackers": ["device_tracker.bo_phone"]}]})
    await hass.async_block_till_done()
    storage = hass.data["person"][1]
    anna = await storage.async_create_item({"name": "Anna", "device_trackers": ["device_tracker.anna_phone"], "picture": "/x.jpg"})
    await hass.async_block_till_done()
    return storage, anna


async def test_use_for_has_people_takes_over_and_gives_back(hass, addon, caplog):
    hass.states.async_set("device_tracker.anna_phone", "home", {"source_type": "gps"})
    hass.states.async_set("device_tracker.bo_phone", "home", {"source_type": "gps"})
    storage, anna = await _people(hass)
    entry = await setup(hass, presence_persons=True)
    await push(hass, addon, arriving("Anna"))
    await push(hass, addon, arriving("Bo", vid="bo"))
    await later(hass, 5)
    ours = next(s.entity_id for s in hass.states.async_all("device_tracker") if s.attributes.get("person") == "Anna")
    item = storage.data[anna["id"]]
    assert item["device_trackers"] == [ours] and item["picture"] == "/x.jpg" and item["name"] == "Anna", "only the trackers changed"
    assert "set in YAML" in caplog.text, "Bo is in YAML: left alone, and said"
    # the phone is read from the saved list - never from the person (which now holds our own tracker)
    t = trackers(hass)["Anna"]
    assert t.attributes["phone"] == "device_tracker.anna_phone"
    hass.states.async_set("device_tracker.anna_phone", "not_home", {"source_type": "gps"})
    await hass.async_block_till_done()
    assert trackers(hass)["Anna"].state == "not_home"
    # off again: her own trackers back
    hass.config_entries.async_update_entry(entry, options={**entry.options, "presence_persons": False})
    await hass.async_block_till_done()
    await later(hass, 10)
    assert storage.data[anna["id"]]["device_trackers"] == ["device_tracker.anna_phone"]


async def test_removing_the_integration_gives_the_people_back(hass, addon):
    hass.states.async_set("device_tracker.anna_phone", "home", {"source_type": "gps"})
    storage, anna = await _people(hass)
    entry = await setup(hass, presence_persons=True)
    await push(hass, addon, arriving("Anna"))
    await later(hass, 5)
    assert storage.data[anna["id"]]["device_trackers"] != ["device_tracker.anna_phone"]
    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()
    assert storage.data[anna["id"]]["device_trackers"] == ["device_tracker.anna_phone"]


async def test_phone_just_came_home_gives_a_maybe_name(hass, addon):
    hass.states.async_set("person.anna", "unknown", {"friendly_name": "Anna", "device_trackers": ["device_tracker.anna_phone"]})
    hass.states.async_set("device_tracker.anna_phone", "not_home", {"source_type": "gps"})
    await setup(hass)
    a = addon.instances[-1]
    await push(hass, addon, arriving("Anna"))  # (Anna's tracker exists)
    # someone unknown at the door, and Anna's phone comes home two minutes later
    stranger = visit([BELL], people=(), vid="u1", start=now_ms())
    stranger["people"] = [{"name": None}]
    a.visits["u1"] = stranger
    await push(hass, addon, stranger)
    hass.states.async_set("device_tracker.anna_phone", "home", {"source_type": "gps"})
    await hass.async_block_till_done()
    sent = [args["data"].get("phone_hints") for c, args in a.calls if c == "mirror"]
    assert sent[-1] == {"u1": "Anna"}
    # a face always wins: a sure name on the visit - no hint
    a.visits["u1"] = {**stranger, "people": [{"name": "Bo", "maybe": False}]}
    from custom_components.eufy_nest.device_tracker import phone_hints

    entry = hass.config_entries.async_entries(DOMAIN)[0]
    assert phone_hints(hass, entry) == {}
    # long before the phone came: no hint
    a.visits["u1"] = {**stranger, "start": now_ms(-900)}
    assert phone_hints(hass, entry) == {}


async def test_mirror_tells_the_page_the_source(hass, addon, freezer):
    hass.states.async_set("person.anna", "unknown", {"friendly_name": "Anna", "device_trackers": ["device_tracker.anna_phone"]})
    hass.states.async_set("device_tracker.anna_phone", "not_home", {"source_type": "gps"})
    entry = await setup(hass)
    freezer.tick(timedelta(seconds=60))
    await push(hass, addon, arriving())
    from custom_components.eufy_nest import mirror

    await mirror(hass, entry)
    p = [args["data"]["presence"] for c, args in addon.instances[-1].calls if c == "mirror"][-1]["Anna"]
    assert p["home"] is True and p["source"] == "camera" and p["since"] and p["phone_state"] == "not_home"


async def test_a_visit_split_in_two_keeps_everyones_home(hass, addon):
    """0.25.5: Anna came home, a car with Bo and Cy 38 s later - one visit first; the add-on splits it afterwards and tells
    the new visit (Bo, Cy) first, then the first one with only Anna: nobody's home is taken back."""
    await setup(hass)
    tracks = [tr(CAM, "Anna", now_ms(-90), [0.03, 0.03]), tr(BELL, "Anna", now_ms(-85), [0.04, 0.04]),
              tr(CAM, "Bo", now_ms(-40), [0.03, 0.03]), tr(BELL, "Bo", now_ms(-30), [0.04, 0.04]),
              tr(CAM, "Cy", now_ms(-40), [0.03, 0.03]), tr(BELL, "Cy", now_ms(-29), [0.04, 0.04])]
    both = visit([CAM, BELL], tracks, people=(("Anna", False), ("Bo", False), ("Cy", False)), vid="v1", start=now_ms(-90))
    await push(hass, addon, both)
    assert {n: s.state for n, s in trackers(hass).items()} == {"Anna": "home", "Bo": "home", "Cy": "home"}
    await push(hass, addon, visit([CAM, BELL], tracks[2:], people=(("Bo", False), ("Cy", False)), vid="v2", start=now_ms(-40)))
    await push(hass, addon, visit([CAM, BELL], tracks[:2], people=(("Anna", False),), vid="v1", start=now_ms(-90)))
    t = trackers(hass)
    assert {n: s.state for n, s in t.items()} == {"Anna": "home", "Bo": "home", "Cy": "home"}
    assert [c["home"] for c in t["Bo"].attributes["changes"]] == [True], "one arrival, not taken back and made again"


async def test_use_for_has_people_with_newer_ha_person_data(hass, addon):
    """0.26.1: Home Assistant 2026.12 keeps the people in a PersonData object, not a tuple - read as a tuple only,
    "Brug til HA's personer" did nothing, without a word."""
    from types import SimpleNamespace

    hass.states.async_set("device_tracker.anna_phone", "home", {"source_type": "gps"})
    storage, anna = await _people(hass)
    old = hass.data["person"]
    hass.data["person"] = SimpleNamespace(entity_component=old[2] if len(old) > 2 else None, storage_collection=old[1],
                                          yaml_collection=old[0])
    await setup(hass, presence_persons=True)
    await push(hass, addon, arriving("Anna"))
    await later(hass, 5)
    ours = next(s.entity_id for s in hass.states.async_all("device_tracker") if s.attributes.get("person") == "Anna")
    assert storage.data[anna["id"]]["device_trackers"] == [ours]


# ---- 0.26.3: out with the bin and back - an unnamed walk back after a named person went out the door

AWAY_DOWN, BACK_DOWN = [0.9, 0.7, 0.5], [0.5, 0.7, 0.95]  # (feet going up the picture: away; down: towards)


def _bin_visit(back):
    """Anna at the door, then walking away on the outside camera; 20 s later `back` (a track) on that camera."""
    out = tr(CAM, "Anna", T0 + 5000, SHRINKS, bottoms=AWAY_DOWN)
    return visit([BELL, CAM], [tr(BELL, "Anna", T0, [0.2, 0.2]), out, back], people=(("Anna", False),))


def _crowd(v, n=2):
    v["crowd"] = n  # (two persons seen at once somewhere: the unnamed track is not hers by default)
    return v


def test_door_then_outside_and_her_own_last_track_comes_back_is_out_and_back():
    v = _bin_visit(tr(CAM, "Anna", T0 + 30000, GROWS, bottoms=BACK_DOWN))
    assert got(v) == ({}, {"Anna": "out_and_back"})
    d = person_direction(v["person_tracks"], ROLES)
    assert (d["direction"], d["how"]) == (None, "out_and_back")


def test_door_then_outside_going_away_is_still_leaving():
    v = visit([BELL, CAM], [tr(BELL, "Anna", T0, [0.2, 0.2]), tr(CAM, "Anna", T0 + 5000, SHRINKS, bottoms=AWAY_DOWN)])
    assert got(v)[0] == {"Anna": "not_home"}


def test_unnamed_walk_back_the_reid_calls_hers_is_her_out_and_back():
    back = {**tr(CAM, None, T0 + 30000, GROWS, bottoms=BACK_DOWN), "like": "Anna", "reid": [{"name": "Anna", "verdict": "same", "sim": 0.75}]}
    assert got(_crowd(_bin_visit(back))) == ({}, {"Anna": "out_and_back"})


def test_unnamed_walk_back_clearly_someone_else_lets_the_leaving_stand():
    back = {**tr(CAM, None, T0 + 30000, GROWS, bottoms=BACK_DOWN), "reid": [{"name": "Anna", "verdict": "different", "sim": 0.2}]}
    assert got(_crowd(_bin_visit(back)))[0] == {"Anna": "not_home"}


def test_unnamed_walk_back_unsure_or_without_a_print_never_sets_her_away():
    unsure = {**tr(CAM, None, T0 + 30000, GROWS, bottoms=BACK_DOWN), "reid": [{"name": "Anna", "verdict": "unsure", "sim": 0.5}]}
    assert got(_crowd(_bin_visit(unsure))) == ({}, {"Anna": "maybe_back"})
    no_print = tr(CAM, None, T0 + 30000, GROWS, bottoms=BACK_DOWN)  # (after a restart: no prints, no reid at all)
    assert got(_crowd(_bin_visit(no_print))) == ({}, {"Anna": "maybe_back"})


def test_only_a_walk_back_after_her_counts_and_only_towards_the_house():
    # someone unnamed walking away too, or standing still: her leaving stands
    away = {**tr(CAM, None, T0 + 30000, SHRINKS, bottoms=AWAY_DOWN), "reid": [{"name": "Anna", "verdict": "unsure", "sim": 0.5}]}
    assert got(_crowd(_bin_visit(away)))[0] == {"Anna": "not_home"}
    still = tr(CAM, None, T0 + 30000, [0.03, 0.03, 0.03])
    assert got(_crowd(_bin_visit(still)))[0] == {"Anna": "not_home"}
    # someone coming towards the house BEFORE she went out (e.g. Bo arriving first): not her walk back
    early = tr(CAM, None, T0 - 9000, GROWS, bottoms=BACK_DOWN)
    assert got(_crowd(_bin_visit(early)))[0] == {"Anna": "not_home"}
    # surely another named person (like Bo): not hers
    bo = {**tr(CAM, None, T0 + 30000, GROWS, bottoms=BACK_DOWN), "like": "Bo"}
    assert got(_crowd(_bin_visit(bo)))[0] == {"Anna": "not_home"}


async def test_the_walk_back_arriving_later_drops_her_waiting_leaving(hass, addon):
    """The visit first said leaving (door, then away outside); its later clip of an unnamed walk back, unsure: no away."""
    await setup(hass)
    await push(hass, addon, arriving(at=-600))
    v = visit([BELL, CAM], [tr(BELL, "Anna", now_ms(-30), [0.2, 0.2]), tr(CAM, "Anna", now_ms(-25), SHRINKS, bottoms=AWAY_DOWN)],
              vid="bin", start=now_ms(-30))
    v["crowd"] = 2
    await push(hass, addon, v)
    assert trackers(hass)["Anna"].attributes["leaving_pending"]
    v = {**v, "person_tracks": [*v["person_tracks"], tr(CAM, None, now_ms(-5), GROWS, bottoms=BACK_DOWN)]}
    await push(hass, addon, v)
    await later(hass, LEAVE_GRACE_S + 5)
    t = trackers(hass)["Anna"]
    assert t.state == "home" and not t.attributes["leaving_pending"]
    assert t.attributes["uncertain"] == "maybe_back"
