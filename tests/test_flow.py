"""Setting up: found by the add-on, typed in, and Eufy's code asked in a form."""

from homeassistant import config_entries
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers.service_info.hassio import HassioServiceInfo

from custom_components.eufy_nest.const import DOMAIN

INFO = HassioServiceInfo(config={"host": "127.0.0.1", "port": 8765, "token": "k" * 48}, name="EufyNest", slug="eufy_nest", uuid="1")


async def test_found_by_the_addon(hass, addon):
    r = await hass.config_entries.flow.async_init(DOMAIN, context={"source": config_entries.SOURCE_HASSIO}, data=INFO)
    assert r["step_id"] == "confirm"
    r = await hass.config_entries.flow.async_configure(r["flow_id"], {})
    assert r["type"] is FlowResultType.CREATE_ENTRY
    assert r["data"] == {"host": "127.0.0.1", "port": 8765, "token": "k" * 48}


async def test_eufy_asks_for_its_code(hass, addon):
    addon.auth = {"type": "tfa"}
    r = await hass.config_entries.flow.async_init(DOMAIN, context={"source": config_entries.SOURCE_HASSIO}, data=INFO)
    r = await hass.config_entries.flow.async_configure(r["flow_id"], {})
    assert r["step_id"] == "tfa"
    r = await hass.config_entries.flow.async_configure(r["flow_id"], {"code": "123456"})
    assert r["type"] is FlowResultType.CREATE_ENTRY
    assert any(("login", {"code": "123456"}) in a.calls for a in addon.instances)


async def test_captcha_shows_the_picture(hass, addon):
    addon.auth = {"type": "captcha", "image": "data:image/png;base64,AAAA"}
    r = await hass.config_entries.flow.async_init(DOMAIN, context={"source": config_entries.SOURCE_HASSIO}, data=INFO)
    r = await hass.config_entries.flow.async_configure(r["flow_id"], {})
    assert r["step_id"] == "captcha"
    assert "data:image/png;base64,AAAA" in r["description_placeholders"]["image"]


async def test_typed_in_and_not_answering(hass, addon):
    addon.fail = True
    r = await hass.config_entries.flow.async_init(DOMAIN, context={"source": config_entries.SOURCE_USER})
    r = await hass.config_entries.flow.async_configure(r["flow_id"], {"host": "10.0.0.2", "port": 8765, "token": "x"})
    assert r["errors"] == {"base": "cannot_connect"}
