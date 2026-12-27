"""0.14.2: after the add-on restarted (an update), the integration came back by itself - 0.14.1 stayed "no_addon": its
reader loop asked the add-on's state and then waited for an answer only it could read."""

import asyncio

import aiohttp
from aiohttp import web
import pytest

from custom_components.eufy_nest.client import AddonClient

pytestmark = [pytest.mark.enable_socket]


async def test_back_by_itself_after_the_addon_restarts(socket_enabled):
    sockets = []

    async def ws_handler(request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        sockets.append(ws)
        async for msg in ws:
            data = msg.json()
            if data.get("cmd") == "state":
                await ws.send_json({"id": data["id"], "ok": True, "result": {"devices": [], "stations": [], "version": f"v{len(sockets)}"}})
        return ws

    app = web.Application()
    app.router.add_get("/ws", ws_handler)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    async with aiohttp.ClientSession() as s:
        c = AddonClient(s, "127.0.0.1", port, "k" * 48)
        await c.connect()
        assert c.online and c.version == "v1"
        seen = []
        c.listen(lambda kind, data: seen.append((kind, data)))
        await sockets[0].close()  # the add-on goes away (updated) and comes back
        for _ in range(100):
            if ("online", {"online": True}) in seen:
                break
            await asyncio.sleep(0.05)
        assert ("online", {"online": False}) in seen
        assert ("online", {"online": True}) in seen, "back by itself, without reloading the entry"
        assert c.online and c.version == "v2", "the state taken again"
        await c.close()
    await runner.cleanup()
