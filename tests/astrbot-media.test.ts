import { describe, expect, it } from 'vitest';
import { AstrBotMediaHandoff, shareAstrBotMediaResource } from '../core/astrbot-media.ts';

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
const wav = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 65, 86, 69, 1]);

describe('AstrBot media handoff', () => {
  it('returns the same handoff to the provider resource key and delegates other resources', () => {
    const store = new AstrBotMediaHandoff();
    const unrelated = { value: true };
    const host = shareAstrBotMediaResource({ resource: <T>(_key: string, create: () => T): T => create() }, store);
    expect(host.resource?.('media-handoff', () => null)).toBe(store);
    expect(host.resource?.('other', () => unrelated)).toBe(unrelated);
  });

  it('returns copied bytes and MIME metadata before expiry', () => {
    const store = new AstrBotMediaHandoff();
    const handle = store.put(png, 'image/png', 'reply.png');
    const got = store.get(handle);
    expect(handle).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(got).toMatchObject({ mime: 'image/png', name: 'reply.png' });
    expect(got?.bytes).toEqual(png);
    got!.bytes[8] = 0;
    expect(store.get(handle)?.bytes).toEqual(png);
  });

  it('expires media at the five-minute boundary', () => {
    let now = 0;
    const store = new AstrBotMediaHandoff({ clock: () => now });
    const handle = store.put(wav, 'audio/wav');
    now = 5 * 60_000;
    expect(store.get(handle)).toBeNull();
  });

  it('rejects invalid signatures, unsupported MIME types and per-type size overages', () => {
    const store = new AstrBotMediaHandoff({ maxImageBytes: 8 });
    expect(() => store.put(png, 'image/png')).toThrow(/size/i);
    expect(() => store.put(new Uint8Array([1, 2]), 'image/png')).toThrow(/signature/i);
    expect(() => store.put(png, 'image/bmp')).toThrow(/MIME/i);
  });

  it('enforces the aggregate limit and clears every entry', () => {
    const store = new AstrBotMediaHandoff({ maxTotalBytes: 14 });
    const first = store.put(png, 'image/png');
    expect(() => store.put(wav, 'audio/wav')).toThrow(/aggregate/i);
    store.clear();
    expect(store.get(first)).toBeNull();
    expect(store.size).toBe(0);
  });
});
