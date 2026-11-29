import asyncio
import hmac
import json
from uuid import uuid4
from uuid import UUID

from aiohttp import web

from .bridge_protocol import BridgeError, MAX_BODY_BYTES, MAX_IN_FLIGHT, PLUGIN_VERSION, PROTOCOL_VERSION, REQUEST_TIMEOUT_SECONDS, validate_chat_payload
from .bridge_requests import MAX_MEDIA_BYTES, RequestRegistry


class BridgeServer:
    def __init__(self, config, backend, *, timeout=REQUEST_TIMEOUT_SECONDS, proactive_timeout=20):
        self.config = config
        self.backend = backend
        self.registry = getattr(backend, 'registry', None) or RequestRegistry()
        self.timeout = timeout
        self.proactive_timeout = proactive_timeout
        self.runner = None
        self.port = None
        self.session_lock = asyncio.Lock()
        self.pending = 0

    @web.middleware
    async def middleware(self, request, handler):
        request_id = str(uuid4())
        request['request_id'] = request_id
        try:
            supplied = request.headers.get('Authorization', '').encode('utf-8')
            expected = ('Bearer ' + self.config.access_token).encode('utf-8')
            if len(supplied) > 1024 or not hmac.compare_digest(supplied, expected):
                raise BridgeError('unauthorized', 401)
            return await handler(request)
        except web.HTTPRequestEntityTooLarge:
            error = BridgeError('request_too_large', 413)
        except (ValueError, UnicodeError, json.JSONDecodeError):
            error = BridgeError('invalid_request', 400)
        except BridgeError as exc:
            error = exc
        except asyncio.CancelledError:
            raise
        except Exception:
            error = BridgeError('upstream_failed', 502)
        return web.json_response({'error': {'code': error.code, 'requestId': request_id}},
            status=error.status, headers={'Cache-Control': 'no-store'})

    async def health(self, request):
        available = await self.backend.provider_available()
        return web.json_response({'protocolVersion': PROTOCOL_VERSION, 'pluginVersion': PLUGIN_VERSION,
            'providerAvailable': available}, headers={'Cache-Control': 'no-store'})

    async def chat(self, request):
        body = await request.read()
        if len(body) > MAX_BODY_BYTES:
            raise BridgeError('request_too_large', 413)
        if request.content_type != 'application/json':
            raise BridgeError('invalid_request', 400)
        events, context = validate_chat_payload(json.loads(body))
        for event in events:
            for descriptor in event.get('attachments', []):
                attachment = self.registry.get_media(descriptor['attachmentId'])
                if attachment is None or attachment.mime_type != descriptor['mimeType'] or attachment.media_type != 'image':
                    raise BridgeError('invalid_request', 400)
        if self.pending >= MAX_IN_FLIGHT:
            raise BridgeError('busy', 429)
        self.pending += 1
        records = []
        try:
            async with asyncio.timeout(self.timeout):
                async with self.session_lock:
                    replies = []
                    for event in events:
                        record = self.registry.open(self.config.shared_session_id, context)
                        records.append(record)
                        await self.backend.enqueue(record, event)
                        await asyncio.shield(record.future)
                        replies.append({'id': event['id'], 'blocks': self.registry.response(record.request_id)['blocks']})
                        self.registry.close(record.request_id)
                        records.remove(record)
                    return web.json_response({'replies': replies}, headers={'Cache-Control': 'no-store'})
        except TimeoutError:
            raise BridgeError('timeout', 504) from None
        finally:
            for record in records:
                self.registry.close(record.request_id)
            self.pending -= 1

    async def media(self, request):
        attachment = self.registry.get_media(request.match_info['attachment_id'])
        if attachment is None:
            raise BridgeError('media_not_found', 404)
        return web.Response(body=attachment.content, content_type=attachment.mime_type,
            headers={'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'})

    async def upload_media(self, request):
        content = await request.read()
        attachment_id = self.registry.store_upload(request.content_type, content)
        attachment = self.registry.get_media(attachment_id)
        return web.json_response({'attachmentId': attachment_id, 'mimeType': attachment.mime_type,
            'size': len(attachment.content)}, status=201, headers={'Cache-Control': 'no-store'})

    def proactive_queue(self):
        if not self.config.enable_proactive_messages:
            raise BridgeError('proactive_disabled', 409)
        return self.registry.proactive

    async def poll_proactive(self, request):
        client_id = request.query.get('client_id', '')
        try:
            if str(UUID(client_id)) != client_id:
                raise ValueError
        except (ValueError, AttributeError):
            raise BridgeError('invalid_request', 400) from None
        message = await self.proactive_queue().poll(
            self.config.shared_session_id, client_id, wait_seconds=self.proactive_timeout,
        )
        return web.json_response({'message': message}, headers={'Cache-Control': 'no-store'})

    async def ack_proactive(self, request):
        if request.content_type != 'application/json':
            raise BridgeError('invalid_request', 400)
        body = await request.read()
        if len(body) > 4096:
            raise BridgeError('request_too_large', 413)
        payload = json.loads(body)
        if not isinstance(payload, dict) or set(payload) != {'client_id', 'message_id'}:
            raise BridgeError('invalid_request', 400)
        client_id = payload['client_id']
        try:
            if not isinstance(client_id, str) or str(UUID(client_id)) != client_id:
                raise ValueError
        except (ValueError, AttributeError):
            raise BridgeError('invalid_request', 400) from None
        message_id = payload['message_id']
        if not isinstance(message_id, str) or not 1 <= len(message_id) <= 64:
            raise BridgeError('invalid_request', 400)
        acknowledged = self.proactive_queue().ack(self.config.shared_session_id, client_id, message_id)
        return web.json_response({'acknowledged': acknowledged}, headers={'Cache-Control': 'no-store'})

    async def start(self, *, port=None):
        application = web.Application(client_max_size=MAX_MEDIA_BYTES, middlewares=[self.middleware])
        application.router.add_get('/v1/health', self.health)
        application.router.add_post('/v1/chat', self.chat)
        application.router.add_get('/v1/proactive/poll', self.poll_proactive)
        application.router.add_post('/v1/proactive/ack', self.ack_proactive)
        application.router.add_post('/v1/media', self.upload_media)
        application.router.add_get('/v1/media/{attachment_id}', self.media)
        self.runner = web.AppRunner(application, access_log=None, handler_cancellation=True, shutdown_timeout=2)
        try:
            await self.runner.setup()
            site = web.TCPSite(self.runner, self.config.host, self.config.port if port is None else port)
            await site.start()
            self.port = self.runner.addresses[0][1]
        except BaseException:
            await self.stop()
            raise

    async def stop(self):
        self.registry.shutdown()
        if self.runner is not None:
            await self.runner.cleanup()
            self.runner = None
