import sys
import types
import unittest
import base64
from pathlib import Path

PLUGIN_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PLUGIN_ROOT))


def install_astrbot_stubs():
    class AstrMessageEvent:
        def __init__(self, _message_str, message_obj, *_args, **_kwargs):
            self.message_obj = message_obj
            self._has_send_oper = False

        def cleanup_temporary_local_files(self):
            pass

    event = types.ModuleType("astrbot.api.event")
    event.AstrMessageEvent = AstrMessageEvent
    components = types.ModuleType("astrbot.api.message_components")
    components.Plain = lambda text: types.SimpleNamespace(type="Plain", text=text)
    components.Image = lambda file: types.SimpleNamespace(type="Image", file=file)
    components.Image = lambda file: types.SimpleNamespace(type="Image", file=file)
    platform = types.ModuleType("astrbot.api.platform")
    platform.AstrBotMessage = type("AstrBotMessage", (), {})
    platform.MessageMember = lambda *_args: None
    platform.MessageType = types.SimpleNamespace(FRIEND_MESSAGE="friend")
    platform.PlatformMetadata = lambda *_args, **_kwargs: None

    for name in ("astrbot", "astrbot.api", "astrbot.core"):
        sys.modules.setdefault(name, types.ModuleType(name))
    sys.modules["astrbot.api.event"] = event
    sys.modules["astrbot.api.message_components"] = components
    sys.modules["astrbot.api.platform"] = platform


install_astrbot_stubs()

from astrbot_plugin_desktop_bridge.bridge_event import DesktopBridgeEvent, add_bridge_context
from astrbot_plugin_desktop_bridge.bridge_requests import RequestRegistry


class BridgeEventTests(unittest.IsolatedAsyncioTestCase):
    async def test_assistant_chain_text_is_captured_as_the_desktop_reply(self):
        registry = RequestRegistry()
        record = registry.open("shared")
        event = DesktopBridgeEvent({"id": "event-1", "kind": "typed", "message": "hello"}, record, registry)
        chain = types.SimpleNamespace(type="assistant", chain=[
            types.SimpleNamespace(type="Plain", text="我在~"),
        ])

        await event.send(chain)
        registry.finish(record.request_id)

        self.assertEqual(registry.response(record.request_id)["reply"], "我在~")
        registry.close(record.request_id)

    async def test_input_image_descriptor_becomes_image_after_event_text(self):
        registry = RequestRegistry()
        image = b"\x89PNG\r\n\x1a\nimage"
        attachment_id = registry.store_upload("image/png", image)
        record = registry.open("shared")
        event = DesktopBridgeEvent({
            "id": "event-1", "kind": "typed", "message": "look",
            "attachments": [{"attachmentId": attachment_id, "mimeType": "image/png"}],
        }, record, registry)

        components = event.message_obj.message
        self.assertEqual([component.type for component in components], ["Plain", "Image"])
        self.assertEqual(components[0].text, "look")
        self.assertEqual(base64.b64decode(components[1].file.removeprefix("base64://")), image)
        registry.close(record.request_id)

    async def test_assistant_content_is_returned_in_chain_order(self):
        registry = RequestRegistry()
        record = registry.open("shared")
        event = DesktopBridgeEvent({"id": "event-1", "kind": "typed", "message": "hello"}, record, registry)
        image = b"\x89PNG\r\n\x1a\nimage"
        wave = b"RIFF\x04\x00\x00\x00WAVEaudio"
        image_ref = "base64://" + base64.b64encode(image).decode()
        wave_ref = "base64://" + base64.b64encode(wave).decode()
        chain = types.SimpleNamespace(type="assistant", chain=[
            types.SimpleNamespace(type="Plain", text="先看"),
            types.SimpleNamespace(type="Face", id=0),
            types.SimpleNamespace(type="Image", file=image_ref),
            types.SimpleNamespace(type="Record", file=wave_ref),
        ])

        await event.send(chain)
        registry.finish(record.request_id)

        blocks = registry.response(record.request_id)["blocks"]
        self.assertEqual([block["type"] for block in blocks], ["text", "text", "image", "audio"])
        self.assertEqual([block.get("text") for block in blocks[:2]], ["先看", "😮"])
        for block, media_type in zip(blocks[2:], ("image/png", "audio/wav")):
            stored = registry.get_media(block["attachmentId"])
            self.assertEqual(block["mimeType"], media_type)
            self.assertIsNotNone(stored)
        registry.close(record.request_id)

    async def test_llm_request_hook_adds_context_without_changing_event_text(self):
        registry = RequestRegistry()
        record = registry.open("shared", ["现在是 10:30"])
        event = DesktopBridgeEvent({"id": "event-1", "kind": "typed", "message": "你好"}, record, registry)
        request = types.SimpleNamespace(extra_user_content_parts=[])

        add_bridge_context(event, request)

        self.assertEqual(event.message_obj.message_str, "你好")
        self.assertEqual(request.extra_user_content_parts, [{"type": "text", "text": "[Desktop context]\n现在是 10:30"}])
        registry.close(record.request_id)


if __name__ == "__main__":
    unittest.main()
