import sys
import base64

from astrbot.api.event import AstrMessageEvent
from astrbot.api.message_components import Image, Plain
from astrbot.api.platform import AstrBotMessage, MessageMember, MessageType, PlatformMetadata

from .bridge_media import capture_component
from .bridge_protocol import BridgeError

VISIBLE_CHAINS = {None, 'assistant', 'normal', 'plain', 'tool_direct_result'}


def add_bridge_context(event, request):
    if isinstance(event, DesktopBridgeEvent) and event.bridge_context:
        request.extra_user_content_parts.append({
            'type': 'text',
            'text': '[Desktop context]\n' + '\n'.join(event.bridge_context),
        })


class DesktopBridgeEvent(AstrMessageEvent):
    def __init__(self, event, record, registry):
        text = event['message']
        message = AstrBotMessage()
        message.type = MessageType.FRIEND_MESSAGE
        message.self_id = 'desktop_bridge'
        message.session_id = record.visitor_id
        message.message_id = record.request_id
        message.sender = MessageMember('desktop-pet', 'Desktop pet')
        components = [Plain(text)] if text else []
        for descriptor in event.get('attachments', []):
            attachment = registry.get_media(descriptor['attachmentId'])
            if attachment is None or attachment.mime_type != descriptor['mimeType'] or attachment.media_type != 'image':
                raise BridgeError('invalid_request', 400)
            encoded = base64.b64encode(attachment.content).decode('ascii')
            components.append(Image(file='base64://' + encoded))
        message.message = components
        message.message_str = text
        message.raw_message = None
        metadata = PlatformMetadata('desktop_bridge', 'Desktop pet bridge', 'desktop_bridge',
            support_streaming_message=False, support_proactive_message=False)
        super().__init__(text, message, metadata, record.visitor_id)
        self.registry = registry
        self.bridge_context = list(record.context)
        self.bridge_event = dict(event)
        self.is_wake = True
        self.is_at_or_wake_command = True

    async def send(self, message):
        if message is not None:
            if getattr(message, 'type', None) in VISIBLE_CHAINS:
                components = message.chain
            else:
                components = [component for component in message.chain
                    if getattr(getattr(component, 'type', None), 'value', getattr(component, 'type', None)) in {'Image', 'Record'}]
            for component in components:
                await capture_component(component, self.message_obj.message_id, self.registry)
        self._has_send_oper = True

    async def send_streaming(self, generator, use_fallback=False):
        async for chain in generator:
            await self.send(chain)

    def cleanup_temporary_local_files(self):
        # AstrBot 4.29.4 calls this at the end of the outer event execution scope.
        failed = sys.exc_info()[0] is not None
        try:
            super().cleanup_temporary_local_files()
        finally:
            if failed:
                self.registry.fail(self.message_obj.message_id, BridgeError('upstream_failed', 502))
            else:
                self.registry.finish(self.message_obj.message_id)
