import asyncio
from dataclasses import dataclass, field
import secrets
import time
from uuid import uuid4

from .bridge_protocol import BridgeError, MAX_IN_FLIGHT

MAX_REPLY_LENGTH = 32000
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MAX_MEDIA_BYTES = 64 * 1024 * 1024
MEDIA_TTL_SECONDS = 5 * 60
MEDIA_SIGNATURES = {
    'image/gif': (b'GIF87a', b'GIF89a'),
    'image/png': (b'\x89PNG\r\n\x1a\n',),
    'image/jpeg': (b'\xff\xd8\xff',),
    'image/webp': (b'RIFF',),
    'audio/x-wav': (b'RIFF',),
    'audio/wav': (b'RIFF',),
    'audio/wave': (b'RIFF',),
    'audio/mpeg': (b'ID3', b'\xff\xfb', b'\xff\xf3', b'\xff\xf2'),
    'audio/ogg': (b'OggS',),
    'audio/webm': (b'\x1a\x45\xdf\xa3',),
    'audio/mp4': (b'\x00\x00\x00',),
}


@dataclass(frozen=True)
class StoredMedia:
    attachment_id: str
    media_type: str
    mime_type: str
    content: bytes
    expires_at: float


@dataclass
class PendingRequest:
    request_id: str
    visitor_id: str
    future: asyncio.Future
    context: list[str] = field(default_factory=list)
    fragments: list[str] = field(default_factory=list)
    blocks: list[dict] = field(default_factory=list)
    size: int = 0


class RequestRegistry:
    def __init__(self, *, clock=time.monotonic, media_ttl=MEDIA_TTL_SECONDS,
                 max_image_bytes=MAX_IMAGE_BYTES, max_audio_bytes=MAX_AUDIO_BYTES,
                 max_media_bytes=MAX_MEDIA_BYTES):
        from .bridge_proactive import ProactiveQueue

        self._requests = {}
        self._sessions = {}
        self._media = {}
        self._stopping = False
        self._clock = clock
        self._media_ttl = media_ttl
        self._max_image_bytes = max_image_bytes
        self._max_audio_bytes = max_audio_bytes
        self._max_media_bytes = max_media_bytes
        self.proactive = ProactiveQueue(clock=clock)

    @property
    def active_count(self):
        return len(self._requests)

    def open(self, visitor_id, context=None):
        if self._stopping:
            raise BridgeError('unavailable', 503)
        if visitor_id in self._sessions or len(self._requests) >= MAX_IN_FLIGHT:
            raise BridgeError('busy', 429)
        future = asyncio.get_running_loop().create_future()
        future.add_done_callback(lambda f: None if f.cancelled() else f.exception())
        record = PendingRequest(str(uuid4()), visitor_id, future, list(context or []))
        self._requests[record.request_id] = record
        self._sessions[visitor_id] = record.request_id
        return record

    def append(self, request_id, text):
        record = self._requests.get(request_id)
        if record is None or record.future.done() or not isinstance(text, str):
            return
        record.size += len(text)
        if record.size > MAX_REPLY_LENGTH:
            self.fail(request_id, BridgeError('upstream_failed', 502))
            return
        record.fragments.append(text)
        record.blocks.append({'type': 'text', 'text': text})

    def store_media(self, request_id, media_type, mime_type, content):
        record = self._requests.get(request_id)
        if record is None or record.future.done():
            raise BridgeError('upstream_failed', 502)
        attachment_id = self._store_media(media_type, mime_type, content)
        record.blocks.append({'type': media_type, 'attachmentId': attachment_id, 'mimeType': mime_type})
        return attachment_id

    def store_proactive_media(self, media_type, mime_type, content):
        return self._store_media(media_type, mime_type, content)

    def store_upload(self, mime_type, content):
        media_type = 'image' if isinstance(mime_type, str) and mime_type.startswith('image/') else 'audio'
        return self._store_media(media_type, mime_type, content)

    def _store_media(self, media_type, mime_type, content):
        if media_type not in {'image', 'audio'} or not isinstance(content, bytes):
            raise BridgeError('invalid_media', 415)
        signatures = MEDIA_SIGNATURES.get(mime_type)
        expected_type = 'image' if isinstance(mime_type, str) and mime_type.startswith('image/') else 'audio'
        if not signatures or media_type != expected_type:
            raise BridgeError('invalid_media', 415)
        limit = self._max_image_bytes if media_type == 'image' else self._max_audio_bytes
        if len(content) > limit:
            raise BridgeError('media_too_large', 413)
        if not content or not any(content.startswith(signature) for signature in signatures):
            raise BridgeError('invalid_media', 415)
        if mime_type == 'image/webp' and content[8:12] != b'WEBP':
            raise BridgeError('invalid_media', 415)
        if mime_type in {'audio/x-wav', 'audio/wav', 'audio/wave'} and content[8:12] != b'WAVE':
            raise BridgeError('invalid_media', 415)
        self._cleanup_media()
        used = sum(len(item.content) for item in self._media.values())
        if used + len(content) > self._max_media_bytes:
            raise BridgeError('media_limit_exceeded', 413)
        attachment_id = secrets.token_urlsafe(24)
        while attachment_id in self._media:
            attachment_id = secrets.token_urlsafe(24)
        self._media[attachment_id] = StoredMedia(attachment_id, media_type, mime_type,
            content, self._clock() + self._media_ttl)
        return attachment_id

    def _cleanup_media(self):
        now = self._clock()
        for attachment_id, media in list(self._media.items()):
            if media.expires_at <= now:
                self._media.pop(attachment_id, None)

    def get_media(self, attachment_id):
        self._cleanup_media()
        return self._media.get(attachment_id)

    def append_media_to_session(self, visitor_id, component):
        request_id = self._sessions.get(visitor_id)
        if request_id is None:
            return False
        from .bridge_media import capture_component
        return asyncio.create_task(capture_component(component, request_id, self))

    def response(self, request_id):
        record = self._requests.get(request_id)
        if record is None or not record.future.done() or record.future.cancelled():
            raise BridgeError('upstream_failed', 502)
        return {'reply': ''.join(record.fragments).strip(), 'blocks': list(record.blocks)}

    def finish(self, request_id):
        record = self._requests.get(request_id)
        if record is None or record.future.done():
            return
        reply = ''.join(record.fragments).strip()
        if not reply and not any(block.get('type') in {'image', 'audio'} for block in record.blocks):
            self.fail(request_id, BridgeError('no_text_reply', 502))
        else:
            record.future.set_result(reply)

    def fail(self, request_id, error):
        record = self._requests.get(request_id)
        if record is not None and not record.future.done():
            record.future.set_exception(error)

    def close(self, request_id):
        record = self._requests.pop(request_id, None)
        if record is not None:
            self._sessions.pop(record.visitor_id, None)
            if not record.future.done():
                record.future.cancel()

    def shutdown(self):
        self._stopping = True
        self.proactive.shutdown()
        self._media.clear()
        for request_id in list(self._requests):
            self.fail(request_id, BridgeError('unavailable', 503))
            self.close(request_id)
