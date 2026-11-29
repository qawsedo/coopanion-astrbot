Owner: `main.py` and `readonly_server.py`.

# Coopanion AstrBot Memory Readonly

This AstrBot plugin serves a token-protected GET API on container port 6200. It reads data through the read-only service exposed by patched `astrbot_plugin_angel_memory` 3.1.1.

Install the plugin in AstrBot, set a dedicated random bearer token, and reload it. Keep port 6200 inside the Docker network; route `/memory/*` through the AstrBot Caddy site to `astrbot-desktop:6200`.

The API returns memory overview, maintenance state, memories, tags, notes and file contents, user profiles, and reflection and sleep traces. It does not expose mutation, import, export, backup download, or maintenance operations. Requests use `Cache-Control: no-store`.
