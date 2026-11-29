import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getOrCreateAstrBotClientId, AstrBotProactiveReceiver } from '../core/astrbot-proactive.ts';
import { AstrBotMediaHandoff, shareAstrBotMediaResource } from '../core/astrbot-media.ts';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const id = '550e8400-e29b-41d4-a716-446655440001';
const message = { id: 'message-1', blocks: [{ type: 'text' as const, text: '主动消息' }] };

function tempFile() {
  const root = mkdtempSync(join(tmpdir(), 'astrbot-proactive-'));
  roots.push(root);
  return join(root, 'client-id');
}

describe('AstrBot proactive receiver', () => {
  it('captures the same named ProviderHost client resource used by chat', () => {
    const resources = new Map<string, unknown>();
    const host = {
      resource<T>(key: string, create: () => T): T {
        if (!resources.has(key)) resources.set(key, create());
        return resources.get(key) as T;
      },
    };
    const client = { marker: 'shared-client' };
    let captured: unknown;
    const shared = shareAstrBotMediaResource(host, new AstrBotMediaHandoff(), (key, value) => {
      if (key === 'astrbot-bridge-client') captured = value;
    });

    const first = shared.resource('astrbot-bridge-client', () => client);
    const second = shared.resource('astrbot-bridge-client', () => ({ marker: 'unused' }));

    expect(first).toBe(client);
    expect(second).toBe(client);
    expect(captured).toBe(client);
  });

  it('creates and reuses the installation client ID', () => {
    const path = tempFile();
    const first = getOrCreateAstrBotClientId(path);
    expect(first).toMatch(/^[0-9a-f-]{36}$/i);
    expect(getOrCreateAstrBotClientId(path)).toBe(first);
    expect(readFileSync(path, 'utf8')).toBe(first);
  });

  it('displays a message before acknowledging it', async () => {
    const order: string[] = [];
    let polls = 0;
    const receiver = new AstrBotProactiveReceiver({
      client: {
        pollProactive: async () => polls++ === 0 ? message : null,
        ackProactive: async (_clientId, messageId) => { order.push(`ack:${messageId}`); return true; },
      },
      clientId: id,
      display: async (messageId) => { order.push(`display:${messageId}`); },
      idleDelayMs: 5,
    });
    receiver.start();
    await expect.poll(() => order.length).toBe(2);
    await receiver.stop();
    expect(order).toEqual(['display:message-1', 'ack:message-1']);
  });

  it('does not acknowledge a failed display and retries the same message', async () => {
    const acked: string[] = [];
    let displays = 0;
    let polls = 0;
    const receiver = new AstrBotProactiveReceiver({
      client: {
        pollProactive: async () => polls++ < 2 ? message : null,
        ackProactive: async (_clientId, messageId) => { acked.push(messageId); return true; },
      },
      clientId: id,
      display: async () => { if (displays++ === 0) throw new Error('page disconnected'); },
      idleDelayMs: 1,
      retryDelayMs: 1,
      maxRetryDelayMs: 2,
    });
    receiver.start();
    await expect.poll(() => acked.length).toBe(1);
    await receiver.stop();
    expect(displays).toBe(2);
    expect(acked).toEqual(['message-1']);
  });

  it('aborts an in-flight poll before stopping', async () => {
    let aborted = false;
    let started!: () => void;
    const requestStarted = new Promise<void>((resolve) => { started = resolve; });
    const receiver = new AstrBotProactiveReceiver({
      client: {
        pollProactive: (_clientId, signal) => new Promise((_, reject) => {
          started();
          signal?.addEventListener('abort', () => { aborted = true; reject(signal.reason); }, { once: true });
        }),
        ackProactive: async () => true,
      },
      clientId: id,
      display: async () => {},
    });
    receiver.start();
    await requestStarted;
    await receiver.stop();
    expect(aborted).toBe(true);
  });
});
