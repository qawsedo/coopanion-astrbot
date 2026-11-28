import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderRegistry } from 'cortico/providers/registry.ts';
import { nullLogger } from 'cortico/core/util.ts';
import type { LLMProviderEntry } from 'cortico/core/types.ts';
import { ASTRBOT } from 'cortico-provider-astrbot';
import type { Request } from 'cortico/protocol/open-responses/index.ts';

const servers: Server[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

it('routes a registry request to AstrBot with a structured current event', async () => {
  const captured: unknown[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    captured.push({ method: req.method, path: req.url, token: req.headers.authorization, body: JSON.parse(body) });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ replies: [{ id: 'event-1', blocks: [{ type: 'text', text: 'shared reply' }] }] }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const root = mkdtempSync(join(tmpdir(), 'astrbot-provider-'));
  directories.push(root);
  const name = 'desktop';
  const entry = {
    kind: ASTRBOT.id,
    baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
    secret: 'ASTRBOT_TOKEN', spec: { model: 'astrbot' },
  } as LLMProviderEntry;
  const registry = new ProviderRegistry(() => ({ [name]: entry }), {
    stateRoot: root, readBlob: () => null, keepThinking: () => false, log: nullLogger(),
  }, [ASTRBOT], { ASTRBOT_TOKEN: 'private-token' });
  const request = {
    model: 'astrbot', instructions: 'local system instructions',
    input: [
      { type: 'message', role: 'user', content: 'old user entry' },
      { type: 'message', role: 'assistant', content: 'old assistant entry' },
      { type: 'message', role: 'user', content: 'current user entry' },
    ],
  } as Request;
  const result = await registry.bind(name).respond(request);
  expect(result.response.output[0]).toMatchObject({ content: [{ text: 'shared reply' }] });
  expect(captured).toEqual([{
    method: 'POST', path: '/v1/chat', token: 'Bearer private-token', body: { events: [{ id: 'event-1', kind: 'typed', message: 'current user entry' }], context: [] },
  }]);
});
