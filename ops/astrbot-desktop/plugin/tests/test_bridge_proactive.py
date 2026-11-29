import asyncio
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

PLUGIN_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PLUGIN_ROOT))

from astrbot_plugin_desktop_bridge.bridge_proactive import ProactiveQueue, encode_message_chain
from astrbot_plugin_desktop_bridge.bridge_protocol import BridgeError
from astrbot_plugin_desktop_bridge.bridge_requests import RequestRegistry


class ProactiveQueueTests(unittest.IsolatedAsyncioTestCase):
    async def test_each_online_client_receives_and_acknowledges_the_message_independently(self):
        now = [100.0]
        queue = ProactiveQueue(clock=lambda: now[0])
        queue.register_client("shared", "desktop-a")
        queue.register_client("shared", "desktop-b")

        message_id = queue.enqueue("shared", [{"type": "text", "text": "hello"}])

        first = await queue.poll("shared", "desktop-a", wait_seconds=0)
        self.assertEqual(first, {"id": message_id, "blocks": [{"type": "text", "text": "hello"}]})
        self.assertTrue(queue.ack("shared", "desktop-a", message_id))
        self.assertIsNone(await queue.poll("shared", "desktop-a", wait_seconds=0))
        self.assertEqual((await queue.poll("shared", "desktop-b", wait_seconds=0))["id"], message_id)

    async def test_queue_drops_expired_messages(self):
        now = [100.0]
        queue = ProactiveQueue(clock=lambda: now[0], message_ttl=5)
        queue.register_client("shared", "desktop-a")
        queue.enqueue("shared", [{"type": "text", "text": "hello"}])

        now[0] += 5

        self.assertIsNone(await queue.poll("shared", "desktop-a", wait_seconds=0))

    async def test_queue_rejects_a_message_when_the_session_capacity_is_full(self):
        queue = ProactiveQueue(clock=lambda: 100.0, max_messages=1)
        queue.register_client("shared", "desktop-a")
        queue.enqueue("shared", [{"type": "text", "text": "first"}])

        with self.assertRaises(BridgeError) as error:
            queue.enqueue("shared", [{"type": "text", "text": "second"}])

        self.assertEqual(error.exception.code, "proactive_queue_full")

    async def test_queue_does_not_assign_messages_to_clients_whose_lease_expired(self):
        now = [100.0]
        queue = ProactiveQueue(clock=lambda: now[0], client_lease=5)
        queue.register_client("shared", "desktop-a")
        now[0] += 5

        with self.assertRaises(BridgeError) as error:
            queue.enqueue("shared", [{"type": "text", "text": "hello"}])

        self.assertEqual(error.exception.code, "no_online_clients")

    async def test_shutdown_ends_a_poll_that_is_waiting_for_a_message(self):
        queue = ProactiveQueue(clock=lambda: 100.0)
        poll = asyncio.create_task(queue.poll("shared", "desktop-a", wait_seconds=5))
        await asyncio.sleep(0)

        queue.shutdown()

        with self.assertRaises(BridgeError) as error:
            await asyncio.wait_for(poll, timeout=0.1)
        self.assertEqual(error.exception.code, "unavailable")


class ProactiveMediaTests(unittest.TestCase):
    def test_proactive_media_uses_the_existing_authenticated_media_registry(self):
        registry = RequestRegistry()
        content = b"\x89PNG\r\n\x1a\nproactive-image"

        attachment_id = registry.store_proactive_media("image", "image/png", content)

        stored = registry.get_media(attachment_id)
        self.assertEqual(stored.media_type, "image")
        self.assertEqual(stored.mime_type, "image/png")
        self.assertEqual(stored.content, content)

    def test_proactive_media_rejects_bytes_that_do_not_match_the_mime_type(self):
        registry = RequestRegistry()

        with self.assertRaises(BridgeError) as error:
            registry.store_proactive_media("image", "image/png", b"not a png")

        self.assertEqual(error.exception.code, "invalid_media")

    def test_message_chain_keeps_text_emoji_image_and_record_in_order(self):
        registry = RequestRegistry()
        image = b"\x89PNG\r\n\x1a\nimage"
        audio = b"ID3audio"
        chain = SimpleNamespace(chain=[
            SimpleNamespace(type="Plain", text="before"),
            SimpleNamespace(type="Face", id=6),
            SimpleNamespace(type="Image", file="base64://" + __import__("base64").b64encode(image).decode("ascii")),
            SimpleNamespace(type="Plain", text="after"),
            SimpleNamespace(type="Record", file="base64://" + __import__("base64").b64encode(audio).decode("ascii")),
        ])

        blocks = asyncio.run(encode_message_chain(chain, registry))

        self.assertEqual([block["type"] for block in blocks], ["text", "text", "image", "text", "audio"])
        self.assertEqual([blocks[0]["text"], blocks[1]["text"], blocks[3]["text"]], ["before", "😊", "after"])
        self.assertEqual(registry.get_media(blocks[2]["attachmentId"]).content, image)
        self.assertEqual(registry.get_media(blocks[4]["attachmentId"]).content, audio)


if __name__ == "__main__":
    unittest.main()
