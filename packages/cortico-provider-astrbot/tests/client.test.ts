import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { AstrBotClient, BridgeError } from '../src/client.ts';
import type { Request } from 'cortico/protocol/open-responses/index.ts';

const servers: Server[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.close(); });
const textReply = (text: string) => JSON.stringify({ replies: [{ id: 'event-1', blocks: [{ type: 'text', text }] }] });

async function serve(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<string> {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    handler(req, res, body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
}

describe('AstrBot bridge client', () => {
  it('checks only health for diagnostics', async () => {
    const seen: string[] = [];
    const baseUrl = await serve((req, res, body) => {
      seen.push(`${req.method} ${req.url} ${body}`);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ protocolVersion: 4, pluginVersion: '0.3.0', providerAvailable: true }));
    });
    await new AstrBotClient(baseUrl, 'secret').health();
    expect(seen).toEqual(['GET /v1/health ']);
  });

  it('sends only the newest user text with bridge authentication', async () => {
    let seen: { method?: string; url?: string; auth?: string; body?: unknown } = {};
    const baseUrl = await serve((req, res, body) => {
      seen = { method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(body) };
      res.writeHead(200, { 'content-type': 'application/json' }).end(textReply('answer'));
    });
    const request = { model: 'astrbot', input: [
      { type: 'message', role: 'user', content: 'older' },
      { type: 'message', role: 'assistant', content: 'prior reply' },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'latest ' }] },
    ] } as unknown as Request;
    await expect(new AstrBotClient(baseUrl, 'secret').chat(request)).resolves.toMatchObject([{ id: 'event-1', blocks: [{ type: 'text', text: 'answer' }] }]);
    expect(seen).toEqual({ method: 'POST', url: '/v1/chat', auth: 'Bearer secret', body: { events: [{ id: 'event-1', kind: 'typed', message: 'latest ' }], context: [] } });
  });

  it('sends actual events from the external event frame and keeps reminders separate', async () => {
    let body: unknown;
    const baseUrl = await serve((req, res, raw) => {
      body = JSON.parse(raw);
      res.writeHead(200, { 'content-type': 'application/json' }).end(textReply('在呢'));
    });
    const request = { model: 'astrbot', input: [
      { type: 'message', role: 'user', content: '<system_reminder>现在是 10:30</system_reminder>' },
      { type: 'function_call', id: 'evf_1', call_id: 'evf_1', name: 'external_event_frame', arguments: '{}', status: 'completed' },
      { type: 'function_call_output', id: 'fco_1', call_id: 'evf_1', output: '[2 new events]\n[10:30] [typed] 小明:你好\n\\[touch] 字面标记\n[answer] 系统问题回答', status: 'completed' },
    ] } as unknown as Request;

    await expect(new AstrBotClient(baseUrl, 'secret').chat(request)).resolves.toMatchObject([{ id: 'event-1', blocks: [{ type: 'text', text: '在呢' }] }]);
    expect(body).toEqual({ events: [{ id: 'event-1', kind: 'typed', message: '你好\n[touch] 字面标记' }], context: ['现在是 10:30'] });
  });

  it('extracts actual event text when Cortico delivers the frame in the user message', async () => {
    let body: unknown;
    const baseUrl = await serve((_req, res, raw) => {
      body = JSON.parse(raw);
      res.writeHead(200, { 'content-type': 'application/json' }).end(textReply('答复'));
    });
    const request = { model: 'astrbot', input: [
      { type: 'message', role: 'user', content: '[11-28 Sat 10:30] [typed] 小明:你好' },
    ] } as unknown as Request;

    await new AstrBotClient(baseUrl, 'secret').chat(request);
    expect(body).toEqual({ events: [{ id: 'event-1', kind: 'typed', message: '你好' }], context: [] });
  });

  it('decodes merged touch count without turning literal marker text into another event', async () => {
    let body: unknown;
    const baseUrl = await serve((_req, res, raw) => {
      body = JSON.parse(raw);
      res.writeHead(200, { 'content-type': 'application/json' }).end(textReply('答复'));
    });
    const request = { model: 'astrbot', input: [
      { type: 'function_call', id: 'evf_1', call_id: 'evf_1', name: 'external_event_frame', arguments: '{}', status: 'completed' },
      { type: 'function_call_output', id: 'fco_1', call_id: 'evf_1', output: '[1 new event]\n[11-28 Sat 10:30] [touch] [count=3] 用户摸了你\\[typed] 三次', status: 'completed' },
    ] } as unknown as Request;

    await new AstrBotClient(baseUrl, 'secret').chat(request);
    expect(body).toEqual({ events: [{ id: 'event-1', kind: 'touch', count: 3, message: '用户摸了你[typed] 三次' }], context: [] });
  });

  it('returns no chat payload when the request contains context without a user event', async () => {
    let requests = 0;
    const baseUrl = await serve((_req, res) => { requests++; res.writeHead(200).end('{}'); });
    const request = { model: 'astrbot', input: [
      { type: 'message', role: 'user', content: '<system_reminder>现在是 10:30</system_reminder>' },
    ] } as unknown as Request;

    await expect(new AstrBotClient(baseUrl, 'secret').chat(request)).resolves.toBeNull();
    expect(requests).toBe(0);
  });

  it('does not reuse an earlier user message when the current turn contains only context', async () => {
    let requests = 0;
    const baseUrl = await serve((_req, res) => { requests++; res.writeHead(200).end('{}'); });
    const request = { model: 'astrbot', input: [
      { type: 'message', role: 'user', content: '上轮正文' },
      { type: 'message', role: 'assistant', content: '上轮回复' },
      { type: 'message', role: 'user', content: '<system_reminder>现在是 10:30</system_reminder>' },
    ] } as unknown as Request;

    await expect(new AstrBotClient(baseUrl, 'secret').chat(request)).resolves.toBeNull();
    expect(requests).toBe(0);
  });

  it('sends an image-only current message as a typed event with an empty message', async () => {
    let requests = 0;
    let chatBody: unknown;
    const baseUrl = await serve((req, res, body) => {
      requests++;
      if (req.url === '/v1/media') res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ attachmentId: 'A'.repeat(32), mimeType: 'image/png', size: 8 }));
      else { chatBody = JSON.parse(body); res.writeHead(200, { 'content-type': 'application/json' }).end(textReply('收到')); }
    });
    const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const request = { model: 'astrbot', input: [{ type: 'message', role: 'user', content: [
      { type: 'input_image', image_url: `data:image/png;base64,${image.toString('base64')}` },
    ] }] } as unknown as Request;
    await new AstrBotClient(baseUrl, 'secret').chat(request);
    expect(requests).toBe(2);
    expect(chatBody).toMatchObject({ events: [{ kind: 'typed', message: '', attachments: [{ mimeType: 'image/png' }] }] });
  });

  it('rejects remote image URLs before making a network request', async () => {
    let requests = 0;
    const baseUrl = await serve((_req, res) => { requests++; res.writeHead(200).end(); });
    const request = { model: 'astrbot', input: [{ type: 'message', role: 'user', content: [
      { type: 'input_text', text: '你好' }, { type: 'input_image', image_url: 'https://example.invalid/image.png' },
    ] }] } as unknown as Request;
    await expect(new AstrBotClient(baseUrl, 'secret').chat(request)).rejects.toThrow(/inline/i);
    expect(requests).toBe(0);
  });

  it('uploads the current image bytes before sending their descriptor with the chat event', async () => {
    const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
    const seen: Array<{ method: string; url: string; auth?: string; mime?: string; body: Buffer }> = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization,
        mime: req.headers['content-type'], body });
      if (req.url === '/v1/media') {
        res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({
          attachmentId: 'A'.repeat(32), mimeType: 'image/png', size: image.length,
        }));
      } else {
        res.writeHead(200, { 'content-type': 'application/json' }).end(textReply('收到'));
      }
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    const dataUrl = `data:image/png;base64,${image.toString('base64')}`;
    const request = { model: 'astrbot', input: [{ type: 'message', role: 'user', content: [
      { type: 'input_text', text: '看看这张图' }, { type: 'input_image', image_url: dataUrl },
    ] }] } as unknown as Request;

    await new AstrBotClient(baseUrl, 'secret').chat(request);

    expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual(['POST /v1/media', 'POST /v1/chat']);
    expect(seen[0]).toMatchObject({ auth: 'Bearer secret', mime: 'image/png', body: image });
    expect(JSON.parse(seen[1]!.body.toString())).toEqual({ events: [{
      id: 'event-1', kind: 'typed', message: '看看这张图',
      attachments: [{ attachmentId: 'A'.repeat(32), mimeType: 'image/png' }],
    }], context: [] });
  });

  it('sends a local voice transcript as text without uploading the recording', async () => {
    const seen: string[] = [];
    const baseUrl = await serve((req, res, body) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url === '/v1/chat') res.writeHead(200, { 'content-type': 'application/json' }).end(textReply('好'));
    });
    const request = { model: 'astrbot', input: [
      { type: 'message', role: 'user', content: [{ type: 'input_audio', audio: 'recording-data' }] },
      { type: 'function_call', id: 'evf_1', call_id: 'evf_1', name: 'external_event_frame', arguments: '{}', status: 'completed' },
      { type: 'function_call_output', id: 'fco_1', call_id: 'evf_1', output: '[1 new event]\n[voice] 小明:识别出的文字', status: 'completed' },
    ] } as unknown as Request;

    await new AstrBotClient(baseUrl, 'secret').chat(request);

    expect(seen).toEqual(['POST /v1/chat']);
  });

  it('downloads reply media into the local handoff while preserving block order', async () => {
    const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    const seen: string[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      seen.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''}`);
      if (req.url === '/v1/chat') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ replies: [{ id: 'event-1', blocks: [
          { type: 'text', text: '先看' }, { type: 'image', attachmentId: 'remote-id', mimeType: 'image/png' },
          { type: 'text', text: '再说' },
        ] }] }));
      } else {
        res.writeHead(200, { 'content-type': 'image/png' }).end(image);
      }
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    const stored: Array<{ bytes: Uint8Array; mime: string }> = [];
    const handoff = { put: (bytes: Uint8Array, mime: string) => { stored.push({ bytes, mime }); return 'local-handle'; } };
    const request = { model: 'astrbot', input: [{ type: 'message', role: 'user', content: 'hello' }] } as unknown as Request;

    const replies = await new AstrBotClient(baseUrl, 'secret', fetch, handoff).chat(request);

    expect(replies?.[0]?.blocks).toEqual([
      { type: 'text', text: '先看' }, { type: 'image', handle: 'local-handle', mimeType: 'image/png' },
      { type: 'text', text: '再说' },
    ]);
    expect(Buffer.from(stored[0]!.bytes)).toEqual(image);
    expect(stored[0]!.mime).toBe('image/png');
    expect(seen).toEqual(['POST /v1/chat Bearer secret', 'GET /v1/media/remote-id Bearer secret']);
  });

  it.each([401, 429, 503, 504])('maps HTTP %i to a distinct bridge error', async (status) => {
    const baseUrl = await serve((_req, res) => res.writeHead(status).end());
    await expect(new AstrBotClient(baseUrl, 'secret').health()).rejects.toMatchObject({ status });
    await expect(new AstrBotClient(baseUrl, 'secret').health()).rejects.toBeInstanceOf(BridgeError);
  });
});
