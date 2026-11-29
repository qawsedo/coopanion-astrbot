import { randomBytes } from 'node:crypto';

const TTL_MS = 5 * 60_000;
const IMAGE_MAX = 10 * 1024 * 1024;
const AUDIO_MAX = 25 * 1024 * 1024;
const TOTAL_MAX = 64 * 1024 * 1024;
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const AUDIO_MIMES = new Set(['audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/webm', 'audio/mp4']);

interface StoredMedia { bytes: Uint8Array; mime: string; name?: string; expiresAt: number }

export interface AstrBotMediaHandoffOptions {
  clock?: () => number;
  ttlMs?: number;
  maxImageBytes?: number;
  maxAudioBytes?: number;
  maxTotalBytes?: number;
}

export interface ProviderHostResources {
  resource?<T>(key: string, create: () => T): T;
}

export function shareAstrBotMediaResource<T extends ProviderHostResources>(
  host: T,
  handoff: AstrBotMediaHandoff,
  onResource?: (key: string, value: unknown) => void,
): T {
  return {
    ...host,
    resource: <R>(key: string, create: () => R): R => {
      const value = key === 'media-handoff' ? handoff as R : host.resource ? host.resource(key, create) : create();
      onResource?.(key, value);
      return value;
    },
  } as T;
}

export class AstrBotMediaHandoff {
  private readonly items = new Map<string, StoredMedia>();
  private readonly clock: () => number;
  private readonly ttlMs: number;
  private readonly maxImageBytes: number;
  private readonly maxAudioBytes: number;
  private readonly maxTotalBytes: number;

  constructor(options: AstrBotMediaHandoffOptions = {}) {
    this.clock = options.clock ?? Date.now;
    this.ttlMs = options.ttlMs ?? TTL_MS;
    this.maxImageBytes = options.maxImageBytes ?? IMAGE_MAX;
    this.maxAudioBytes = options.maxAudioBytes ?? AUDIO_MAX;
    this.maxTotalBytes = options.maxTotalBytes ?? TOTAL_MAX;
  }

  get size(): number {
    this.cleanup();
    return this.items.size;
  }

  put(bytes: Uint8Array, mime: string, name?: string): string {
    this.cleanup();
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new Error('AstrBot media is empty');
    const image = IMAGE_MIMES.has(mime);
    if (!image && !AUDIO_MIMES.has(mime)) throw new Error(`AstrBot media MIME type is unsupported: ${mime}`);
    const limit = image ? this.maxImageBytes : this.maxAudioBytes;
    if (bytes.length > limit) throw new Error(`AstrBot media exceeds the ${image ? 'image' : 'audio'} size limit`);
    if (!validSignature(mime, bytes)) throw new Error(`AstrBot media signature does not match ${mime}`);
    let used = 0;
    for (const item of this.items.values()) used += item.bytes.length;
    if (used + bytes.length > this.maxTotalBytes) throw new Error('AstrBot media aggregate size limit exceeded');
    const handle = randomBytes(24).toString('base64url');
    this.items.set(handle, { bytes: Uint8Array.from(bytes), mime, ...(name ? { name: name.slice(0, 120) } : {}), expiresAt: this.clock() + this.ttlMs });
    return handle;
  }

  get(handle: string): { bytes: Uint8Array; mime: string; name?: string } | null {
    this.cleanup();
    const item = this.items.get(handle);
    return item ? { bytes: Uint8Array.from(item.bytes), mime: item.mime, ...(item.name ? { name: item.name } : {}) } : null;
  }

  clear(): void {
    this.items.clear();
  }

  private cleanup(): void {
    const now = this.clock();
    for (const [handle, item] of this.items) if (item.expiresAt <= now) this.items.delete(handle);
  }
}

function starts(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte);
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.slice(start, end));
}

function validSignature(mime: string, bytes: Uint8Array): boolean {
  if (mime === 'image/png') return starts(bytes, [137, 80, 78, 71, 13, 10, 26, 10]);
  if (mime === 'image/jpeg') return starts(bytes, [255, 216, 255]);
  if (mime === 'image/gif') return starts(bytes, [71, 73, 70, 56, 55, 97]) || starts(bytes, [71, 73, 70, 56, 57, 97]);
  if (mime === 'image/webp') return starts(bytes, [82, 73, 70, 70]) && ascii(bytes, 8, 12) === 'WEBP';
  if (mime === 'audio/wav') return starts(bytes, [82, 73, 70, 70]) && ascii(bytes, 8, 12) === 'WAVE';
  if (mime === 'audio/mpeg') return starts(bytes, [73, 68, 51]) || [251, 243, 242].some((v) => starts(bytes, [255, v]));
  if (mime === 'audio/ogg') return starts(bytes, [79, 103, 103, 83]);
  if (mime === 'audio/webm') return starts(bytes, [26, 69, 223, 163]);
  return mime === 'audio/mp4' && bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp';
}
