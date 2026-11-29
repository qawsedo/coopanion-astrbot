from astrbot.api import logger
from astrbot.api.star import Context, Star, register

from .memory_service import AngelMemoryServiceProxy
from .readonly_server import ReadonlyServer


@register(
    "astrbot_plugin_coopanion_memory_readonly",
    "Coopanion contributors",
    "为 Coopanion 提供受专属令牌保护的只读记忆视图",
    "v0.1.0",
)
class CoopanionMemoryReadonlyPlugin(Star):
    def __init__(self, context: Context, config):
        super().__init__(context)
        self.config = config or {}
        self.server = None

    async def initialize(self):
        token = str(self.config.get("access_token", "") or "").strip()
        if not token:
            logger.warning("AstrBot 记忆只读接口未启动：请填写专用访问令牌")
            return

        self.server = ReadonlyServer(token, AngelMemoryServiceProxy(self.context))
        await self.server.start()
        logger.info("AstrBot 记忆只读接口已启动，监听容器端口 6200")

    async def terminate(self):
        if self.server is not None:
            await self.server.stop()
            self.server = None
