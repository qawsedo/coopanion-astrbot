from dataclasses import dataclass, field
import re
from uuid import UUID

PROTOCOL_VERSION = 5
PLUGIN_VERSION = '0.4.0'
MAX_MESSAGE_LENGTH = 1000
MAX_EVENTS = 10
MAX_CONTEXT_ITEMS = 8
MAX_CONTEXT_LENGTH = 500
MAX_BODY_BYTES = 65536
REQUEST_TIMEOUT_SECONDS = 120
MAX_IN_FLIGHT = 8
MAX_EVENT_IMAGES = 8
IMAGE_MIME_TYPES = {'image/png', 'image/jpeg', 'image/gif', 'image/webp'}


@dataclass
class BridgeError(Exception):
    code: str
    status: int

    def __str__(self):
        return self.code


@dataclass(frozen=True)
class BridgeConfig:
    host: str
    port: int
    access_token: str = field(repr=False)
    shared_session_id: str
    provider_id: str = ''
    enable_proactive_messages: bool = False


def validate_config(value):
    token = value.get('access_token', '')
    host = value.get('host', '127.0.0.1')
    port = value.get('port', 6198)
    session_id = value.get('shared_session_id', '')
    provider = value.get('provider_id', '')
    enable_proactive = value.get('enable_proactive_messages', False)
    if not isinstance(token, str) or not 32 <= len(token) <= 512 or not token.isascii() or any(c.isspace() for c in token):
        raise ValueError('访问令牌必须由 32 至 512 个非空格 ASCII 字符组成')
    if not isinstance(host, str) or not host.strip() or type(port) is not int or not 1 <= port <= 65535:
        raise ValueError('监听地址或端口无效')
    try:
        session_id = str(UUID(session_id))
    except (ValueError, TypeError, AttributeError):
        raise ValueError('共享会话 ID 必须是 UUID') from None
    if not isinstance(provider, str) or len(provider) > 200:
        raise ValueError('对话提供商 ID 无效')
    if type(enable_proactive) is not bool:
        raise ValueError('主动消息开关无效')
    return BridgeConfig(host.strip(), port, token, session_id, provider.strip(), enable_proactive)


def validate_chat_payload(payload):
    if not isinstance(payload, dict) or set(payload) != {'events', 'context'}:
        raise BridgeError('invalid_request', 400)
    events = payload['events']
    context = payload['context']
    if not isinstance(events, list) or not 1 <= len(events) <= MAX_EVENTS or not isinstance(context, list) or len(context) > MAX_CONTEXT_ITEMS:
        raise BridgeError('invalid_request', 400)
    ids = set()
    for event in events:
        if not isinstance(event, dict) or set(event) - {'id', 'kind', 'message', 'count', 'attachments'} or not {'id', 'kind', 'message'} <= set(event):
            raise BridgeError('invalid_request', 400)
        event_id, kind, message = event['id'], event['kind'], event['message']
        if not isinstance(event_id, str) or not 1 <= len(event_id) <= 64 or event_id in ids:
            raise BridgeError('invalid_request', 400)
        attachments = event.get('attachments', [])
        if not isinstance(attachments, list) or len(attachments) > MAX_EVENT_IMAGES:
            raise BridgeError('invalid_request', 400)
        for attachment in attachments:
            if not isinstance(attachment, dict) or set(attachment) - {'attachmentId', 'mimeType', 'name'} or not {'attachmentId', 'mimeType'} <= set(attachment):
                raise BridgeError('invalid_request', 400)
            attachment_id, mime_type = attachment['attachmentId'], attachment['mimeType']
            if not isinstance(attachment_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{32,128}', attachment_id):
                raise BridgeError('invalid_request', 400)
            if not isinstance(mime_type, str) or mime_type not in IMAGE_MIME_TYPES:
                raise BridgeError('invalid_request', 400)
            name = attachment.get('name')
            if name is not None and (not isinstance(name, str) or not name or len(name) > 120):
                raise BridgeError('invalid_request', 400)
        if not isinstance(kind, str) or kind not in {'typed', 'voice', 'touch'} or not isinstance(message, str) or len(message) > MAX_MESSAGE_LENGTH:
            raise BridgeError('invalid_request', 400)
        if not message.strip() and not (kind == 'typed' and attachments):
            raise BridgeError('invalid_request', 400)
        if attachments and kind != 'typed':
            raise BridgeError('invalid_request', 400)
        if kind == 'touch':
            if type(event.get('count', 1)) is not int or not 1 <= event.get('count', 1) <= 1000:
                raise BridgeError('invalid_request', 400)
        elif 'count' in event:
            raise BridgeError('invalid_request', 400)
        ids.add(event_id)
    if any(not isinstance(item, str) or not item.strip() or len(item) > MAX_CONTEXT_LENGTH for item in context):
        raise BridgeError('invalid_request', 400)
    return events, context
