import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESKTOP_PET_DEFAULTS, type DesktopPetConfigSection } from '../src/config.ts';
import { DesktopPetWorld } from '../src/world.ts';
import { SELF_TYPE, chatItem } from '../src/chat.ts';
import { FakeHost } from './helpers/fake-host.ts';
import { FakePage } from './helpers/page.ts';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const done of cleanup.splice(0).reverse()) await done(); });

async function mounted() {
  const cfg = structuredClone(DESKTOP_PET_DEFAULTS) as DesktopPetConfigSection;
  cfg.enabled = true;
  cfg.port = 0;
  cfg.window.enabled = false;
  cfg.asr.enabled = false;
  const dir = mkdtempSync(join(tmpdir(), 'pet-proactive-'));
  const world = new DesktopPetWorld({
    cfg, timezone: 'Asia/Shanghai', persist: () => {},
    runtimesRoot: () => join(dir, 'runtimes'), modelsDir: () => join(dir, 'models'),
    mediaHandoff: { get: (handle) => ({
      bytes: new Uint8Array([1]), mime: handle.startsWith('audio') ? 'audio/wav' : 'image/png',
    }) },
  });
  const host = new FakeHost();
  await world.start(host);
  cleanup.push(async () => { await world.stop(); rmSync(dir, { recursive: true, force: true }); });
  return { world, host, origin: world.petUrl.replace(/\/pet$/, '') };
}

describe('AstrBot proactive desktop messages', () => {
  it('sends audio-only proactive content to the pet page for playback', async () => {
    const { world, host, origin } = await mounted();
    const page = await FakePage.open(origin);
    cleanup.push(() => page.close());

    await (world as DesktopPetWorld & { showExternalMessage(sourceId: string, blocks: unknown[]): Promise<void> })
      .showExternalMessage('astrbot-audio', [
        { type: 'audio', handle: 'audio-1', mimeType: 'audio/wav' },
      ]);

    const message = await page.next((item) => item.t === 'play-audio');
    expect(message.mimeType).toBe('audio/wav');
    const response = await fetch(new URL(message.url as string, origin));
    expect(response.headers.get('content-type')).toBe('audio/wav');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1]));
    page.send({ t: 'audio-ended', resourceId: message.resourceId });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await fetch(new URL(message.url as string, origin))).status).toBe(404);
    expect(host.stored.find((item) => item.type === SELF_TYPE)?.meta).toMatchObject({
      sourceId: 'astrbot-audio', content: [{ type: 'audio', blobIndex: 0, mimeType: 'audio/wav' }],
    });
    expect(host.events).toEqual([]);
  });

  it('shows ordered content and archives it without delivering a model event', async () => {
    const { world, host, origin } = await mounted();
    const page = await FakePage.open(origin);
    cleanup.push(() => page.close());

    await (world as DesktopPetWorld & { showExternalMessage(sourceId: string, blocks: unknown[]): Promise<void> })
      .showExternalMessage('astrbot-1', [
        { type: 'text', text: '先看' }, { type: 'text', text: '😮' },
        { type: 'image', handle: 'image-1', mimeType: 'image/png' },
        { type: 'text', text: '再听' }, { type: 'audio', handle: 'audio-1', mimeType: 'audio/wav' },
      ]);

    expect(await page.next((message) => message.t === 'say')).toMatchObject({
      beats: [{ text: '先看' }, { text: '😮' }, { text: '再听' }],
    });
    const audio = await page.next((message) => message.t === 'play-audio');
    const audioResponse = await fetch(new URL(audio.url as string, origin));
    expect(new Uint8Array(await audioResponse.arrayBuffer())).toEqual(new Uint8Array([1]));
    const event = host.stored.find((item) => item.type === SELF_TYPE)!;
    expect(event.meta).toMatchObject({ sourceId: 'astrbot-1', kind: 'say', content: [
      { type: 'text', text: '先看' }, { type: 'text', text: '😮' },
      { type: 'image', blobIndex: 0, mimeType: 'image/png' },
      { type: 'text', text: '再听' },
      { type: 'audio', blobIndex: 1, mimeType: 'audio/wav' },
    ] });
    expect(chatItem(event)).toMatchObject({ kind: 'say', content: [
      { type: 'text', text: '先看' }, { type: 'text', text: '😮' },
      { type: 'image', mime: 'image/png' },
      { type: 'text', text: '再听' },
      { type: 'audio', mime: 'audio/wav' },
    ] });
    expect(host.events).toEqual([]);
  });

  it('replays a redelivery but stores one history item for its source ID', async () => {
    const { world, host, origin } = await mounted();
    const page = await FakePage.open(origin);
    cleanup.push(() => page.close());
    const receiver = world as DesktopPetWorld & { showExternalMessage(sourceId: string, blocks: unknown[]): Promise<void> };

    await receiver.showExternalMessage('astrbot-2', [{ type: 'text', text: '主动消息' }]);
    await page.next((message) => message.t === 'say');
    await receiver.showExternalMessage('astrbot-2', [{ type: 'text', text: '主动消息' }]);
    await page.next((message) => message.t === 'say');

    expect(host.stored.filter((item) => item.type === SELF_TYPE)).toHaveLength(1);
    expect(host.events).toEqual([]);
  });
});
