"""The integration's own client against the add-on's real API (with a fake Eufy client behind it)."""

import asyncio
from pathlib import Path
import shutil

import aiohttp
import pytest

from custom_components.eufy_nest.client import AddonClient, AddonError

APP = Path(__file__).parents[1] / "eufy_nest" / "app"
pytestmark = [pytest.mark.enable_socket, pytest.mark.skipif(not shutil.which("node") or not (APP / "node_modules").exists(), reason="node and the add-on's packages")]


@pytest.fixture
async def addon_proc(socket_enabled):
    proc = await asyncio.create_subprocess_exec("node", str(APP / "test" / "serve-fake.js"), "k" * 48,
                                                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
    port = int((await asyncio.wait_for(proc.stdout.readline(), 15)).decode())
    yield proc, port
    proc.stdin.close()
    try:
        await asyncio.wait_for(proc.wait(), 5)
    except TimeoutError:
        proc.kill()


async def test_state_events_and_pictures(addon_proc):
    proc, port = addon_proc
    async with aiohttp.ClientSession() as s:
        c = AddonClient(s, "127.0.0.1", port, "k" * 48)
        await c.connect()
        assert {d["model"] for d in c.devices.values()} == {"T8173", "T8224"}
        assert next(iter(c.stations.values()))["guardMode"] == 1
        seen = []
        c.listen(lambda kind, data: seen.append((kind, data)))
        proc.stdin.write(b"motion\n")
        proc.stdin.write(b"aged\n")
        await proc.stdin.drain()
        for _ in range(50):
            if any(k == "health" and d["health"]["state"] in ("recovering", "ok") for k, d in seen) and any(k == "event" for k, _ in seen):
                break
            await asyncio.sleep(0.05)
        assert any(k == "event" and d["kind"] == "motion" and d["state"] for k, d in seen)
        assert any(k == "health" for k, _ in seen), "the 'aged out' warning reached the watchdog and Home Assistant"
        assert any(k == "visit" for k, _ in seen), "the motion made a visit"
        vid = next(iter(c.visits))
        assert c.visits[vid]["cameras"][0]["name"] == "Garden"
        pic = await c.fetch("visit", vid)
        assert pic.status == 200, "the visit kept its picture"
        pic.release()
        pic = await c.snapshot("T8173P0000000002")
        assert pic and pic[:2] == b"\xff\xd8"
        await c.close()


async def test_wrong_key_is_refused(addon_proc):
    _proc, port = addon_proc
    async with aiohttp.ClientSession() as s:
        with pytest.raises(AddonError):
            await AddonClient(s, "127.0.0.1", port, "wrong").connect()
