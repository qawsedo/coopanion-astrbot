import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DesktopReplyBlock } from 'cortico-provider-astrbot';

export interface AstrBotProactiveClient {
  pollProactive(clientId: string, signal?: AbortSignal): Promise<{ id: string; blocks: DesktopReplyBlock[] } | null>;
  ackProactive(clientId: string, messageId: string, signal?: AbortSignal): Promise<boolean>;
}

export interface AstrBotProactiveReceiverOptions {
  client: AstrBotProactiveClient;
  clientId: string;
  display(messageId: string, blocks: DesktopReplyBlock[]): Promise<void>;
  onError?(error: unknown): void;
  idleDelayMs?: number;
  retryDelayMs?: number;
  maxRetryDelayMs?: number;
}

export function getOrCreateAstrBotClientId(path: string): string {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) return readClientId(path);
  const id = randomUUID();
  let fd: number;
  try { fd = openSync(path, 'wx', 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return readClientId(path);
    throw error;
  }
  try {
    writeSync(fd, id, undefined, 'utf8');
  } finally {
    closeSync(fd);
  }
  return id;
}

function readClientId(path: string): string {
  const id = readFileSync(path, 'utf8').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
    throw new Error('AstrBot desktop client ID file is invalid');
  return id;
}

export class AstrBotProactiveReceiver {
  private controller: AbortController | null = null;
  private loop: Promise<void> | null = null;

  constructor(private readonly options: AstrBotProactiveReceiverOptions) {}

  start(): void {
    if (this.loop) return;
    this.controller = new AbortController();
    this.loop = this.run(this.controller.signal);
  }

  async stop(): Promise<void> {
    this.controller?.abort(new DOMException('AstrBot proactive receiver stopped', 'AbortError'));
    await this.loop;
    this.loop = null;
    this.controller = null;
  }

  private async run(signal: AbortSignal): Promise<void> {
    const pollIntervalMs = this.options.idleDelayMs ?? 25_000;
    const maxRetryDelayMs = this.options.maxRetryDelayMs ?? 30_000;
    let retryDelayMs = this.options.retryDelayMs ?? 1_000;
    while (!signal.aborted) {
      try {
        const pollStarted = Date.now();
        const message = await this.options.client.pollProactive(this.options.clientId, signal);
        if (!message) {
          retryDelayMs = this.options.retryDelayMs ?? 1_000;
          await delay(Math.max(0, pollIntervalMs - (Date.now() - pollStarted)), signal);
          continue;
        }
        await this.options.display(message.id, message.blocks);
        if (!await this.options.client.ackProactive(this.options.clientId, message.id, signal))
          throw new Error(`AstrBot proactive message ${message.id} was not acknowledged`);
        retryDelayMs = this.options.retryDelayMs ?? 1_000;
      } catch (error) {
        if (signal.aborted) return;
        this.options.onError?.(error);
        await delay(retryDelayMs, signal);
        retryDelayMs = Math.min(retryDelayMs * 2, maxRetryDelayMs);
      }
    }
  }
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}
