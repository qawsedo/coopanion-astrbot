import asyncio
import sys
import unittest
from pathlib import Path

from aiohttp.test_utils import TestClient, TestServer


PLUGIN_ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(PLUGIN_ROOT))

from astrbot_plugin_coopanion_memory_readonly.readonly_server import ReadonlyServer  # noqa: E402


class FakeMemoryService:
    def __init__(self):
        self.calls = []

    async def read(self, method, **params):
        self.calls.append((method, params))
        if method == "memories":
            return {"items": [], "nextCursor": None, "total": 0}
        return {"ok": True}


class ReadonlyApiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.memory = FakeMemoryService()
        self.server = ReadonlyServer("test-token", self.memory)
        self.client = TestClient(TestServer(self.server.create_app()))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()

    async def test_authorized_get_reads_memory_and_disables_caching(self):
        response = await self.client.get(
            "/v1/overview", headers={"Authorization": "Bearer test-token"}
        )

        self.assertEqual(response.status, 200)
        self.assertEqual(await response.json(), {"ok": True})
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(self.memory.calls, [("overview", {})])

    async def test_invalid_token_does_not_call_memory_service(self):
        response = await self.client.get(
            "/v1/overview", headers={"Authorization": "Bearer wrong"}
        )

        self.assertEqual(response.status, 401)
        self.assertEqual(self.memory.calls, [])

    async def test_post_is_rejected(self):
        response = await self.client.post(
            "/v1/overview", headers={"Authorization": "Bearer test-token"}
        )

        self.assertEqual(response.status, 405)

    async def test_unknown_route_is_not_forwarded(self):
        response = await self.client.get(
            "/v1/not-a-route", headers={"Authorization": "Bearer test-token"}
        )

        self.assertEqual(response.status, 404)
        self.assertEqual(self.memory.calls, [])

    async def test_page_size_and_cursor_are_validated_before_service_call(self):
        invalid_limit = await self.client.get(
            "/v1/memories?limit=101",
            headers={"Authorization": "Bearer test-token"},
        )
        invalid_cursor = await self.client.get(
            "/v1/memories?cursor=%%%",
            headers={"Authorization": "Bearer test-token"},
        )

        self.assertEqual(invalid_limit.status, 400)
        self.assertEqual(invalid_cursor.status, 400)
        self.assertEqual(self.memory.calls, [])

    async def test_valid_page_parameters_are_forwarded(self):
        response = await self.client.get(
            "/v1/memories?limit=25",
            headers={"Authorization": "Bearer test-token"},
        )

        self.assertEqual(response.status, 200)
        self.assertEqual(
            self.memory.calls,
            [("memories", {"limit": 25, "cursor": None, "keyword": "", "scope": ""})],
        )


if __name__ == "__main__":
    unittest.main()
