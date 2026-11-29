import asyncio
from dataclasses import replace
import sys
import unittest
from pathlib import Path

from aiohttp import ClientSession

PLUGIN_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PLUGIN_ROOT))

from astrbot_plugin_desktop_bridge.bridge_protocol import BridgeConfig, PROTOCOL_VERSION
from astrbot_plugin_desktop_bridge.bridge_requests import RequestRegistry
from astrbot_plugin_desktop_bridge.bridge_server import BridgeServer


class FakeBackend:
    def __init__(self):
        self.registry = RequestRegistry()
        self.calls = []
        self.first_started = asyncio.Event()
        self.release_first = asyncio.Event()

    async def provider_available(self):
        return True

    async def enqueue(self, record, message):
        self.calls.append((message["message"], record.visitor_id, record.context))
        if message["message"] == "first":
            self.first_started.set()
        asyncio.create_task(self.reply(record.request_id, message["message"]))

    async def reply(self, request_id, message):
        if message == "first":
            await self.release_first.wait()
        self.registry.append(request_id, f"reply:{message}")
        self.registry.finish(request_id)


class BridgeServerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.session_id = "550e8400-e29b-41d4-a716-446655440000"
        self.token = "b" * 40
        self.backend = FakeBackend()
        self.server = BridgeServer(
            BridgeConfig("127.0.0.1", 0, self.token, self.session_id),
            self.backend,
            proactive_timeout=0.05,
        )
        await self.server.start(port=0)
        self.base_url = f"http://127.0.0.1:{self.server.port}"
        self.client = ClientSession()

    async def asyncTearDown(self):
        self.backend.release_first.set()
        await self.client.close()
        await self.server.stop()

    async def post_chat(self, message):
        return await self.client.post(
            f"{self.base_url}/v1/chat",
            json={"events": [{"id": "event-1", "kind": "typed", "message": message}], "context": []},
            headers={"Authorization": f"Bearer {self.token}"},
        )

    async def upload_media(self, content, mime_type="image/png", *, token=None):
        headers = {"Content-Type": mime_type}
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"
        return await self.client.post(
            f"{self.base_url}/v1/media",
            data=content,
            headers=headers,
        )

    async def test_media_upload_returns_id_and_read_returns_identical_bytes(self):
        content = b"\x89PNG\r\n\x1a\n" + b"payload"
        uploaded = await self.upload_media(content, token=self.token)
        self.assertEqual(uploaded.status, 201)
        descriptor = await uploaded.json()
        self.assertEqual(descriptor["mimeType"], "image/png")
        self.assertEqual(descriptor["size"], len(content))
        self.assertTrue(descriptor["attachmentId"])

        downloaded = await self.client.get(
            f"{self.base_url}/v1/media/{descriptor['attachmentId']}",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(downloaded.status, 200)
        self.assertEqual(downloaded.headers["Content-Type"], "image/png")
        self.assertEqual(await downloaded.read(), content)

    async def test_media_upload_accepts_audio_and_preserves_its_mime_type(self):
        content = b"RIFF\x04\x00\x00\x00WAVEaudio"
        uploaded = await self.upload_media(content, "audio/wav", token=self.token)
        self.assertEqual(uploaded.status, 201)
        descriptor = await uploaded.json()
        self.assertEqual(descriptor["mimeType"], "audio/wav")

        downloaded = await self.client.get(
            f"{self.base_url}/v1/media/{descriptor['attachmentId']}",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(downloaded.headers["Content-Type"], "audio/wav")
        self.assertEqual(await downloaded.read(), content)

    async def test_media_upload_and_read_require_bridge_token(self):
        content = b"\x89PNG\r\n\x1a\n" + b"payload"
        self.assertEqual((await self.upload_media(content)).status, 401)

        uploaded = await self.upload_media(content, token=self.token)
        self.assertEqual(uploaded.status, 201)
        descriptor = await uploaded.json()
        downloaded = await self.client.get(
            f"{self.base_url}/v1/media/{descriptor['attachmentId']}"
        )
        self.assertEqual(downloaded.status, 401)

    async def test_chat_body_retains_the_text_request_size_limit(self):
        body = b'{"events":[{"id":"e","kind":"typed","message":"x"}],"context":[]}' + b" " * 65536
        response = await self.client.post(
            f"{self.base_url}/v1/chat",
            data=body,
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"},
        )
        self.assertEqual(response.status, 413)

    async def test_media_upload_rejects_mime_signature_mismatch(self):
        response = await self.upload_media(
            b"\x89PNG\r\n\x1a\nnot-a-jpeg", "image/jpeg", token=self.token
        )
        self.assertEqual(response.status, 415)

    async def test_media_upload_obeys_aggregate_limit(self):
        self.backend.registry = RequestRegistry(max_media_bytes=12)
        self.server.registry = self.backend.registry
        content = b"\x89PNG\r\n\x1a\n123"
        first = await self.upload_media(content, token=self.token)
        second = await self.upload_media(content, token=self.token)
        self.assertEqual(first.status, 201)
        self.assertEqual(second.status, 413)

    async def test_media_upload_obeys_per_image_limit(self):
        self.backend.registry = RequestRegistry(max_image_bytes=10)
        self.server.registry = self.backend.registry
        response = await self.upload_media(
            b"\x89PNG\r\n\x1a\n123", token=self.token
        )
        self.assertEqual(response.status, 413)

    async def test_media_read_returns_not_found_after_expiry(self):
        now = [100.0]
        self.backend.registry = RequestRegistry(clock=lambda: now[0], media_ttl=5)
        self.server.registry = self.backend.registry
        uploaded = await self.upload_media(
            b"\x89PNG\r\n\x1a\n123", token=self.token
        )
        self.assertEqual(uploaded.status, 201)
        descriptor = await uploaded.json()
        now[0] += 5
        response = await self.client.get(
            f"{self.base_url}/v1/media/{descriptor['attachmentId']}",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(response.status, 404)

    async def test_desktop_messages_share_one_session_and_serialize_replies(self):
        first = asyncio.create_task(self.post_chat("first"))
        started = asyncio.create_task(self.backend.first_started.wait())
        done, _ = await asyncio.wait({first, started}, timeout=1, return_when=asyncio.FIRST_COMPLETED)
        if first in done:
            response = await first
            self.assertEqual(response.status, 200)
            return
        self.assertIn(started, done)
        second = asyncio.create_task(self.post_chat("second"))
        await asyncio.sleep(0.02)

        self.assertEqual(self.backend.calls, [("first", self.session_id, [])])

        self.backend.release_first.set()
        first_response, second_response = await asyncio.gather(first, second)

        self.assertEqual((await first_response.json())["replies"], [{
            "id": "event-1", "blocks": [{"type": "text", "text": "reply:first"}],
        }])
        self.assertEqual((await second_response.json())["replies"], [{
            "id": "event-1", "blocks": [{"type": "text", "text": "reply:second"}],
        }])
        self.assertEqual(self.backend.calls, [
            ("first", self.session_id, []),
            ("second", self.session_id, []),
        ])

    async def test_multiple_events_share_context_and_run_in_order(self):
        response = await self.client.post(
            f"{self.base_url}/v1/chat",
            json={"events": [
                {"id": "event-1", "kind": "typed", "message": "alpha"},
                {"id": "event-2", "kind": "touch", "message": "patted", "count": 3},
            ], "context": ["now 10:30"]},
            headers={"Authorization": f"Bearer {self.token}"},
        )

        self.assertEqual((await response.json())["replies"], [
            {"id": "event-1", "blocks": [{"type": "text", "text": "reply:alpha"}]},
            {"id": "event-2", "blocks": [{"type": "text", "text": "reply:patted"}]},
        ])
        self.assertEqual(self.backend.calls, [
            ("alpha", self.session_id, ["now 10:30"]),
            ("patted", self.session_id, ["now 10:30"]),
        ])

    async def test_health_and_chat_require_the_dedicated_token(self):
        response = await self.client.get(f"{self.base_url}/v1/health")
        self.assertEqual(response.status, 401)

        response = await self.client.get(
            f"{self.base_url}/v1/health",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(response.status, 200)
        self.assertEqual((await response.json())["protocolVersion"], PROTOCOL_VERSION)

    async def test_proactive_poll_delivers_to_each_online_client_until_each_acknowledges(self):
        self.server.config = replace(self.server.config, enable_proactive_messages=True)
        queue = self.server.registry.proactive
        client_a = "550e8400-e29b-41d4-a716-446655440001"
        client_b = "550e8400-e29b-41d4-a716-446655440002"
        queue.register_client(self.session_id, client_a)
        queue.register_client(self.session_id, client_b)
        message_id = queue.enqueue(self.session_id, [{"type": "text", "text": "hello"}])
        headers = {"Authorization": f"Bearer {self.token}"}

        poll_a = await self.client.get(
            f"{self.base_url}/v1/proactive/poll?client_id={client_a}", headers=headers,
        )
        self.assertEqual(poll_a.status, 200)
        self.assertEqual((await poll_a.json())["message"], {
            "id": message_id, "blocks": [{"type": "text", "text": "hello"}],
        })
        ack_a = await self.client.post(
            f"{self.base_url}/v1/proactive/ack",
            json={"client_id": client_a, "message_id": message_id}, headers=headers,
        )
        self.assertEqual(ack_a.status, 200)
        self.assertTrue((await ack_a.json())["acknowledged"])

        poll_b = await self.client.get(
            f"{self.base_url}/v1/proactive/poll?client_id={client_b}", headers=headers,
        )
        self.assertEqual((await poll_b.json())["message"]["id"], message_id)
        ack_b = await self.client.post(
            f"{self.base_url}/v1/proactive/ack",
            json={"client_id": client_b, "message_id": message_id}, headers=headers,
        )
        self.assertTrue((await ack_b.json())["acknowledged"])

        empty = await self.client.get(
            f"{self.base_url}/v1/proactive/poll?client_id={client_a}", headers=headers,
        )
        self.assertEqual((await empty.json())["message"], None)

    async def test_proactive_routes_reject_requests_without_the_bridge_token(self):
        client_id = "550e8400-e29b-41d4-a716-446655440001"
        poll = await self.client.get(f"{self.base_url}/v1/proactive/poll?client_id={client_id}")
        ack = await self.client.post(
            f"{self.base_url}/v1/proactive/ack",
            json={"client_id": client_id, "message_id": "message"},
        )

        self.assertEqual(poll.status, 401)
        self.assertEqual(ack.status, 401)

    async def test_proactive_poll_rejects_requests_while_disabled(self):
        client_id = "550e8400-e29b-41d4-a716-446655440001"
        response = await self.client.get(
            f"{self.base_url}/v1/proactive/poll?client_id={client_id}",
            headers={"Authorization": f"Bearer {self.token}"},
        )

        self.assertEqual(response.status, 409)
        self.assertEqual((await response.json())["error"]["code"], "proactive_disabled")

    async def test_proactive_poll_rejects_a_noncanonical_client_id(self):
        self.server.config = replace(self.server.config, enable_proactive_messages=True)
        response = await self.client.get(
            f"{self.base_url}/v1/proactive/poll?client_id=desktop-a",
            headers={"Authorization": f"Bearer {self.token}"},
        )

        self.assertEqual(response.status, 400)
        self.assertEqual((await response.json())["error"]["code"], "invalid_request")

    async def test_queue_limit_returns_busy_and_does_not_dispatch_overflow(self):
        first = asyncio.create_task(self.post_chat("first"))
        await asyncio.wait_for(self.backend.first_started.wait(), timeout=1)
        queued = [asyncio.create_task(self.post_chat(f"queued-{index}")) for index in range(7)]
        async with asyncio.timeout(1):
            while self.server.pending < 8:
                await asyncio.sleep(0)

        overflow = await self.post_chat("overflow")
        self.assertEqual(overflow.status, 429)
        self.assertEqual(len(self.backend.calls), 1)

        self.backend.release_first.set()
        responses = await asyncio.gather(first, *queued)
        self.assertTrue(all(response.status == 200 for response in responses))
        self.assertNotIn(("overflow", self.session_id, []), self.backend.calls)

    async def test_request_that_expires_in_queue_is_not_sent_to_astrbot(self):
        self.server.timeout = 1
        first = asyncio.create_task(self.post_chat("first"))
        await asyncio.wait_for(self.backend.first_started.wait(), timeout=1)

        self.server.timeout = 0.02
        expired = await self.post_chat("expired")
        self.server.timeout = 1

        self.assertEqual(expired.status, 504)
        self.assertEqual(self.backend.calls, [("first", self.session_id, [])])
        self.backend.release_first.set()
        self.assertEqual((await first).status, 200)


if __name__ == "__main__":
    unittest.main()
