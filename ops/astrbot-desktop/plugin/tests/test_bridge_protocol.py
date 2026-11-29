import sys
import unittest
from pathlib import Path

PLUGIN_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PLUGIN_ROOT))

from astrbot_plugin_desktop_bridge.bridge_protocol import BridgeError, validate_chat_payload, validate_config


class BridgeProtocolTests(unittest.TestCase):
    def test_chat_request_uses_plugin_identity_instead_of_client_identity(self):
        self.assertEqual(validate_chat_payload({
            "events": [{"id": "event-1", "kind": "typed", "message": "hello"}],
            "context": [],
        }), ([{"id": "event-1", "kind": "typed", "message": "hello"}], []))

    def test_chat_request_rejects_duplicate_ids_and_unknown_fields(self):
        event = {"id": "event-1", "kind": "typed", "message": "hello"}
        with self.assertRaises(BridgeError):
            validate_chat_payload({"events": [event, event], "context": []})
        with self.assertRaises(BridgeError):
            validate_chat_payload({"events": [event], "context": [], "message": "legacy"})

    def test_chat_request_accepts_image_descriptors_on_typed_events(self):
        event = {
            "id": "event-1",
            "kind": "typed",
            "message": "look",
            "attachments": [{"attachmentId": "a" * 32, "mimeType": "image/png", "name": "cat.png"}],
        }
        self.assertEqual(validate_chat_payload({"events": [event], "context": []})[0], [event])

    def test_chat_request_rejects_non_image_or_malformed_attachment_descriptors(self):
        for attachment in (
            {"attachmentId": "a" * 32, "mimeType": "audio/wav"},
            {"attachmentId": "short", "mimeType": "image/png"},
            {"attachmentId": "a" * 32, "mimeType": "image/png", "extra": True},
        ):
            with self.subTest(attachment=attachment), self.assertRaises(BridgeError):
                validate_chat_payload({"events": [{
                    "id": "event-1", "kind": "typed", "message": "look", "attachments": [attachment],
                }], "context": []})

    def test_config_requires_and_retains_shared_session_uuid(self):
        config = validate_config({
            "access_token": "a" * 40,
            "host": "0.0.0.0",
            "port": 6198,
            "shared_session_id": "550e8400-e29b-41d4-a716-446655440000",
        })
        self.assertEqual(config.shared_session_id, "550e8400-e29b-41d4-a716-446655440000")

    def test_config_rejects_invalid_shared_session_uuid(self):
        with self.assertRaises(ValueError):
            validate_config({
                "access_token": "a" * 40,
                "host": "0.0.0.0",
                "port": 6198,
                "shared_session_id": "desktop",
            })

    def test_proactive_messages_default_off_and_can_be_enabled(self):
        base = {
            "access_token": "a" * 40,
            "host": "0.0.0.0",
            "port": 6198,
            "shared_session_id": "550e8400-e29b-41d4-a716-446655440000",
        }

        self.assertFalse(validate_config(base).enable_proactive_messages)
        self.assertTrue(validate_config({**base, "enable_proactive_messages": True}).enable_proactive_messages)


if __name__ == "__main__":
    unittest.main()
