Owner: `main.py`, `bridge_platform.py` and the v5 HTTP bridge routes.

# AstrBot Desktop Bridge

This plugin connects Coopanion desktop conversations to AstrBot 4.29.4 with Python 3.12. Every desktop installation shares the configured session UUID. Protocol v5 sends ordered text and image input blocks, returns ordered text, Emoji, image and audio reply blocks, and supports direct proactive delivery to connected desktops.

AstrBot's configured persona shapes the conversation. The plugin submits each event through AstrBot's platform event queue, so plugins run according to their own event and configuration rules. Recognized speech is sent as text; the recording is not forwarded.

## Install

1. Configure a working conversation model and persona in AstrBot WebUI.
2. Upload `astrbot_plugin_desktop_bridge-0.4.0.zip` in the plugin page and enable it.
3. Generate a bridge token: `python -c "import secrets; print(secrets.token_urlsafe(32))"`.
4. Generate a shared session UUID: `python -c "import uuid; print(uuid.uuid4())"`. Keep it when changing computers or models.
5. Set `host=0.0.0.0`, `port=6198`, the token and session UUID in the plugin configuration. Leave `provider_id` empty to use AstrBot's active provider.
6. Turn on `enable_proactive_messages` and reload the plugin when AstrBot's proactive-message extension should send to Coopanion. Select `Desktop pet bridge` and the shared desktop session in that extension.
7. Set the same bridge URL, token and session UUID in Coopanion. The public base URL is `https://astrbot-desktop.axxdww.top/v1`.

The token is a dedicated Bearer credential, separate from the AstrBot WebUI password. It is stored by Coopanion clients and should only be given to trusted desktop installations.

## Protocol v5

Every request requires `Authorization: Bearer <token>`.

- `GET /v1/health` returns the protocol version, plugin version and provider availability without creating a conversation.
- `POST /v1/media` accepts one raw image or audio body and returns an opaque attachment ID. `GET /v1/media/{attachment_id}` returns that media to an authenticated client.
- `POST /v1/chat` accepts ordered events and context, and returns replies matched by event ID. Text, Emoji, image and audio blocks retain AstrBot message-chain order.
- `GET /v1/proactive/poll?client_id=<uuid>` waits up to 20 seconds for the next proactive message. Coopanion identifies itself with a stable per-install UUID.
- `POST /v1/proactive/ack` accepts `{ "client_id": "<uuid>", "message_id": "<id>" }`. Every desktop that was online when a message was queued acknowledges it independently.
- The plugin supports `typed`, `voice` and `touch` events; at most 10 events per request, 1,000 characters per message, 8 context entries of up to 500 characters, and a 120-second response deadline.
- Media is limited to 10 MiB per image, 25 MiB per audio item and 64 MiB total. Attachments expire after five minutes.
- Proactive messages are kept in memory for up to five minutes, with at most 128 queued messages per shared session. A desktop is online for delivery while its poll lease is current; messages queued while it is offline are not assigned to it. Plugin restart clears unacknowledged messages.
- The provider uploads only images attached to the current typed event. Locally recognized speech is sent as text; recordings are not uploaded. AstrBot audio replies attempt autoplay on the Coopanion Chat page; native controls remain available if autoplay is denied.

The bridge processes messages for its shared session in order. A full queue returns `429 busy`. Do not automatically retry a timed-out chat request because AstrBot may already have processed it.

## Docker and Caddy

AstrBot and Caddy communicate through the `vps-cms_default` network. Port 6198 listens only inside the container network and is not published on the host. Caddy forwards `/v1/*` on the desktop domain to `astrbot-desktop:6198`; other paths continue to AstrBot WebUI on port 6185.

## License

This plugin retains the original AstrBot Blog Bridge CC BY-NC 4.0 license and attribution requirements. See `LICENSE`. AstrBot and aiohttp retain their respective licenses.
