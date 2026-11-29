import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { ASTRBOT, ASTRBOT_BRIDGE_PROTOCOL_VERSION } from '../src/index.ts';
import { nullLogger } from 'cortico/core/util.ts';
import type { LLMProviderEntry } from 'cortico/core/types.ts';
import type { Request } from 'cortico/protocol/open-responses/index.ts';

const servers: Server[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.close(); });
const textBlocks = (text: string) => [{ type: 'text', text }];

async function bridge(handler: (method: string, path: string, body: string) => { status?: number; data: unknown }): Promise<{ url: string; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push(`${req.method} ${req.url} ${body}`);
    const result = handler(req.method ?? '', req.url ?? '', body);
    res.writeHead(result.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(result.data));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, seen };
}

function provider(url: string) {
  const entry = { kind: ASTRBOT.id, baseUrl: url, secret: 'BRIDGE_TOKEN', spec: { model: 'astrbot' } } as LLMProviderEntry;
  return ASTRBOT.create('desktop', entry, {
    stateDir: '.', secret: () => 'token', readBlob: () => null, keepThinking: () => false, log: nullLogger(),
  }).client;
}

const request = (input: Request['input']): Request => ({ model: 'astrbot', input } as Request);

describe('AstrBot provider', () => {
  it('declares bridge protocol v5', () => {
    expect(ASTRBOT.describe?.protocols).toEqual(['astrbot-bridge-v5']);
  });

  it('returns the shared bridge reply and keeps the endpoint model fixed', async () => {
    const fake = await bridge((_method, _path, body) => {
      const payload = JSON.parse(body);
      return { data: { replies: payload.events.map((event: { id: string; message: string }) => ({ id: event.id, blocks: textBlocks(event.message === 'current' ? 'reply' : 'ignored') })) } };
    });
    const client = provider(fake.url);
    const models = await ASTRBOT.create('desktop', { kind: ASTRBOT.id, baseUrl: fake.url, spec: { model: 'astrbot' } } as LLMProviderEntry, {
      stateDir: '.', secret: () => 'token', readBlob: () => null, keepThinking: () => false, log: nullLogger(),
    }).listModels!();
    const generated = await client.respond(request([
      { type: 'message', role: 'user', content: 'old' },
      { type: 'message', role: 'assistant', content: 'older answer' },
      { type: 'message', role: 'user', content: 'current' },
      { type: 'message', role: 'user', content: '[system] 1 new event, 2026-11-27 Fri 19:42.' },
    ]));
    expect(models.map((model) => model.id)).toEqual(['astrbot']);
    expect(ASTRBOT.normalize!({ kind: ASTRBOT.id, baseUrl: fake.url, spec: { model: 'changed', thinking: false } }).spec?.model).toBe('astrbot');
    expect(generated.response.model).toBe('astrbot');
    expect(generated.response.output[0]).toMatchObject({ role: 'assistant', content: [{ type: 'output_text', text: 'reply' }] });
    expect(generated.attempts).toHaveLength(1);
    expect(generated.attempts[0]).toMatchObject({ outcome: 'completed', purpose: 'generation', meters: { input: null, output: null, total: null } });
    expect(fake.seen).toEqual(['POST /v1/chat {"events":[{"id":"event-1","kind":"typed","message":"current"}],"context":[]}']);
  });

  it('delivers bridge text through pet_say and does not repeat it after the tool runs', async () => {
    const fake = await bridge((_method, _path, body) => ({ data: { replies: JSON.parse(body).events.map((event: { id: string }) => ({ id: event.id, blocks: textBlocks('你好呀') })) } }));
    const client = provider(fake.url);
    const tools = [{ type: 'function', name: 'pet_say', description: 'Speak in a bubble', parameters: { type: 'object', properties: { script: { type: 'string' } }, required: ['script'] } }];
    const frame = [
      { type: 'function_call' as const, id: 'evf_1', call_id: 'evf_1', name: 'external_event_frame', arguments: '{}', status: 'completed' as const },
      { type: 'function_call_output' as const, id: 'fco_1', call_id: 'evf_1', output: '[1 new event]\n[typed] 小明:say this', status: 'completed' as const },
    ];
    const first = await client.respond({ model: 'astrbot', input: frame, tools } as Request);
    expect(first.response.output).toMatchObject([{ type: 'function_call', name: 'pet_say', arguments: '{"script":"你好呀"}', status: 'completed' }]);

    const next = await client.respond({ model: 'astrbot', tools, input: [
      ...frame,
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'pet_say', arguments: '{"script":"你好呀"}', status: 'completed' },
      { type: 'function_call_output', id: 'fco_1', call_id: 'call_1', output: 'shown', status: 'completed' },
    ] } as Request);
    expect(next.response.output).toEqual([]);
    expect(fake.seen).toEqual(['POST /v1/chat {"events":[{"id":"event-1","kind":"typed","message":"say this"}],"context":[]}']);
  });

  it('returns one ordered pet_say call for each delivered event', async () => {
    const fake = await bridge((_method, _path, body) => ({ data: { replies: JSON.parse(body).events.map((event: { id: string; message: string }) => ({ id: event.id, blocks: textBlocks(`答复:${event.message}`) })) } }));
    const client = provider(fake.url);
    const tools = [{ type: 'function', name: 'pet_say', description: 'Speak', parameters: { type: 'object', properties: { script: { type: 'string' } }, required: ['script'] } }];
    const generated = await client.respond({ model: 'astrbot', tools, input: [
      { type: 'function_call', id: 'evf_1', call_id: 'evf_1', name: 'external_event_frame', arguments: '{}', status: 'completed' },
      { type: 'function_call_output', id: 'fco_1', call_id: 'evf_1', output: '[2 new events]\n[typed] A:第一条\n[voice] B:第二条', status: 'completed' },
    ] } as Request);
    expect(generated.response.output).toMatchObject([
      { type: 'function_call', name: 'pet_say', arguments: '{"script":"答复:第一条"}' },
      { type: 'function_call', name: 'pet_say', arguments: '{"script":"答复:第二条"}' },
    ]);
  });

  it('keeps separate text and Emoji blocks in pet_say content order', async () => {
    const fake = await bridge((_method, _path, body) => ({ data: { replies: JSON.parse(body).events.map((event: { id: string }) => ({
      id: event.id, blocks: [{ type: 'text', text: '你好' }, { type: 'text', text: '😮' }, { type: 'text', text: '呀' }],
    })) } }));
    const tools = [{ type: 'function', name: 'pet_say', description: 'Speak', parameters: { type: 'object', properties: { script: { type: 'string' } }, required: ['script'] } }];
    const generated = await provider(fake.url).respond({ model: 'astrbot', tools, input: [
      { type: 'function_call', id: 'evf_1', call_id: 'evf_1', name: 'external_event_frame', arguments: '{}', status: 'completed' },
      { type: 'function_call_output', id: 'fco_1', call_id: 'evf_1', output: '[1 new event]\n[typed] A:你好', status: 'completed' },
    ] } as Request);
    const call = generated.response.output[0];
    expect(call?.type).toBe('function_call');
    if (call?.type !== 'function_call') throw new Error('expected pet_say call');
    expect(JSON.parse(call.arguments)).toMatchObject({
      script: '你好😮呀',
      content: [{ type: 'text', text: '你好' }, { type: 'text', text: '😮' }, { type: 'text', text: '呀' }],
    });
  });

  it('does not send context-only input to AstrBot', async () => {
    const fake = await bridge(() => ({ data: {} }));
    const result = await provider(fake.url).respond(request([
      { type: 'message', role: 'user', content: '<system_reminder>现在是 10:30</system_reminder>' },
    ]));
    expect(result.response.output).toEqual([]);
    expect(fake.seen).toEqual([]);
  });

  it('uses health only for a successful diagnostic', async () => {
    const fake = await bridge((_method, _path) => ({ data: { protocolVersion: ASTRBOT_BRIDGE_PROTOCOL_VERSION, pluginVersion: '0.4.0', providerAvailable: true } }));
    const result = await provider(fake.url).respond(request('probe'), { diagnostic: true });
    expect(result.response.status).toBe('completed');
    expect(fake.seen).toEqual(['GET /v1/health ']);
  });

  it('reports an unavailable model provider as a failed diagnostic', async () => {
    const fake = await bridge((_method, _path) => ({ data: { protocolVersion: ASTRBOT_BRIDGE_PROTOCOL_VERSION, pluginVersion: '0.4.0', providerAvailable: false } }));
    await expect(provider(fake.url).respond(request('probe'), { diagnostic: true })).rejects.toThrow(/no available model provider/i);
    expect(fake.seen).toEqual(['GET /v1/health ']);
  });
});
