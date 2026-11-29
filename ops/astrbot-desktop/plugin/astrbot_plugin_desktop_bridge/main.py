from astrbot.api.star import Context, Star
from astrbot.api.event.filter import on_llm_request

from .bridge_platform import DesktopBridgePlatform
from .bridge_event import add_bridge_context
from .bridge_protocol import validate_config
from .bridge_requests import RequestRegistry
from .bridge_server import BridgeServer


class DesktopBridgePlugin(Star):
    def __init__(self, context: Context, config):
        super().__init__(context)
        self.config = config
        self.server = None
        self.platform = None

    @on_llm_request()
    async def on_bridge_llm_request(self, event, request):
        add_bridge_context(event, request)

    async def initialize(self):
        if self.config.get('access_token', '') == '':
            self.logger.warning('桌面桥接监听器未启动；请设置专用访问令牌后重新加载插件')
            return
        config = validate_config(self.config)
        if any(p.meta().id == 'desktop_bridge' for p in self.context.platform_manager.platform_insts):
            raise ValueError('桌面桥接平台已在运行')
        registry = RequestRegistry()
        self.platform = DesktopBridgePlatform(
            self.context, registry, config.provider_id, config.enable_proactive_messages,
        )
        self.context.platform_manager.platform_insts.append(self.platform)
        self.server = BridgeServer(config, self.platform)
        try:
            await self.server.start()
        except BaseException:
            await self.terminate()
            raise RuntimeError('桌面桥接监听器启动失败，请检查监听地址和端口') from None

    async def terminate(self):
        if self.server is not None:
            await self.server.stop()
            self.server = None
        if self.platform is not None:
            await self.platform.terminate()
            instances = self.context.platform_manager.platform_insts
            if self.platform in instances:
                instances.remove(self.platform)
            self.platform = None
