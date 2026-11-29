import type { Request } from 'cortico/protocol/open-responses/index.ts';

export const ASTRBOT_BRIDGE_PROTOCOL_VERSION = 5;
export const ASTRBOT_BRIDGE_CLIENT_RESOURCE = 'astrbot-bridge-client';

export class BridgeError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'BridgeError';
  }
}

interface HealthReply { protocolVersion?: number; pluginVersion?: string; providerAvailable?: boolean }
type BridgeBlock = { type: 'text'; text: string } | { type: 'image' | 'audio'; attachmentId: string; mimeType: string; name?: string };
export type DesktopReplyBlock = { type: 'text'; text: string } | { type: 'image' | 'audio'; handle: string; mimeType: string };
interface ChatReply { replies?: Array<{ id?: string; blocks?: BridgeBlock[] }>; error?: { code?: string; requestId?: string } }
interface MediaReply { attachmentId?: string; mimeType?: string; size?: number }
interface ProactivePollReply { message?: { id?: string; blocks?: unknown[] } | null }
interface ProactiveAckReply { acknowledged?: boolean }
export interface MediaHandoff { put(bytes: Uint8Array, mime: string, name?: string): string }

export interface DesktopEvent { id: string; kind: 'typed' | 'voice' | 'touch'; message: string; count?: number; attachments?: Array<{ attachmentId: string; mimeType: string }> }
export interface DesktopChatPayload { events: DesktopEvent[]; context: string[] }

const IMAGE_LIMIT = 10 * 1024 * 1024;
const AUDIO_LIMIT = 25 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const AUDIO_TYPES = new Set(['audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/webm', 'audio/mp4']);

interface InlineImage { mimeType: string; bytes: Uint8Array }

function imageParts(request: Request): InlineImage[] {
  if (typeof request.input === 'string') return [];
  const items = request.input ?? [];
  let lastAssistant = -1;
  items.forEach((item, index) => { if (item.type === 'message' && item.role === 'assistant') lastAssistant = index; });
  return items.slice(lastAssistant + 1).flatMap((item) => {
    if (item.type !== 'message' || item.role !== 'user' || typeof item.content === 'string') return [];
    return item.content.flatMap((part) => {
      if (part.type !== 'input_image') return [];
      const value = (part as { image_url?: unknown }).image_url;
      if (typeof value !== 'string') throw new Error('AstrBot accepts inline PNG, JPEG, GIF, or WebP images only');
      const match = value.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/i);
      if (!match || !IMAGE_TYPES.has(match[1]!.toLowerCase())) throw new Error('AstrBot accepts inline PNG, JPEG, GIF, or WebP images only');
      const bytes = Buffer.from(match[2]!, 'base64');
      if (!bytes.length || bytes.length > IMAGE_LIMIT) throw new Error('AstrBot image exceeds the 10 MiB limit or is empty');
      return [{ mimeType: match[1]!.toLowerCase(), bytes }];
    });
  });
}

function userTexts(request: Request): string[] {
  const items = typeof request.input === 'string'
    ? [{ type: 'message', role: 'user', content: request.input } as const]
    : [...(request.input ?? [])];
  let lastAssistant = -1;
  items.forEach((item, index) => { if (item.type === 'message' && item.role === 'assistant') lastAssistant = index; });
  return items.slice(lastAssistant + 1).flatMap((item) => {
    if (item.type !== 'message' || item.role !== 'user') return [];
    if (typeof item.content === 'string') return [item.content];
    return [item.content.map((part) => part.type === 'input_text' ? part.text : '').join('')];
  });
}

function frameText(request: Request): string | null {
  if (typeof request.input === 'string') return null;
  const items = request.input ?? [];
  const frame = [...items].reverse().find((item) => item.type === 'function_call' && item.name === 'external_event_frame');
  if (!frame || frame.type !== 'function_call') return null;
  const result = items.find((item) => item.type === 'function_call_output' && item.call_id === frame.call_id);
  if (!result || result.type !== 'function_call_output' || typeof result.output !== 'string')
    throw new Error('AstrBot could not decode the current external event frame');
  return result.output.replace(/^\[\d+ new events?\]\s*\r?\n?/i, '');
}

function reminderContext(texts: string[]): string[] {
  return texts.flatMap((text) => [...text.matchAll(/<system_reminder>([\s\S]*?)<\/system_reminder>/gi)]
    .map((match) => match[1]!.trim()).filter(Boolean));
}

function withoutReminders(text: string): string {
  const stripped = text.replace(/<system_reminder>[\s\S]*?<\/system_reminder>/gi, '');
  return stripped === text ? text : stripped.trim();
}

function decodeFrame(text: string): DesktopEvent[] {
  const events: DesktopEvent[] = [];
  let current: DesktopEvent | null = null;
  for (const line of text.split(/\r?\n/)) {
    const row = line.replace(/^\[(?:\d{2}:\d{2}|\d{2}-\d{2} [^\]]+ \d{2}:\d{2})\]\s*/, '');
    const marker = row.match(/^\[[^\]]+\]\s*/)?.[0];
    if (!marker) {
      if (current) current.message += `\n${line}`;
      continue;
    }
    const kind = marker.slice(1, marker.indexOf(']'));
    if (kind !== 'typed' && kind !== 'voice' && kind !== 'touch') continue;
    let message = row.slice(marker.length);
    let count: number | undefined;
    if (kind === 'touch') {
      const countMarker = message.match(/^\[count=(\d+)\]\s*/);
      if (!countMarker) throw new Error('AstrBot could not decode a touch count');
      count = Number(countMarker[1]);
      if (!Number.isSafeInteger(count) || count < 1 || count > 1000) throw new Error('AstrBot could not decode a touch count');
      message = message.slice(countMarker[0].length);
    }
    if (kind !== 'touch') {
      const separator = message.indexOf(':');
      if (separator < 0) throw new Error(`AstrBot could not decode a ${kind} event`);
      message = message.slice(separator + 1).replace(/^\s/, '');
    }
    if (!message.trim()) throw new Error(`AstrBot could not decode an empty ${kind} event`);
    current = { id: `event-${events.length + 1}`, kind, message, ...(count === undefined ? {} : { count }) };
    events.push(current);
  }
  for (const event of events) event.message = event.message.replace(/\\(\[(?:typed|voice|touch)\])/gi, '$1');
  return events;
}

export function desktopChatPayload(request: Request, hasImages = false): DesktopChatPayload | null {
  const texts = userTexts(request);
  const context = reminderContext(texts);
  const frame = frameText(request);
  if (frame !== null) return { events: decodeFrame(frame), context };
  const latest = [...texts].reverse().map((text) => ({ content: withoutReminders(text) }))
    .find(({ content }) => content.trim() && !/^\[system\]\s+\d+\s+new event\b/i.test(content.trim()));
  if (!latest) return hasImages ? { events: [{ id: 'event-1', kind: 'typed', message: '' }], context } : context.length ? { events: [], context } : null;
  const events = decodeFrame(latest.content);
  if (events.length) return { events, context };
  return { events: [{ id: 'event-1', kind: 'typed', message: latest.content }], context };
}

export class AstrBotClient {
  private readonly root: string;

  constructor(baseUrl: string, private readonly token: string, private readonly fetcher: typeof fetch = fetch, private readonly handoff: MediaHandoff | null = null) {
    this.root = baseUrl.replace(/\/+$/, '');
  }

  async health(signal?: AbortSignal): Promise<HealthReply> {
    const reply = await this.call<HealthReply>('/health', { method: 'GET', signal });
    if (reply.protocolVersion !== ASTRBOT_BRIDGE_PROTOCOL_VERSION || typeof reply.providerAvailable !== 'boolean')
      throw new BridgeError(502, 'AstrBot bridge returned an invalid health response');
    if (!reply.providerAvailable) throw new BridgeError(503, 'AstrBot has no available model provider');
    return reply;
  }

  async pollProactive(clientId: string, signal?: AbortSignal): Promise<{ id: string; blocks: DesktopReplyBlock[] } | null> {
    try {
      const reply = await this.call<ProactivePollReply>(`/proactive/poll?client_id=${encodeURIComponent(clientId)}`, {
        method: 'GET', signal,
      });
      if (!reply || !Object.hasOwn(reply, 'message')) throw new BridgeError(502, 'AstrBot bridge returned an invalid proactive response');
      if (reply.message === null) return null;
      const message = reply.message;
      if (!message || typeof message.id !== 'string' || !message.id || message.id.length > 64
        || !Array.isArray(message.blocks) || message.blocks.length < 1 || message.blocks.length > 32)
        throw new BridgeError(502, 'AstrBot bridge returned an invalid proactive message');
      const blocks = await Promise.all(message.blocks.map((block) => this.localBlock(block as BridgeBlock, signal)));
      return { id: message.id, blocks };
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      if (error instanceof BridgeError && error.status === 409 && error.message.includes('proactive_disabled')) return null;
      throw error;
    }
  }

  async ackProactive(clientId: string, messageId: string, signal?: AbortSignal): Promise<boolean> {
    const reply = await this.call<ProactiveAckReply>('/proactive/ack', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: clientId, message_id: messageId }), signal,
    });
    if (typeof reply.acknowledged !== 'boolean') throw new BridgeError(502, 'AstrBot bridge returned an invalid proactive acknowledgement');
    return reply.acknowledged;
  }

  async chat(request: Request, signal?: AbortSignal): Promise<Array<{ id: string; blocks: DesktopReplyBlock[] }> | null> {
    const images = imageParts(request);
    const payload = desktopChatPayload(request, images.length > 0);
    if (!payload || payload.events.length === 0) return null;
    if (images.length) {
      const event = [...payload.events].reverse().find((item) => item.kind === 'typed');
      if (!event) throw new Error('AstrBot images require a typed desktop event');
      event.attachments = [];
      for (const image of images) {
        const uploaded = await this.call<MediaReply>('/media', {
          method: 'POST', headers: { 'content-type': image.mimeType }, body: Buffer.from(image.bytes), signal,
        });
        if (typeof uploaded.attachmentId !== 'string' || typeof uploaded.mimeType !== 'string'
          || uploaded.mimeType !== image.mimeType || uploaded.size !== image.bytes.length)
          throw new BridgeError(502, 'AstrBot bridge returned an invalid media upload response');
        event.attachments.push({ attachmentId: uploaded.attachmentId, mimeType: uploaded.mimeType });
      }
    }
    const reply = await this.call<ChatReply>('/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal,
    });
    if (!Array.isArray(reply.replies) || reply.replies.length !== payload.events.length
      || reply.replies.some((item, index) => item.id !== payload.events[index]!.id || !Array.isArray(item.blocks)))
      throw new BridgeError(502, 'AstrBot bridge returned invalid event replies');
    return Promise.all(reply.replies.map(async (item) => ({
      id: item.id!, blocks: await Promise.all(item.blocks!.map((block) => this.localBlock(block, signal))),
    })));
  }

  private async localBlock(value: unknown, signal?: AbortSignal): Promise<DesktopReplyBlock> {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new BridgeError(502, 'AstrBot bridge returned an invalid proactive block');
    const block = value as BridgeBlock;
    if (block.type === 'text') {
      if (typeof block.text !== 'string') throw new BridgeError(502, 'AstrBot bridge returned an invalid text block');
      return block;
    }
    if (block.type !== 'image' && block.type !== 'audio') throw new BridgeError(502, 'AstrBot bridge returned an invalid media block');
    const allowed = block.type === 'image' ? IMAGE_TYPES : AUDIO_TYPES;
    const limit = block.type === 'image' ? IMAGE_LIMIT : AUDIO_LIMIT;
    if (!allowed.has(block.mimeType) || typeof block.attachmentId !== 'string' || !block.attachmentId
      || block.attachmentId.length > 128 || (block.name !== undefined && typeof block.name !== 'string') || !this.handoff)
      throw new BridgeError(502, 'AstrBot media handoff is unavailable or the media descriptor is invalid');
    const response = await this.fetcher(`${this.root}/media/${encodeURIComponent(block.attachmentId)}`, {
      method: 'GET', headers: { authorization: `Bearer ${this.token}` },
      signal: signal ?? AbortSignal.timeout(120_000), redirect: 'error',
    });
    if (!response.ok) throw new BridgeError(response.status, 'AstrBot media download failed');
    const mime = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (mime !== block.mimeType || bytes.length === 0 || bytes.length > limit || !validSignature(block.mimeType, bytes))
      throw new BridgeError(502, 'AstrBot bridge returned invalid media bytes');
    const handle = this.handoff.put(bytes, mime, block.name);
    return { type: block.type, handle, mimeType: mime };
  }

  private async call<T>(path: string, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.root}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${this.token}`, ...init.headers },
        signal: init.signal ?? AbortSignal.timeout(120_000),
        redirect: 'error',
      });
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new BridgeError(0, `AstrBot connection failed: ${message}`);
    }
    const body = await response.text();
    let parsed: unknown;
    try { parsed = body ? JSON.parse(body) : {}; }
    catch { throw new BridgeError(response.status || 502, 'AstrBot bridge returned invalid JSON'); }
    if (!response.ok) {
      const code = (parsed as ChatReply | null)?.error?.code;
      const labels: Record<number, string> = { 401: 'AstrBot token was rejected', 429: 'AstrBot is busy', 503: 'AstrBot model provider is unavailable', 504: 'AstrBot request timed out' };
      throw new BridgeError(response.status, labels[response.status] ?? `AstrBot bridge failed${code ? ` (${code})` : ''}`);
    }
    return parsed as T;
  }
}

function validSignature(mime: string, bytes: Uint8Array): boolean {
  const starts = (...values: number[][]) => values.some((signature) => signature.every((byte, index) => bytes[index] === byte));
  if (mime === 'image/png') return starts([137, 80, 78, 71, 13, 10, 26, 10]);
  if (mime === 'image/jpeg') return starts([255, 216, 255]);
  if (mime === 'image/gif') return starts([71, 73, 70, 56, 55, 97], [71, 73, 70, 56, 57, 97]);
  if (mime === 'image/webp') return starts([82, 73, 70, 70]) && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
  if (mime === 'audio/wav') return starts([82, 73, 70, 70]) && String.fromCharCode(...bytes.slice(8, 12)) === 'WAVE';
  if (mime === 'audio/mpeg') return starts([73, 68, 51], [255, 251], [255, 243], [255, 242]);
  if (mime === 'audio/ogg') return starts([79, 103, 103, 83]);
  if (mime === 'audio/webm') return starts([26, 69, 223, 163]);
  return mime === 'audio/mp4' && bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp';
}
