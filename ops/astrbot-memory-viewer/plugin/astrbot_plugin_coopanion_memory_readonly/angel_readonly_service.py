import asyncio
import base64
import json
import os
from pathlib import Path


class MemoryServiceUnavailable(RuntimeError):
    code = "service_unavailable"


class AngelMemoryReadService:
    """Read-only view over the components owned by Angel Memory."""

    def __init__(self, plugin_context):
        self.plugin_context = plugin_context

    def _component(self, name):
        try:
            component = self.plugin_context.get_component(name)
        except Exception:
            component = None
        if component is None:
            raise MemoryServiceUnavailable()
        return component

    async def _records(self):
        store = self._component("memory_store")
        return await asyncio.to_thread(store.list_records, None, all_scopes=True)

    @staticmethod
    def _tags(record):
        tags = record.get("tags") or []
        if isinstance(tags, str):
            tags = tags.split(",")
        return [str(tag).strip() for tag in tags if str(tag).strip()]

    @staticmethod
    def _seconds(value):
        try:
            number = float(value or 0)
        except (TypeError, ValueError):
            return 0.0
        return number / 1_000_000 if number > 1e11 else max(0.0, number)

    @classmethod
    def _memory_item(cls, record):
        state = record.get("state") or {}
        created = record.get("created_at_us", record.get("created_at", 0))
        updated = record.get("updated_at_us", record.get("updated_at", created))
        return {
            "id": record.get("id"),
            "memory_type": str(record.get("memory_type") or "知识记忆"),
            "judgment": str(record.get("judgment") or ""),
            "reasoning": str(record.get("reasoning") or ""),
            "strength": int(state.get("strength", 1)),
            "is_active": bool(state.get("pinned", False)),
            "memory_scope": str(record.get("scope") or "public"),
            "created_at": cls._seconds(created),
            "updated_at": cls._seconds(updated),
            "tags": cls._tags(record),
        }

    @staticmethod
    def _encode_cursor(key):
        payload = json.dumps(key, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        return base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")

    @staticmethod
    def _decode_cursor(cursor):
        if cursor is None:
            return None
        if not isinstance(cursor, str) or len(cursor) > 2048:
            raise ValueError("invalid_cursor")
        try:
            raw = base64.b64decode(cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True)
            value = json.loads(raw.decode("utf-8"))
        except Exception:
            raise ValueError("invalid_cursor") from None
        if not isinstance(value, list):
            raise ValueError("invalid_cursor")
        return tuple(value)

    @classmethod
    def _page(cls, items, *, limit, cursor, key, descending=False, total=None):
        if not isinstance(limit, int) or not 1 <= limit <= 100:
            raise ValueError("invalid_limit")
        anchor = cls._decode_cursor(cursor)
        ordered = sorted(items, key=key, reverse=descending)
        if anchor is not None:
            ordered = [item for item in ordered if (key(item) < anchor if descending else key(item) > anchor)]
        page = ordered[:limit]
        next_cursor = cls._encode_cursor(key(page[-1])) if len(ordered) > limit and page else None
        return {"items": page, "nextCursor": next_cursor, "total": len(items) if total is None else total}

    async def health(self):
        self._component("memory_store")
        return {"ok": True}

    async def overview(self):
        records = await self._records()
        tags = {tag for record in records for tag in self._tags(record)}
        scopes = sorted({str(record.get("scope") or "public") for record in records})
        note_index = self._component("note_index")
        note_status = note_index.get_status()
        return {
            "memory_count": len(records),
            "global_tag_count": len(tags),
            "note_index_count": int(note_status.get("tracked_files", 0) or 0),
            "scopes": scopes,
            "provider_id": self.plugin_context.get_embedding_provider_id() or "",
            "llm_provider_id": self.plugin_context.get_llm_provider_id() or "",
            "has_providers": bool(self.plugin_context.has_providers()),
        }

    async def maintenance(self):
        memory_center = Path(self.plugin_context.get_path_manager().get_memory_center_dir())
        state_path = memory_center / "maintenance_state.json"
        state = None
        if state_path.is_file():
            try:
                state = json.loads(state_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                state = {"error": "state_unavailable"}
        backups = []
        backup_dir = memory_center / "backups"
        if backup_dir.is_dir():
            for target in sorted(backup_dir.iterdir(), key=lambda item: item.name, reverse=True):
                if target.is_file():
                    stat = target.stat()
                    backups.append({"name": target.name, "size": stat.st_size, "modified_at": stat.st_mtime})
        return {"state": state, "backups": backups[:10]}

    async def memories(self, *, limit=20, cursor=None, keyword="", scope=""):
        records = await self._records()
        items = [self._memory_item(record) for record in records]
        if scope:
            items = [item for item in items if item["memory_scope"] == scope]
        if keyword:
            query = keyword.casefold()
            items = [item for item in items if query in f"{item['judgment']} {item['reasoning']} {' '.join(item['tags'])}".casefold()]
        return self._page(
            items,
            limit=limit,
            cursor=cursor,
            key=lambda item: (item["created_at"], str(item["id"])),
            descending=True,
        )

    async def tags(self, *, limit=20, cursor=None, keyword=""):
        counts = {}
        for record in await self._records():
            for tag in self._tags(record):
                counts[tag] = counts.get(tag, 0) + 1
        items = [
            {"id": name, "name": name, "memory_refs": count, "note_refs": 0}
            for name, count in counts.items()
            if not keyword or keyword.casefold() in name.casefold()
        ]
        return self._page(items, limit=limit, cursor=cursor, key=lambda item: (-item["memory_refs"], item["name"]))

    def _raw_dir(self):
        return Path(self.plugin_context.get_path_manager().get_raw_dir()).resolve()

    async def _note_items(self):
        raw_dir = self._raw_dir()
        if not raw_dir.is_dir():
            return []
        files = await asyncio.to_thread(lambda: [item for item in raw_dir.rglob("*") if item.is_file() and item.suffix.lower() in {".md", ".txt"}])
        items = []
        for target in files:
            relative = target.relative_to(raw_dir).as_posix()
            try:
                text = await asyncio.to_thread(target.read_text, encoding="utf-8", errors="ignore")
                stat = await asyncio.to_thread(target.stat)
            except OSError:
                continue
            heading = next((line.strip().lstrip("#").strip() for line in text.splitlines() if line.strip().startswith("#") and line.strip("# ")), "")
            items.append({"path": relative, "title": heading or target.name, "size": stat.st_size, "updated_at": stat.st_mtime})
        return sorted(items, key=lambda item: item["path"])

    async def notes(self, *, limit=20, cursor=None, keyword=""):
        items = await self._note_items()
        if keyword:
            query = keyword.casefold()
            items = [item for item in items if query in f"{item['path']} {item['title']}".casefold()]
        return self._page(items, limit=limit, cursor=cursor, key=lambda item: item["path"])

    async def note_files(self):
        return {"files": [item["path"] for item in await self._note_items()]}

    async def note_file_content(self, *, path):
        relative = Path(str(path).replace("\\", "/"))
        if relative.is_absolute() or any(part in {"", ".", ".."} for part in relative.parts) or relative.suffix.lower() not in {".md", ".txt"}:
            raise ValueError("invalid_path")
        root = self._raw_dir()
        target = (root / relative).resolve()
        if root not in target.parents or not target.is_file():
            raise ValueError("invalid_path")
        content = await asyncio.to_thread(target.read_text, encoding="utf-8", errors="ignore")
        return {"path": relative.as_posix(), "content": content}

    async def profiles(self, *, limit=20, cursor=None, keyword=""):
        from data.plugins.astrbot_plugin_angel_memory.llm_memory.utils.user_profile import (
            extract_profile_attribute_from_tags,
            extract_user_ids_from_tags,
            is_user_profile_tags,
        )

        grouped = {}
        records = await self._records()
        for record in records:
            tags = self._tags(record)
            if not is_user_profile_tags(tags):
                continue
            user_ids = extract_user_ids_from_tags(tags)
            for user_id in user_ids:
                entry = grouped.setdefault(user_id, {"user_id": user_id, "memory_count": 0, "attributes": {}})
                entry["memory_count"] += 1
                attribute = extract_profile_attribute_from_tags(tags)
                if attribute:
                    entry["attributes"][attribute] = entry["attributes"].get(attribute, 0) + 1
        items = sorted(grouped.values(), key=lambda item: item["user_id"])
        if keyword:
            query = keyword.casefold()
            items = [item for item in items if query in item["user_id"].casefold()]
        return self._page(items, limit=limit, cursor=cursor, key=lambda item: item["user_id"])

    async def profile(self, *, profile_id):
        from data.plugins.astrbot_plugin_angel_memory.llm_memory.utils.user_profile import (
            extract_profile_attribute_from_tags,
            is_user_profile_tags,
        )

        if not profile_id:
            raise ValueError("invalid_profile")
        items = []
        for record in await self._records():
            tags = self._tags(record)
            if profile_id not in tags or not is_user_profile_tags(tags, known_user_ids=[profile_id]):
                continue
            item = self._memory_item(record)
            item["attribute"] = extract_profile_attribute_from_tags(tags)
            items.append(item)
        return {"user_id": profile_id, "memories": items}

    async def traces(self, *, limit=20, cursor=None):
        deepmind = self._component("deepmind")
        store = getattr(deepmind, "trace_store", None)
        if store is None:
            raise MemoryServiceUnavailable()
        anchor = self._decode_cursor(cursor)
        before_id = anchor[0] if anchor else None
        records = await store.read_before(limit=limit + 1, before_id=before_id)
        has_more = len(records) > limit
        items = records[:limit]
        next_cursor = self._encode_cursor([str(items[-1].get("id", ""))]) if has_more and items else None
        return {"items": items, "nextCursor": next_cursor, "total": None}
