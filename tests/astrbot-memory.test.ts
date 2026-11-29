import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { AstrBotMemoryClient, AstrBotMemoryError, createAstrBotMemoryPage } from '../core/astrbot-memory.ts';

const servers: Server[] = [];

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ server: Server; url: string }> {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected an IP socket');
  return { server, url: `http://127.0.0.1:${address.port}/memory/v1` };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe('AstrBotMemoryClient', () => {
  it('registers an independent memory page and reports an unconfigured token without a request', async () => {
    let readCount = 0;
    const page = createAstrBotMemoryPage(() => { readCount += 1; return ''; }, 'zh');

    expect(page.id).toBe('memory:astrbot');
    expect(page.kind).toBe('memory');
    expect(page.label).toBe('AstrBot 记忆');
    await expect(page.invoke('dashboard', 'overview', [])).resolves.toEqual({ status: 'not_configured' });
    expect(readCount).toBe(1);
    await expect(page.invoke('dashboard', 'delete', [])).resolves.toEqual({ status: 'error', code: 'unsupported_read' });
  });

  it('accepts a null cursor for the first page', async () => {
    const page = createAstrBotMemoryPage(() => '', 'zh');

    await expect(page.invoke('dashboard', 'memories', [{ limit: 20, cursor: null }])).resolves.toEqual({ status: 'not_configured' });
  });

  it('sends a bearer request and preserves response and query fields', async () => {
    const { url } = await listen((req, res) => {
      expect(req.headers.authorization).toBe('Bearer secret-value');
      expect(req.url).toBe('/memory/v1/memories?limit=25&cursor=next-token&keyword=family');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items: [{ id: 'm1' }], nextCursor: null, total: 1 }));
    });
    const client = new AstrBotMemoryClient(url, 'secret-value');

    await expect(client.read('memories', { limit: 25, cursor: 'next-token', keyword: 'family' })).resolves.toEqual({
      items: [{ id: 'm1' }], nextCursor: null, total: 1,
    });
  });

  it('turns unauthorized responses into a safe error without exposing the token', async () => {
    const { url } = await listen((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'unauthorized' }, leaked: 'secret-value' }));
    });
    const client = new AstrBotMemoryClient(url, 'secret-value');

    await expect(client.read('overview')).rejects.toMatchObject({ name: 'AstrBotMemoryError', code: 'unauthorized' });
    await expect(client.read('overview')).rejects.not.toThrow('secret-value');
  });

  it('rejects invalid route names before sending a request', async () => {
    const { url } = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    const client = new AstrBotMemoryClient(url, 'secret-value');

    await expect(client.read('../secret')).rejects.toMatchObject({ code: 'unsupported_read' });
  });

  it('reports request timeouts without returning transport details', async () => {
    const { url } = await listen(() => {});
    const client = new AstrBotMemoryClient(url, 'secret-value', { timeoutMs: 20 });

    await expect(client.read('overview')).rejects.toBeInstanceOf(AstrBotMemoryError);
    await expect(client.read('overview')).rejects.toMatchObject({ code: 'timeout' });
  });
});
