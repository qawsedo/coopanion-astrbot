import asyncio
import sys
from types import ModuleType
import unittest
from unittest.mock import patch
from pathlib import Path


PLUGIN_ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(PLUGIN_ROOT))

from astrbot_plugin_coopanion_memory_readonly.memory_service import (  # noqa: E402
    AngelMemoryServiceProxy,
    MemoryUnavailable,
)
from astrbot_plugin_coopanion_memory_readonly.angel_readonly_service import (  # noqa: E402
    AngelMemoryReadService,
)


class FakeReadonlyService:
    async def overview(self):
        return {"memory_count": 2}

    async def memories(self, *, limit, cursor):
        return {"items": [{"id": "m1"}], "nextCursor": None, "total": 1}


class FakeMemoryStore:
    def list_records(self, scope=None, *, all_scopes=False):
        return []


class FakeAngelMemoryPlugin:
    def __init__(self, service):
        self.service = service

    def get_readonly_memory_service(self):
        return self.service


class FakeStarMetadata:
    def __init__(self, star_cls):
        self.star_cls = star_cls


class FakeContext:
    def __init__(self, plugin):
        self.plugin = plugin
        self.requested_ids = []

    def get_registered_star(self, plugin_id):
        self.requested_ids.append(plugin_id)
        return self.plugin


def profile_namespace():
    names = [
        "data",
        "data.plugins",
        "data.plugins.astrbot_plugin_angel_memory",
        "data.plugins.astrbot_plugin_angel_memory.llm_memory",
        "data.plugins.astrbot_plugin_angel_memory.llm_memory.utils",
    ]
    modules = {name: ModuleType(name) for name in names}
    for name, module in modules.items():
        module.__path__ = []
    utility = ModuleType(f"{names[-1]}.user_profile")
    utility.extract_profile_attribute_from_tags = lambda tags: None
    utility.extract_user_ids_from_tags = lambda tags: []
    utility.is_user_profile_tags = lambda tags, **kwargs: False
    modules[utility.__name__] = utility
    return modules


class MemoryServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_reads_only_through_the_registered_readonly_service(self):
        context = FakeContext(FakeStarMetadata(FakeAngelMemoryPlugin(FakeReadonlyService())))
        proxy = AngelMemoryServiceProxy(context)

        result = await proxy.read("memories", limit=20, cursor=None)

        self.assertEqual(context.requested_ids, ["astrbot_plugin_angel_memory"])
        self.assertEqual(result, {"items": [{"id": "m1"}], "nextCursor": None, "total": 1})

    async def test_reports_when_the_memory_plugin_is_not_registered(self):
        proxy = AngelMemoryServiceProxy(FakeContext(None))

        with self.assertRaisesRegex(MemoryUnavailable, "plugin_unavailable"):
            await proxy.read("overview")

    async def test_reports_when_the_public_service_is_not_ready(self):
        proxy = AngelMemoryServiceProxy(FakeContext(FakeStarMetadata(FakeAngelMemoryPlugin(None))))

        with self.assertRaisesRegex(MemoryUnavailable, "service_unavailable"):
            await proxy.read("overview")

    async def test_reports_when_the_registered_plugin_is_not_active(self):
        proxy = AngelMemoryServiceProxy(FakeContext(FakeStarMetadata(None)))

        with self.assertRaisesRegex(MemoryUnavailable, "service_unavailable"):
            await proxy.read("overview")

    async def test_rejects_methods_outside_the_readonly_contract(self):
        proxy = AngelMemoryServiceProxy(FakeContext(FakeStarMetadata(FakeAngelMemoryPlugin(FakeReadonlyService()))))

        with self.assertRaisesRegex(ValueError, "unsupported_read"):
            await proxy.read("delete_memory")

    async def test_profiles_import_helpers_from_astrbot_module_namespace(self):
        store = FakeMemoryStore()
        context = type("Context", (), {"get_component": lambda self, name: store})()
        self.assertIs(context.get_component("memory_store"), store)
        service = AngelMemoryReadService(context)
        with patch.dict(sys.modules, profile_namespace()):
            result = await service.profiles(limit=20, cursor=None)
        self.assertEqual(result["items"], [])

    async def test_profile_details_import_helpers_from_astrbot_module_namespace(self):
        store = FakeMemoryStore()
        context = type("Context", (), {"get_component": lambda self, name: store})()
        self.assertIs(context.get_component("memory_store"), store)
        service = AngelMemoryReadService(context)
        with patch.dict(sys.modules, profile_namespace()):
            result = await service.profile(profile_id="user-1")
        self.assertEqual(result, {"user_id": "user-1", "memories": []})


if __name__ == "__main__":
    unittest.main()
