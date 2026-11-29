import base64
import binascii
import hmac

from aiohttp import web

from .memory_service import MemoryUnavailable


MAX_PAGE_SIZE = 100


class ReadonlyServer:
    def __init__(self, token, memory, *, host="0.0.0.0", port=6200):
        self.token = str(token or "")
        self.memory = memory
        self.host = host
        self.port = int(port)
        self.runner = None

    @web.middleware
    async def _middleware(self, request, handler):
        supplied = request.headers.get("Authorization", "").encode("utf-8")
        expected = f"Bearer {self.token}".encode("utf-8")
        if not self.token or len(supplied) > 1024 or not hmac.compare_digest(supplied, expected):
            response = web.json_response({"error": {"code": "unauthorized"}}, status=401)
        else:
            try:
                response = await handler(request)
            except MemoryUnavailable as exc:
                response = web.json_response({"error": {"code": str(exc)}}, status=503)
            except (ValueError, TypeError):
                response = web.json_response({"error": {"code": "invalid_request"}}, status=400)
            except web.HTTPException as exc:
                response = web.json_response({"error": {"code": "http_error"}}, status=exc.status_code)
        response.headers["Cache-Control"] = "no-store"
        return response

    @staticmethod
    def _cursor(request):
        cursor = request.query.get("cursor")
        if cursor in (None, ""):
            return None
        if len(cursor) > 2048:
            raise ValueError("invalid_cursor")
        try:
            base64.b64decode(cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True)
        except (binascii.Error, ValueError):
            raise ValueError("invalid_cursor") from None
        return cursor

    @staticmethod
    def _limit(request):
        raw = request.query.get("limit", "20")
        try:
            limit = int(raw)
        except (TypeError, ValueError):
            raise ValueError("invalid_limit") from None
        if not 1 <= limit <= MAX_PAGE_SIZE:
            raise ValueError("invalid_limit")
        return limit

    async def _read(self, method, **params):
        value = await self.memory.read(method, **params)
        return web.json_response(value)

    async def health(self, request):
        await self.memory.read("overview")
        return web.json_response({"ok": True})

    async def overview(self, request):
        return await self._read("overview")

    async def maintenance(self, request):
        return await self._read("maintenance")

    async def memories(self, request):
        return await self._read(
            "memories",
            limit=self._limit(request),
            cursor=self._cursor(request),
            keyword=request.query.get("keyword", "").strip(),
            scope=request.query.get("scope", "").strip(),
        )

    async def tags(self, request):
        return await self._read(
            "tags",
            limit=self._limit(request),
            cursor=self._cursor(request),
            keyword=request.query.get("keyword", "").strip(),
        )

    async def notes(self, request):
        return await self._read(
            "notes",
            limit=self._limit(request),
            cursor=self._cursor(request),
            keyword=request.query.get("keyword", "").strip(),
        )

    async def note_files(self, request):
        return await self._read("note_files")

    async def note_file_content(self, request):
        path = request.query.get("path", "").strip()
        if not path:
            raise ValueError("missing_path")
        return await self._read("note_file_content", path=path)

    async def profiles(self, request):
        return await self._read(
            "profiles",
            limit=self._limit(request),
            cursor=self._cursor(request),
            keyword=request.query.get("keyword", "").strip(),
        )

    async def profile(self, request):
        return await self._read("profile", profile_id=request.match_info["profile_id"])

    async def traces(self, request):
        return await self._read(
            "traces",
            limit=self._limit(request),
            cursor=self._cursor(request),
        )

    def create_app(self):
        app = web.Application(middlewares=[self._middleware])
        app.router.add_get("/v1/health", self.health)
        app.router.add_get("/v1/overview", self.overview)
        app.router.add_get("/v1/maintenance", self.maintenance)
        app.router.add_get("/v1/memories", self.memories)
        app.router.add_get("/v1/tags", self.tags)
        app.router.add_get("/v1/notes", self.notes)
        app.router.add_get("/v1/notes/files", self.note_files)
        app.router.add_get("/v1/notes/file-content", self.note_file_content)
        app.router.add_get("/v1/profiles", self.profiles)
        app.router.add_get("/v1/profiles/{profile_id}", self.profile)
        app.router.add_get("/v1/traces", self.traces)
        return app

    async def start(self):
        self.runner = web.AppRunner(self.create_app(), access_log=None)
        await self.runner.setup()
        site = web.TCPSite(self.runner, self.host, self.port)
        await site.start()

    async def stop(self):
        if self.runner is not None:
            await self.runner.cleanup()
            self.runner = None
