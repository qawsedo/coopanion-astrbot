import asyncio
import base64
import binascii
from pathlib import Path
from urllib.parse import unquote, urlsplit
from urllib.request import url2pathname

from .bridge_protocol import BridgeError
from .bridge_requests import MAX_AUDIO_BYTES, MAX_IMAGE_BYTES

FACE_EMOJI = {
    0: '😮', 1: '😒', 2: '😍', 3: '😶', 4: '😏', 5: '😭', 6: '😊', 7: '🤐',
    8: '😴', 9: '😭', 10: '😅', 11: '😡', 12: '😜', 13: '😁', 14: '🙂',
    15: '😞', 16: '😎', 17: '😓', 18: '😖', 19: '🤮', 20: '😏', 21: '🥰',
    22: '🙄', 23: '😒', 24: '😋', 25: '😪', 26: '😱', 27: '😅',
}

IMAGE_SIGNATURES = (
    ('image/png', (b'\x89PNG\r\n\x1a\n',)),
    ('image/gif', (b'GIF87a', b'GIF89a')),
    ('image/jpeg', (b'\xff\xd8\xff',)),
)


def face_text(face_id):
    if type(face_id) is int and face_id in FACE_EMOJI:
        return FACE_EMOJI[face_id]
    return f'〔表情 {face_id}〕' if type(face_id) is int else '〔表情〕'


def _read_candidate(source, limit):
    if not isinstance(source, str) or not source:
        raise ValueError('empty media source')
    if source.startswith('base64://'):
        encoded = source[9:]
        try:
            content = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise ValueError('invalid base64 media') from None
    elif source.startswith('data:'):
        header, separator, encoded = source.partition(',')
        if not separator or ';base64' not in header:
            raise ValueError('unsupported data URL')
        try:
            content = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise ValueError('invalid data URL') from None
    else:
        parsed = urlsplit(source)
        if parsed.scheme in {'http', 'https'}:
            raise ValueError('remote media URLs are not fetched')
        if parsed.scheme == 'file':
            if parsed.netloc not in {'', 'localhost'}:
                raise ValueError('remote file URLs are not allowed')
            path = Path(url2pathname(unquote(parsed.path)))
        elif parsed.scheme:
            raise ValueError('unsupported media URL scheme')
        else:
            path = Path(source)
        try:
            if not path.is_file() or path.stat().st_size > limit:
                raise ValueError('media file is missing or too large')
            with path.open('rb') as stream:
                content = stream.read(limit + 1)
        except OSError:
            raise ValueError('media file is unavailable') from None
    if not content or len(content) > limit:
        raise ValueError('media is empty or too large')
    return content


def _detect_mime(content, media_type):
    if media_type == 'image':
        for mime_type, signatures in IMAGE_SIGNATURES:
            if any(content.startswith(signature) for signature in signatures):
                return mime_type
        if content.startswith(b'RIFF') and content[8:12] == b'WEBP':
            return 'image/webp'
        return None
    if content.startswith(b'RIFF') and content[8:12] == b'WAVE':
        return 'audio/wav'
    if content.startswith(b'ID3') or any(content.startswith(signature) for signature in (b'\xff\xfb', b'\xff\xf3', b'\xff\xf2')):
        return 'audio/mpeg'
    if content.startswith(b'OggS'):
        return 'audio/ogg'
    if content.startswith(b'\x1a\x45\xdf\xa3'):
        return 'audio/webm'
    if len(content) >= 12 and content[4:8] == b'ftyp':
        return 'audio/mp4'
    return None


def _component_bytes(component, media_type):
    limit = MAX_IMAGE_BYTES if media_type == 'image' else MAX_AUDIO_BYTES
    failures = []
    for attribute in ('file', 'path', 'url'):
        source = getattr(component, attribute, None)
        if not source:
            continue
        try:
            content = _read_candidate(source, limit)
        except ValueError as exc:
            failures.append(str(exc))
            continue
        mime_type = _detect_mime(content, media_type)
        if mime_type:
            return mime_type, content
        failures.append('media signature is not supported')
    raise ValueError(failures[-1] if failures else 'media source is missing')


async def capture_component(component, request_id, registry):
    kind = getattr(getattr(component, 'type', None), 'value', getattr(component, 'type', None))
    if kind == 'Plain':
        registry.append(request_id, getattr(component, 'text', ''))
        return
    if kind == 'Face':
        registry.append(request_id, face_text(getattr(component, 'id', None)))
        return
    if kind not in {'Image', 'Record'}:
        return
    media_type = 'image' if kind == 'Image' else 'audio'
    try:
        mime_type, content = await asyncio.to_thread(_component_bytes, component, media_type)
        registry.store_media(request_id, media_type, mime_type, content)
    except (BridgeError, OSError, ValueError, TypeError):
        registry.append(request_id, '〔图片暂不可用〕' if media_type == 'image' else '〔语音暂不可用〕')
