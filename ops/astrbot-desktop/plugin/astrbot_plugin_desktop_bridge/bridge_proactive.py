import asyncio
from dataclasses import dataclass
import time
from uuid import uuid4

from .bridge_media import _component_bytes, face_text
from .bridge_protocol import BridgeError

CLIENT_LEASE_SECONDS = 60
MESSAGE_TTL_SECONDS = 5 * 60
MAX_SESSION_MESSAGES = 128


async def encode_message_chain(message_chain, registry):
    blocks = []
    for component in getattr(message_chain, 'chain', ()):
        kind = getattr(getattr(component, 'type', None), 'value', getattr(component, 'type', None))
        if kind == 'Plain':
            text = getattr(component, 'text', '')
            if isinstance(text, str) and text:
                blocks.append({'type': 'text', 'text': text})
            continue
        if kind == 'Face':
            blocks.append({'type': 'text', 'text': face_text(getattr(component, 'id', None))})
            continue
        if kind not in {'Image', 'Record'}:
            continue
        media_type = 'image' if kind == 'Image' else 'audio'
        try:
            mime_type, content = await asyncio.to_thread(_component_bytes, component, media_type)
            attachment_id = registry.store_proactive_media(media_type, mime_type, content)
        except BridgeError as exc:
            if exc.code == 'media_limit_exceeded':
                raise
            blocks.append({'type': 'text', 'text': '〔图片暂不可用〕' if media_type == 'image' else '〔语音暂不可用〕'})
            continue
        except (OSError, TypeError, ValueError):
            blocks.append({'type': 'text', 'text': '〔图片暂不可用〕' if media_type == 'image' else '〔语音暂不可用〕'})
            continue
        name = getattr(component, 'name', None)
        blocks.append({
            'type': media_type,
            'attachmentId': attachment_id,
            'mimeType': mime_type,
            **({'name': name} if isinstance(name, str) and name else {}),
        })
    return blocks


@dataclass
class ProactiveMessage:
    id: str
    blocks: list[dict]
    recipients: set[str]
    acknowledged: set[str]
    expires_at: float


class ProactiveQueue:
    def __init__(self, *, clock=time.monotonic, client_lease=CLIENT_LEASE_SECONDS,
                 message_ttl=MESSAGE_TTL_SECONDS, max_messages=MAX_SESSION_MESSAGES):
        self._clock = clock
        self._client_lease = client_lease
        self._message_ttl = message_ttl
        self._max_messages = max_messages
        self._clients = {}
        self._messages = {}
        self._changed = {}
        self._stopping = False

    def register_client(self, session_id, client_id):
        self._cleanup(session_id)
        self._clients.setdefault(session_id, {})[client_id] = self._clock()

    def enqueue(self, session_id, blocks):
        if self._stopping:
            raise BridgeError('unavailable', 503)
        self._cleanup(session_id)
        now = self._clock()
        clients = self._clients.get(session_id, {})
        recipients = {client_id for client_id, seen_at in clients.items()
            if now - seen_at < self._client_lease}
        if not recipients:
            raise BridgeError('no_online_clients', 503)
        messages = self._messages.setdefault(session_id, [])
        if len(messages) >= self._max_messages:
            raise BridgeError('proactive_queue_full', 429)
        message = ProactiveMessage(str(uuid4()), list(blocks), recipients, set(), now + self._message_ttl)
        messages.append(message)
        self._changed.setdefault(session_id, asyncio.Event()).set()
        return message.id

    async def poll(self, session_id, client_id, *, wait_seconds=20):
        if self._stopping:
            raise BridgeError('unavailable', 503)
        self.register_client(session_id, client_id)
        deadline = self._clock() + max(0, wait_seconds)
        while True:
            if self._stopping:
                raise BridgeError('unavailable', 503)
            self._cleanup(session_id)
            for message in self._messages.get(session_id, []):
                if client_id in message.recipients and client_id not in message.acknowledged:
                    return {'id': message.id, 'blocks': list(message.blocks)}
            remaining = deadline - self._clock()
            if remaining <= 0:
                return None
            changed = self._changed.setdefault(session_id, asyncio.Event())
            changed.clear()
            try:
                await asyncio.wait_for(changed.wait(), timeout=remaining)
            except TimeoutError:
                return None

    def ack(self, session_id, client_id, message_id):
        self._cleanup(session_id)
        messages = self._messages.get(session_id, [])
        for index, message in enumerate(messages):
            if message.id != message_id or client_id not in message.recipients:
                continue
            message.acknowledged.add(client_id)
            if message.acknowledged >= message.recipients:
                messages.pop(index)
            return True
        return False

    def shutdown(self):
        self._stopping = True
        for changed in self._changed.values():
            changed.set()
        self._clients.clear()
        self._messages.clear()

    def _cleanup(self, session_id):
        now = self._clock()
        clients = self._clients.get(session_id)
        if clients is not None:
            self._clients[session_id] = {
                client_id: seen_at for client_id, seen_at in clients.items()
                if now - seen_at < self._client_lease
            }
        messages = self._messages.get(session_id)
        if messages is not None:
            self._messages[session_id] = [message for message in messages if message.expires_at > now]
