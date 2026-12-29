"""Number plates: the new-car notification and its buttons (max 3, typed name), saving, "Nej tak" (nothing kept, 24 h
mute), one lookup per saved car by country (mocked APIs), rename/forget, and nothing about unknown plates on disk."""

from datetime import timedelta
import json
from unittest.mock import patch

from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed, async_mock_service

from custom_components.eufy_nest.const import DOMAIN
from custom_components.eufy_nest.plates import display, normalise, pretty
from custom_components.eufy_nest.visits import text

from .conftest import CAM
from .test_visits import visit

PLATE = "AB12345"


def car_visit(vid="20261226190000-1", plate=PLATE, conf=0.9, people=()):
    v = visit(vid=vid, kinds=("motion",), labels=("car",))
    v["cars"] = [{"plate": plate, "conf": conf, "sn": CAM}]
    v["people"] = [{"name": n, "maybe": False, "source": "eufy", "confidence": 0.9} for n in people]
    return v


async def setup(hass, **options):
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN, options=options)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def test_shapes():
    assert normalise(" ab 12 345 ") == PLATE
    assert pretty(PLATE) == "AB 12 345" and pretty("XYZ987") == "XYZ987"
    assert display({"name": "Mors bil", "colour": "hvid", "make": "Tesla", "model": "Model 3"}) == "Mors bil (hvid Tesla Model 3)"
    assert display({"name": "Mors bil"}) == "Mors bil"


async def test_new_car_buttons_and_a_typed_name(hass, addon, aioclient_mock):
    hass.config.country = "NL"
    aioclient_mock.get("https://opendata.rdw.nl/resource/m9d7-ebf2.json", json=[{"merk": "TESLA", "handelsbenaming": "MODEL 3", "eerste_kleur": "WIT",
                                                                                 "datum_eerste_toelating": "20210115"}])
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        entry = await setup(hass, notify=["mobile_app_phone"], plates=True, household=["Mor", "Far"])
        a = addon.instances[-1]
        a.push("visit", {"visit": car_visit(people=("Far",))})
        await hass.async_block_till_done()
        ask = next(c.data for c in calls if c.data["data"].get("tag") == f"eufy_nest_plate_{PLATE}")
        assert "AB 12 345" in ask["message"]
        acts = ask["data"]["actions"]
        assert len(acts) == 3
        assert acts[0]["action"] == f"EUFYNEST_PLATE_SAVE|{PLATE}|Far", "the person seen in the same visit is the likeliest"
        assert acts[1]["behavior"] == "textInput"
        assert acts[2]["action"] == f"EUFYNEST_PLATE_NO|{PLATE}"
        hass.bus.async_fire("mobile_app_notification_action", {"action": f"EUFYNEST_PLATE_TYPE|{PLATE}", "reply_text": "Lånebilen"})
        await hass.async_block_till_done()
        car = entry.runtime_data.plates.saved[PLATE]
        assert car["name"] == "Lånebilen" and car["make"] == "TESLA" and car["year"] == "2021"
        assert len(aioclient_mock.mock_calls) == 1, "looked up once, on save"
        # seen again: no new question, no new lookup
        a.push("visit", {"visit": car_visit(vid="20261226190500-2")})
        await hass.async_block_till_done()
        assert len(aioclient_mock.mock_calls) == 1
        assert sum(1 for c in calls if "AB 12 345" in c.data.get("message", "")) == 1


async def test_nej_tak_keeps_nothing_and_mutes_for_a_day(hass, addon, hass_storage):
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    with patch("custom_components.eufy_nest.visits.get_url", return_value="https://home.example"):
        entry = await setup(hass, notify=["mobile_app_phone"], plates=True)
        a = addon.instances[-1]
        a.push("visit", {"visit": car_visit()})
        await hass.async_block_till_done()
        hass.bus.async_fire("mobile_app_notification_action", {"action": f"EUFYNEST_PLATE_NO|{PLATE}"})
        await hass.async_block_till_done()
        assert entry.runtime_data.plates.saved == {}
        assert calls[-1].data == {"message": "clear_notification", "data": {"tag": f"eufy_nest_plate_{PLATE}"}}
        n = len(calls)
        a.push("visit", {"visit": car_visit(vid="20261226191000-3")})
        await hass.async_block_till_done()
        assert not any("AB 12 345" in c.data.get("message", "") for c in calls[n:]), "not asked again within 24 h"
        await hass.async_block_till_done()
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=30))  # (delayed saves written)
        await hass.async_block_till_done()
        assert PLATE not in json.dumps(hass_storage, default=str), "an unknown plate is never on disk"


async def test_unknown_plate_never_in_attributes_and_saved_names_shown(hass, addon):
    entry = await setup(hass, plates=True)
    a = addon.instances[-1]
    a.push("visit", {"visit": car_visit()})
    await hass.async_block_till_done()
    from .test_entities import find

    from .conftest import STATION

    last = hass.states.get(find(hass, "sensor", f"{STATION}_last_visit"))
    assert PLATE not in json.dumps(dict(last.attributes)), "an unknown plate's text never reaches an entity's attributes"
    assert last.attributes["cars"] == [{"plate": None, "name": None, "colour": None, "unreadable": False, "likely": None}], "the unknown plate's text is never shown"
    await entry.runtime_data.plates.save(PLATE, "Mors bil")
    v = car_visit(vid="20261226192000-4")
    a.push("visit", {"visit": v})
    await hass.async_block_till_done()
    last = hass.states.get(find(hass, "sensor", f"{STATION}_last_visit"))
    assert last.attributes["cars"][0]["name"] == "Mors bil"
    assert text("da", v, last.attributes["cars"]) == "Mors bil ved Garden"


async def test_lookup_by_country_only_when_saved(hass, addon, aioclient_mock):
    aioclient_mock.get(f"https://v1.motorapi.dk/vehicles/{PLATE}", json={"make": "Tesla", "model": "Model 3", "color": "hvid", "model_year": 2021})
    aioclient_mock.post("https://driver-vehicle-licensing.api.gov.uk/vehicle-enquiry/v1/vehicles", json={"make": "TESLA", "colour": "WHITE", "yearOfManufacture": 2021})
    hass.config.country = "DK"
    entry = await setup(hass, plates=True, motorapi_key="secret")
    p = entry.runtime_data.plates
    assert await p.lookup("XX99999") is None and len(aioclient_mock.mock_calls) == 0, "never for an unsaved plate"
    car = await p.save(PLATE, "Mors bil")
    assert car["make"] == "Tesla" and car["colour"] == "hvid"
    assert aioclient_mock.mock_calls[-1][3]["X-AUTH-TOKEN"] == "secret"
    hass.config.country = "GB"
    hass.config_entries.async_update_entry(entry, options={**entry.options, "dvla_key": "gb-key"})
    await hass.async_block_till_done()
    p = entry.runtime_data.plates
    p.saved["CD34567"] = {"name": "Fars bil"}
    await p.lookup("CD34567")
    assert p.saved["CD34567"]["colour"] == "WHITE"
    hass.config.country = "SE"
    p.saved["EF56789"] = {"name": "Naboens bil"}
    n = len(aioclient_mock.mock_calls)
    await p.lookup("EF56789")
    assert len(aioclient_mock.mock_calls) == n, "no lookup outside DK/NL/NO/GB: just the name"


async def test_rename_and_forget(hass, addon):
    entry = await setup(hass, plates=True)
    p = entry.runtime_data.plates
    p.saved[PLATE] = {"name": "Mors bil", "looked_up": True}
    await hass.services.async_call(DOMAIN, "rename_plate", {"plate": "ab 12 345", "name": "Mormors bil"}, blocking=True)
    assert p.saved[PLATE]["name"] == "Mormors bil"
    await hass.services.async_call(DOMAIN, "forget_plate", {"plate": PLATE}, blocking=True)
    assert p.saved == {}


async def test_options_check_the_plate_key(hass, addon, aioclient_mock):
    hass.config.country = "DK"
    entry = await setup(hass)
    aioclient_mock.get("https://v1.motorapi.dk/vehicles/ZZ99999", status=401)
    r = await hass.config_entries.options.async_init(entry.entry_id)
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"advanced": True})
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"plates": True, "motorapi_key": "wrong"})
    assert r["errors"] == {"base": "plate_key_failed"}
    aioclient_mock.clear_requests()
    aioclient_mock.get("https://v1.motorapi.dk/vehicles/ZZ99999", status=404)
    r = await hass.config_entries.options.async_configure(r["flow_id"], {"plates": True, "motorapi_key": "right"})
    await hass.async_block_till_done()
    assert entry.options["plates"] is True and entry.options["motorapi_key"] == "right"
    assert ("set_plates", {"enabled": True}) in addon.instances[-1].calls


async def test_off_by_default(hass, addon):
    calls = async_mock_service(hass, "notify", "mobile_app_phone")
    entry = await setup(hass, notify=["mobile_app_phone"])
    addon.instances[-1].push("visit", {"visit": car_visit()})
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done()
    assert not any("AB 12 345" in c.data.get("message", "") for c in calls)
    assert ("set_plates", {"enabled": False}) in addon.instances[-1].calls
    assert entry.runtime_data.plates.saved == {}


def test_unreadable_plate_with_its_colour_and_a_likely_saved_car():
    """0.15.0: a car whose plate couldn't be read: 'Bil, ukendt plade (hvid) – sandsynligvis Mors bil'."""
    from types import SimpleNamespace

    from custom_components.eufy_nest.plates import Plates
    from custom_components.eufy_nest.visits import text

    p = Plates.__new__(Plates)
    p.saved = {"AB12345": {"name": "Mors bil", "colour": "Hvid"}, "CD99999": {"name": "Fars bil", "colour": "Sort"}}
    p.entry = SimpleNamespace(options={"plates": True})
    v = {"id": "v1", "labels": ["car"], "kinds": ["motion"], "cameras": [{"name": "Indkørsel"}],
         "cars": [{"plate": None, "conf": 0, "colour": "white"}]}
    cars = p.cars_of(v)
    assert cars == [{"plate": None, "name": None, "colour": "white", "unreadable": True, "likely": "Mors bil"}]
    assert text("da", v, cars) == "Bil, ukendt plade (hvid) – sandsynligvis Mors bil ved Indkørsel"
    v["cars"][0]["colour"] = "red"
    assert text("en", v, p.cars_of(v)) == "Car, plate unknown (red) at Indkørsel", "no saved red car: no guess"


async def test_0160_the_apps_key_wins_and_a_working_key_looks_up_cars_without_make(hass, addon, aioclient_mock):
    """0.16.0: the key typed on the app's page (its settings) is used, tested first; then saved cars without a make are looked up."""
    from pytest_homeassistant_custom_component.common import MockConfigEntry

    from custom_components.eufy_nest.const import DOMAIN

    hass.config.country = "DK"
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN,
                            options={"addon_settings_adopted": True, "plates": True, "motorapi_key": "old"})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    a = addon.instances[-1]
    plates = entry.runtime_data.plates
    assert plates.key("motorapi_key") == "old"
    a.addon_settings = {**(a.addon_settings or {}), "motorapi_key": "from-app"}
    assert plates.key("motorapi_key") == "from-app", "the app's key wins"
    plates.saved["AB12345"] = {"name": "Testbil", "looked_up": True}
    aioclient_mock.get("https://v1.motorapi.dk/vehicles/ZZ99999", status=401)
    a.push("ui_action", {"event": "ui_action", "ref": "k1", "action": "test_plate_key", "args": {"key": "bad"}})
    await hass.async_block_till_done()
    assert ("ui_result", {"ref": "k1", "ok": True, "result": {"ok": False, "keyname": "motorapi_key"}, "error": None}) in a.calls
    aioclient_mock.clear_requests()
    aioclient_mock.get("https://v1.motorapi.dk/vehicles/ZZ99999", status=404)
    aioclient_mock.get("https://v1.motorapi.dk/vehicles/AB12345", json={"make": "Volkswagen", "model": "ID.3", "color": "Grå", "model_year": 2022})
    a.push("ui_action", {"event": "ui_action", "ref": "k2", "action": "test_plate_key", "args": {"key": "good"}})
    await hass.async_block_till_done()
    assert ("ui_result", {"ref": "k2", "ok": True, "result": {"ok": True, "keyname": "motorapi_key"}, "error": None}) in a.calls
    assert plates.saved["AB12345"].get("make") == "Volkswagen", "looked up at once with the new key"


async def test_0161_lookup_says_why(hass, addon, aioclient_mock):
    """'Slå op igen' said nothing: now ok / no_key / not_found / bad_key / no_answer / no_lookup_country."""
    from pytest_homeassistant_custom_component.common import MockConfigEntry

    from custom_components.eufy_nest.const import DOMAIN

    hass.config.country = "DK"
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN,
                            options={"addon_settings_adopted": True, "plates": True})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    p = entry.runtime_data.plates
    a = addon.instances[-1]
    p.saved["AB12345"] = {"name": "Testbil"}
    url = "https://v1.motorapi.dk/vehicles/AB12345"

    async def reason(status=None, json=None, exc=None):
        aioclient_mock.clear_requests()
        if exc:
            aioclient_mock.get(url, exc=exc)
        elif status is not None:
            aioclient_mock.get(url, status=status, json=json)
        await p.lookup("AB12345")
        return p.last_reason

    a.addon_settings = {**(a.addon_settings or {}), "motorapi_key": ""}
    assert await reason() == "no_key"
    a.addon_settings["motorapi_key"] = "k-from-the-page"
    assert await reason(404) == "not_found"
    assert await reason(200, []) == "not_found", "an empty list is no such plate"
    assert await reason(401) == "bad_key"
    assert await reason(500) == "no_answer"
    assert await reason(exc=TimeoutError()) == "no_answer"
    assert await reason(200, [{"make": "Tesla", "model": "Model 3", "color": "Hvid", "model_year": 2021}]) == "ok", "a list answer"
    assert p.saved["AB12345"]["make"] == "Tesla" and p.saved["AB12345"]["year"] == 2021
    # through the page's action: the reason and the car come back
    a.push("ui_action", {"event": "ui_action", "ref": "L1", "action": "lookup_plate", "args": {"plate": "AB12345"}})
    await hass.async_block_till_done()
    res = next(x for c, x in a.calls if c == "ui_result" and x["ref"] == "L1")
    assert res["result"]["reason"] == "ok" and res["result"]["make"] == "Tesla"
    hass.config.country = "FR"
    assert await reason() == "no_lookup_country"


async def test_0161_correct_a_misread_plate(hass, addon, aioclient_mock):
    """The reader took a C for a G: the saved car is kept under the right plate, the misread remembered, looked up again;
    another saved car with that plate is only merged when asked; a read equal to the alias counts as the car."""
    from pytest_homeassistant_custom_component.common import MockConfigEntry

    from custom_components.eufy_nest.const import DOMAIN

    hass.config.country = "DK"
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN,
                            options={"addon_settings_adopted": True, "plates": True, "motorapi_key": "k"})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    p = entry.runtime_data.plates
    p.saved = {"AB12G45": {"name": "Familiebilen", "first_seen": "2026-12-01T10:00:00", "last_seen": "2026-12-27T10:00:00", "make": "Wrong", "looked_up": True},
               "CD11111": {"name": "Mors bil", "first_seen": "2026-11-01T10:00:00"}}
    aioclient_mock.get("https://v1.motorapi.dk/vehicles/AB12C45", json={"make": "Tesla", "model": "Model 3", "color": "Hvid"})
    r = await p.correct("AB12G45", "ab 12 c45")
    assert r["ok"] and r["plate"] == "AB12C45" and r["reason"] == "ok" and r["make"] == "Tesla"
    car = p.saved["AB12C45"]
    assert "AB12G45" not in p.saved
    assert car["name"] == "Familiebilen" and car["first_seen"] == "2026-12-01T10:00:00" and car["last_seen"] == "2026-12-27T10:00:00"
    assert car["aliases"] == ["AB12G45"]
    assert p.resolve("AB12G45") == "AB12C45", "the same misread counts as this car"
    assert p.cars_of({"cars": [{"plate": "AB12G45", "conf": 0.9}]})[0]["name"] == "Familiebilen"
    r = await p.correct("AB12C45", "CD11111")
    assert r == {"ok": False, "conflict": True, "name": "Mors bil", "plate": "CD11111"}, "asked first"
    assert "AB12C45" in p.saved
    r = await p.correct("AB12C45", "CD11111", merge=True)
    assert r["merged"] and "AB12C45" not in p.saved
    assert set(p.saved["CD11111"]["aliases"]) == {"AB12G45", "AB12C45"}
    assert p.saved["CD11111"]["first_seen"] == "2026-11-01T10:00:00" and p.saved["CD11111"]["last_seen"] == "2026-12-27T10:00:00"
    # the service
    p.saved["EF22222"] = {"name": "Testbil"}
    aioclient_mock.get("https://v1.motorapi.dk/vehicles/EF22223", status=404)
    await hass.services.async_call(DOMAIN, "correct_plate", {"plate": "EF22222", "to": "EF22223"}, blocking=True)
    assert "EF22223" in p.saved and p.saved["EF22223"]["aliases"] == ["EF22222"]
    # aliases: at most 5
    for i in range(7):
        p.add_alias("CD11111", f"XX{i}0000")
    assert len(p.saved["CD11111"]["aliases"]) == 5


MOTORAPI_V1 = {  # the shape MotorAPI v1 documents (values made up; the VIN must never be kept)
    "registration_number": "AB12345", "status": "Registreret", "type": "Personbil", "first_registration": "2019-08-26+02:00",
    "vin": "WVWZZZ1KZAW000000", "own_weight": None, "cerb_weight": 1621, "total_weight": 2000, "seats": 5, "coupling": True, "doors": 5,
    "make": "KIA", "model": "Niro", "variant": "1.6 PHEV", "model_year": 2020, "color": "Grå", "chassis_type": "Stationcar",
    "engine_volume": 1580, "engine_power": 77.2, "fuel_type": "Benzin",
    "mot_info": {"type": "PeriodiskSyn", "date": "2023-08-09", "result": "Godkendt", "mileage": 60000, "next_inspection_date": "2025-08-09"},
}


async def test_0170_full_car_info_never_the_vin(hass, addon, aioclient_mock):
    from pytest_homeassistant_custom_component.common import MockConfigEntry

    from custom_components.eufy_nest.const import DOMAIN
    from custom_components.eufy_nest.plates import next_inspection

    hass.config.country = "DK"
    entry = MockConfigEntry(domain=DOMAIN, data={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, unique_id=DOMAIN,
                            options={"addon_settings_adopted": True, "plates": True, "motorapi_key": "k"})
    entry.add_to_hass(hass)
    aioclient_mock.get("https://v1.motorapi.dk/vehicles/AB12345", json=MOTORAPI_V1)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    p = entry.runtime_data.plates
    p.saved = {"AB12345": {"name": "Familiebilen", "make": "KIA", "looked_up": True}}  # (looked up before 0.17.0)
    assert await p.lookup_old() == 1, "an old car is looked up once more"
    car = p.saved["AB12345"]
    assert car["variant"] == "1.6 PHEV" and car["fuel_type"] == "Benzin" and car["power_kw"] == 77.2 and car["hp"] == 105
    assert car["first_registration"] == "2019-08-26" and car["body"] == "Stationcar" and car["doors"] == 5 and car["seats"] == 5
    assert car["own_weight"] == 1621 and car["total_weight"] == 2000 and car["coupling"] is True
    assert car["inspection_date"] == "2023-08-09" and car["inspection_result"] == "Godkendt" and car["inspection_mileage"] == 60000
    assert "vin" not in car and "WVWZZZ" not in str(p.saved), "never the VIN"
    assert car["lookup_v"] == 2
    assert await p.lookup_old() == 0, "only once"
    # the next inspection: given, or (DK) 4 years after first registration, then every 2
    assert next_inspection({"next_inspection": "2025-08-09"}, "DK") == "2025-08-09"
    assert next_inspection({"first_registration": "2019-08-26"}, "DK", today="2026-12-27") == "2027-08-26"
    assert next_inspection({"first_registration": "2024-03-01"}, "DK", today="2026-12-27") == "2028-03-01"
    assert next_inspection({"first_registration": "2019-08-26"}, "SE") is None
    # the page gets it, without the VIN
    calls = [x for c, x in addon.instances[-1].calls if c == "mirror"]
    from custom_components.eufy_nest import mirror

    await mirror(hass, entry)
    m = [x for c, x in addon.instances[-1].calls if c == "mirror"][-1]["data"]["cars"][0]
    assert m["variant"] == "1.6 PHEV" and "vin" not in m and m["next_inspection"] == "2025-08-09"
    assert calls is not None


def test_0190_fit_typed_plates_to_the_country():
    from custom_components.eufy_nest.plates import fit

    assert fit("ab 12 345", "DK") == "AB12345"
    assert fit("AB-12345", "DK") == "AB12345"
    assert fit("A812345", "DK") == "AB12345", "8 where a letter must be: B"
    assert fit("ABI2345", "DK") == "AB12345", "I where a digit must be: 1"
    assert fit("AB1234", "DK") is None
    assert fit("12-ABC-3", "NL") == "12ABC3"
    assert fit("x", "US") is None and fit("ABC 123", "US") == "ABC123"


async def test_0190_add_car_by_hand_saves_and_looks_up(hass, addon):
    from unittest.mock import AsyncMock, patch

    hass.config.country = "DK"
    entry = await setup(hass, plates=True)
    p = entry.runtime_data.plates
    found = AsyncMock(return_value={"make": "Tesla", "model": "Model 3", "colour": "Hvid"})
    with patch.dict("custom_components.eufy_nest.plates.LOOKUPS", {"DK": (found, "motorapi_key")}), patch.object(p, "key", return_value="k"):
        r = await hass.services.async_call("eufy_nest", "add_car", {"plate": "ab 12 345", "name": "Familiebilen"}, blocking=True, return_response=True)
    assert r["ok"] and r["plate"] == "AB12345" and r["reason"] == "ok" and r["make"] == "Tesla"
    assert p.saved["AB12345"]["name"] == "Familiebilen" and p.saved["AB12345"]["manual"]
    # from now on like any saved car
    assert p.cars_of({"cars": [{"plate": "AB12345"}]})[0]["name"] == "Familiebilen"
    assert (await p.add("nope", "X"))["error"] == "bad_plate"


async def test_0190_who_drove_the_car(hass, addon):
    entry = await setup(hass, plates=True)
    p = entry.runtime_data.plates
    p.saved["AB12345"] = {"name": "Familiebilen"}
    a = addon.instances[-1]
    v = {**visit(vid="20261228081200-1", cams=(CAM,)), "cars": [{"plate": "AB12345"}],
         "drove": {"plate": "AB12345", "names": ["Bo"], "maybe": False, "at": 1798445520000}}
    a.push("visit", {"visit": v})
    a.push("visit", {"visit": v})
    await hass.async_block_till_done()
    car = p.saved["AB12345"]
    assert len(car["drives"]) == 1 and car["last_driver"]["names"] == ["Bo"]
    st = hass.states.get("sensor.eufynest_last_driver")
    assert st.state == "Bo" and st.attributes["car"] == "Familiebilen" and st.attributes["probably"] is False
    assert "AB12345" not in str(st.attributes), "never the plate"
    # the name corrected on the visit ("Ikke Bo?" -> Al): the same drive changes, and the last driver with it
    a.push("visit", {"visit": {**v, "drove": {**v["drove"], "names": ["Al"]}}})
    await hass.async_block_till_done()
    assert len(car["drives"]) == 1 and car["drives"][0]["names"] == ["Al"] and car["last_driver"]["names"] == ["Al"]
