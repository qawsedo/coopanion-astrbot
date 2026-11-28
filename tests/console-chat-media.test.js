/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest';
import { appendSayMedia } from '../console/features/chat/media.ts';

const options = (overrides = {}) => ({
  blobUrl: (ref) => `/api/blob?handle=${encodeURIComponent(ref)}`,
  textNode: (text) => { const node = document.createElement('div'); node.textContent = text; node.dataset.kind = 'text'; return node; },
  imageNode: (block) => { const node = document.createElement('img'); node.src = `/api/blob?handle=${block.ref}`; node.dataset.kind = 'image'; return node; },
  voiceLabel: 'Voice',
  autoPlayed: new Set(),
  positions: new Map(),
  ...overrides,
});

describe('chat media rendering', () => {
  it('renders text, image and audio in event order with opaque blob URLs', () => {
    const parent = document.createElement('div');
    appendSayMedia(document, parent, [
      { type: 'text', text: 'before 😮' },
      { type: 'image', ref: 'image-handle', mime: 'image/png' },
      { type: 'audio', ref: 'audio-handle', mime: 'audio/wav' },
      { type: 'text', text: 'after' },
    ], options());

    expect([...parent.children].map((node) => node.dataset.kind ?? node.tagName.toLowerCase())).toEqual(['text', 'image', 'audio', 'text']);
    expect(parent.querySelector('img')?.src).toContain('image-handle');
    const player = parent.querySelector('audio');
    expect(player?.src).toContain('audio-handle');
    expect(player?.controls).toBe(true);
    expect(player?.getAttribute('aria-label')).toBe('Voice');
  });

  it('attempts autoplay once and keeps native controls when playback is rejected', async () => {
    const parent = document.createElement('div');
    const state = options();
    appendSayMedia(document, parent, [{ type: 'audio', ref: 'voice', mime: 'audio/mpeg' }], state);
    const player = parent.querySelector('audio');
    const play = vi.fn(() => Promise.reject(new Error('autoplay blocked')));
    Object.defineProperty(player, 'play', { value: play });
    player.dispatchEvent(new Event('canplay'));
    await Promise.resolve();
    expect(play).toHaveBeenCalledOnce();
    expect(player.controls).toBe(true);

    const rerender = document.createElement('div');
    appendSayMedia(document, rerender, [{ type: 'audio', ref: 'voice', mime: 'audio/mpeg' }], state);
    expect(state.autoPlayed.has('voice')).toBe(true);
  });

  it('restores the position and playing state when a live audio node is rebuilt', () => {
    const positions = new Map([['voice', { time: 12, playing: true }]]);
    const parent = document.createElement('div');
    appendSayMedia(document, parent, [{ type: 'audio', ref: 'voice', mime: 'audio/wav' }], options({ positions }));
    const player = parent.querySelector('audio');
    let currentTime = 0;
    Object.defineProperty(player, 'currentTime', { get: () => currentTime, set: (value) => { currentTime = value; } });
    const play = vi.fn(() => Promise.resolve());
    Object.defineProperty(player, 'play', { value: play });
    player.dispatchEvent(new Event('loadedmetadata'));
    expect(player.currentTime).toBe(12);
    expect(play).toHaveBeenCalledOnce();
  });
});
