import inspect


READ_METHODS = frozenset(
    {
        "overview",
        "maintenance",
        "memories",
        "tags",
        "notes",
        "note_files",
        "note_file_content",
        "profiles",
        "profile",
        "traces",
    }
)


class MemoryUnavailable(RuntimeError):
    pass


class AngelMemoryServiceProxy:
    def __init__(self, context):
        self.context = context

    async def read(self, method, **params):
        if method not in READ_METHODS:
            raise ValueError("unsupported_read")

        metadata = self.context.get_registered_star("astrbot_plugin_angel_memory")
        if metadata is None:
            raise MemoryUnavailable("plugin_unavailable")

        plugin = getattr(metadata, "star_cls", None)
        if plugin is None:
            raise MemoryUnavailable("service_unavailable")

        get_service = getattr(plugin, "get_readonly_memory_service", None)
        if not callable(get_service):
            raise MemoryUnavailable("service_unavailable")

        service = get_service()
        if service is None:
            raise MemoryUnavailable("service_unavailable")

        operation = getattr(service, method, None)
        if not callable(operation):
            raise MemoryUnavailable("service_unavailable")

        try:
            result = operation(**params)
            return await result if inspect.isawaitable(result) else result
        except Exception as error:
            code = getattr(error, "code", None)
            if code == "service_unavailable":
                raise MemoryUnavailable("service_unavailable") from None
            if code == "invalid_cursor":
                raise ValueError("invalid_cursor") from None
            raise
