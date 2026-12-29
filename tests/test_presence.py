"""Home/away from the cameras only: direction by order, by size, by a ring; no change on a maybe or an unclear direction;
a tracker per known name, made by itself; the options for each camera's role; off by default."""

from datetime import timedelta

from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed

from homeassistant.util import dt as dt_util

from custom_components.eufy_nest.const import DOMAIN
from custom_components.eufy_nest.presence import LEAVE_GRACE_S, changes, infer, track_direction

from .conftest import BELL, CAM, MAINS

ROLES = {CAM: "outside_in", BELL: "door", MAINS: "none"}


def v(cams, rang=False, tracks=(), people=(("Alpha", False),)):
    return {"id": "x", "rang": rang, "cameras": [{"sn": sn, "name": sn[-4:]} for sn in cams], "tracks": list(tracks),
            "people": [{"name": n, "maybe": m, "source": "eufy", "confidence": 0.9} for n, m in people]}


def test_order_of_cameras():
    assert infer(v([CAM, BELL]), ROLES)["direction"] == "arriving", "outside, then the door"
    assert infer(v([BELL, CAM]), ROLES)["direction"] == "leaving", "the door, then outside"
    assert infer(v([CAM, BELL, CAM]), ROLES)["direction"] is None, "back and forth: unclear"
    assert infer(v([MAINS, BELL]), ROLES)["direction"] is None, "a camera not used for presence doesn't count"


def test_ring_is_arriving():
    assert infer(v([BELL], rang=True), ROLES) | {} == infer(v([BELL], rang=True), ROLES)
    assert infer(v([BELL], rang=True), ROLES)["direction"] == "arriving"


def test_one_camera_by_the_size_of_the_person():
    grow = {"sn": BELL, "areas": [None, 0.02, 0.03, 0.05]}
    shrink = {"sn": BELL, "areas": [0.06, 0.04, 0.02]}
    flat = {"sn": BELL, "areas": [0.04, 0.042, 0.041]}
    assert infer(v([BELL], tracks=[grow]), ROLES)["direction"] == "arriving", "towards the door camera"
    assert infer(v([BELL], tracks=[shrink]), ROLES)["direction"] == "leaving"
    assert infer(v([BELL], tracks=[flat]), ROLES)["direction"] is None
    out = {CAM: "outside_out"}
    assert infer(v([CAM], tracks=[{"sn": CAM, "areas": [0.01, 0.03]}]), out)["direction"] == "leaving", "towards an 'out' camera is leaving"
    assert track_direction([0.05]) is None, "one frame tells nothing"


def test_no_change_on_maybe_or_unclear_and_never_for_unknown():
    done, skipped = changes(v([CAM, BELL], people=(("Alpha", False), ("Beta", True))), ROLES)
    assert [(n, s) for n, s, _ in done] == [("Alpha", "home")]
    assert skipped == [("Beta", "maybe")]
    done, skipped = changes(v([BELL], people=(("Alpha", False),)), ROLES)
    assert done == [] and skipped == [("Alpha", "unclear")]
    unknown = v([CAM, BELL], people=())
    unknown["people"] = [{"name": None, "maybe": False}]
    assert changes(unknown, ROLES) == ([], [])


async def setup(hass, **options):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def trackers(hass):
    return {s.attributes.get("person"): s for s in hass.states.async_all("device_tracker")}


async def test_off_by_default(hass, addon):
    await setup(hass)
    addon.instances[-1].push("visit", {"visit": v([CAM, BELL])})
    await hass.async_block_till_done()
    assert trackers(hass) == {}


async def test_a_tracker_per_known_name_made_by_itself(hass, addon):
    await setup(hass, presence=True, camera_roles=ROLES)
    a = addon.instances[-1]
    a.push("visit", {"visit": v([BELL], people=(("Alpha", False),))})  # unclear direction: made, but unknown
    await hass.async_block_till_done()
    t = trackers(hass)
    assert set(t) == {"Alpha"} and t["Alpha"].state == "unknown" and t["Alpha"].attributes["uncertain"] == "unclear"
    a.push("visit", {"visit": v([CAM, BELL], people=(("Alpha", False), ("Beta", True)))})
    await hass.async_block_till_done()
    t = trackers(hass)
    assert t["Alpha"].state == "home" and t["Alpha"].attributes["how"] == "order"
    assert "Beta" not in t, "a maybe never makes a tracker"
    a.push("visit", {"visit": v([BELL, CAM], people=(("Alpha", True),))})  # leaving, but only maybe Alpha
    await hass.async_block_till_done()
    assert trackers(hass)["Alpha"].state == "home", "a maybe doesn't change it"
    a.push("visit", {"visit": v([BELL, CAM], people=(("Alpha", False),))})
    await hass.async_block_till_done()
    t = trackers(hass)["Alpha"]
    assert t.state == "home" and t.attributes["leaving_pending"], "leaving waits 10 minutes (out with the rubbish)"
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=LEAVE_GRACE_S + 5))
    await hass.async_block_till_done()
    assert trackers(hass)["Alpha"].state == "not_home", "away only after a confirmed leaving, and not seen arriving again"
    assert trackers(hass)["Alpha"].attributes["source"] == "camera"


async def test_options_camera_roles(hass, addon):
    entry = await setup(hass)
    r = await hass.config_entries.options.async_init(entry.entry_id)
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"advanced": True})
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"presence": True})
    assert r["step_id"] == "presence"
    fields = [str(k) for k in r["data_schema"].schema]
    assert set(fields) == {"Garden", "Door", "Garage"}, "each camera by its name"
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"Garden": "outside_in", "Door": "door"})
    await hass.async_block_till_done()
    assert entry.options["presence"] is True
    assert entry.options["camera_roles"] == {CAM: "outside_in", BELL: "door", MAINS: "none"}


def test_0180_the_tracker_keeps_its_home_away_changes_for_the_timeline():
    from types import SimpleNamespace

    from custom_components.eufy_nest.device_tracker import EufyNestPresence

    t = EufyNestPresence(SimpleNamespace(entry_id="x"), "Anna")
    t.seen("home", {"camera": "Fordør"})
    t.seen("home", {"camera": "Fordør"})
    t.seen("not_home", {"camera": "Indkørsel"})
    assert [(c["home"], c["camera"]) for c in t._changes] == [(True, "Fordør"), (False, "Indkørsel")], "only changes, in order"
