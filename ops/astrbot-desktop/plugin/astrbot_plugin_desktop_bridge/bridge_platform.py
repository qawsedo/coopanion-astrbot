import asyncio

from astrbot.core.message.message_event_result import MessageChain

from astrbot.api.platform import Platform, PlatformMetadata
from astrbot.core.provider.entities import ProviderType

from .bridge_event import DesktopBridgeEvent
from .bridge_protocol import BridgeError


class DesktopBridgePlatform(Platform):
    def __init__(self, context, registry, provider_id=''):
        super().__init__({'id': 'desktop_bridge', 'type': 'desktop_bridge'}, context.get_event_queue())
        self.context = context
        self.registry = registry
        self.provider_id = provider_id
        self.stopped = asyncio.Event()

    def meta(self):
        return PlatformMetadata('desktop_bridge', 'Desktop pet bridge', 'desktop_bridge',
            support_streaming_message=False, support_proactive_message=False)

    async def run(self):
        await self.stopped.wait()

    async def terminate(self):
        self.stopped.set()

    async def provider_available(self):
        try:
            if self.provider_id:
                provider = await self.context.provider_manager.get_provider_by_id(self.provider_id)
                from astrbot.core.provider.provider import Provider
                return isinstance(provider, Provider)
            return await self.context.get_using_provider_async() is not None
        except (ValueError, KeyError):
            return False

    async def enqueue(self, record, event):
        if not await self.provider_available():
            raise BridgeError('not_configured', 503)
        message_event = DesktopBridgeEvent(event, record, self.registry)
        if self.provider_id:
            await self.context.provider_manager.set_provider(self.provider_id,
                ProviderType.CHAT_COMPLETION, umo=message_event.unified_msg_origin)
        await self.context.get_event_queue().put(message_event)

    async def send_by_session(self, session, message_chain):
        if not isinstance(message_chain, MessageChain):
            return None
        for component in message_chain.chain:
            kind = getattr(getattr(component, 'type', None), 'value', getattr(component, 'type', None))
            if kind in {'Image', 'Record'}:
                task = self.registry.append_media_to_session(session.session_id, component)
                if task is not False:
                    await task
        return None
