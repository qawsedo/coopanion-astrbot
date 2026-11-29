import asyncio
import sys
import tempfile
import unittest
from pathlib import Path


PLUGIN_ROOT = Path(__file__).parents[1] / "plugin"
sys.path.insert(0, str(PLUGIN_ROOT))

from astrbot_plugin_coopanion_memory_readonly.angel_readonly_service import (  # noqa: E402
    AngelMemoryReadService,
)


class FakeStore:
    def __init__(self, records):
        self.records = records

    def list_records(self, scope=None, *, all_scopes=False):
        return list(self.records)


class FakeTraceStore:
    def __init__(self, records):
        self.records = records

    async def read_before(self, limit=20, before_id=None):
        records = list(reversed(self.records))
        if before_id is not None:
            anchor = next((index for index, record in enumerate(records) if record["id"] == before_id), None)
            if anchor is None:
                raise ValueError("invalid_cursor")
            records = records[anchor + 1 :]
        return records[:limit]


class FakePathManager:
    def __init__(self, raw_dir, memory_dir):
        self.raw_dir = raw_dir
        self.memory_dir = memory_dir

    def get_raw_dir(self):
        return self.raw_dir

    def get_memory_center_dir(self):
        return self.memory_dir


class FakeContext:
    def __init__(self, records, raw_dir, memory_dir, traces):
        self.components = {
            "memory_store": FakeStore(records),
            "note_index": object(),
            "deepmind": type("DeepMind", (), {"trace_store": FakeTraceStore(traces)})(),
        }
        self.paths = FakePathManager(raw_dir, memory_dir)

    def get_component(self, name):
        return self.components[name]

    def get_path_manager(self):
        return self.paths

    def get_embedding_provider_id(self):
        return "embed-test"

    def get_llm_provider_id(self):
        return "llm-test"

    def has_providers(self):
        return True


class AngelMemoryReadonlyServiceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.raw_dir = self.root / "raw"
        self.raw_dir.mkdir()
        self.memory_dir = self.root / "memory"
        self.memory_dir.mkdir()
        (self.raw_dir / "note.md").write_text("# Note\nContent", encoding="utf-8")
        records = [
            {
                "id": index,
                "judgment": f"memory {index}",
                "reasoning": "detail",
                "tags": ["family"],
                "scope": "public",
                "created_at_us": index * 1_000_000,
                "state": {"strength": 3, "pinned": False},
            }
            for index in range(1, 6)
        ]
        traces = [{"id": f"trace-{index}", "timestamp": float(index)} for index in range(1, 26)]
        self.service = AngelMemoryReadService(FakeContext(records, self.raw_dir, self.memory_dir, traces))

    async def asyncTearDown(self):
        self.temp.cleanup()

    async def test_memory_pages_have_stable_cursors_and_include_full_text(self):
        first = await self.service.memories(limit=2, cursor=None)
        second = await self.service.memories(limit=2, cursor=first["nextCursor"])
        third = await self.service.memories(limit=2, cursor=second["nextCursor"])

        ids = [item["id"] for page in (first, second, third) for item in page["items"]]
        self.assertEqual(ids, [5, 4, 3, 2, 1])
        self.assertEqual(first["items"][0]["reasoning"], "detail")
        self.assertEqual(first["total"], 5)

    async def test_note_content_stays_inside_the_memory_note_directory(self):
        result = await self.service.note_file_content(path="note.md")
        self.assertEqual(result["content"], "# Note\nContent")

        with self.assertRaisesRegex(ValueError, "invalid_path"):
            await self.service.note_file_content(path="../outside.txt")

    async def test_trace_pages_cover_records_beyond_the_webui_twenty_record_limit(self):
        cursor = None
        ids = []
        while True:
            page = await self.service.traces(limit=7, cursor=cursor)
            ids.extend(item["id"] for item in page["items"])
            cursor = page["nextCursor"]
            if cursor is None:
                break

        self.assertEqual(len(ids), 25)
        self.assertEqual(len(set(ids)), 25)


if __name__ == "__main__":
    unittest.main()
