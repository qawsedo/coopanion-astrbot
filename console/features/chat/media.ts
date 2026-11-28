export type SayMediaBlock =
  | { type: 'text'; text: string; mood?: Record<string, string> }
  | { type: 'image'; ref: string; mime: string; name?: string }
  | { type: 'audio'; ref: string; mime: string; name?: string };

export interface AudioPosition { time: number; playing: boolean }

export interface SayMediaOptions {
  blobUrl: (ref: string) => string;
  textNode: (text: string, mood?: Record<string, string>) => HTMLElement;
  imageNode: (block: Extract<SayMediaBlock, { type: 'image' }>) => HTMLElement;
  voiceLabel: string;
  autoPlayed: Set<string>;
  positions: Map<string, AudioPosition>;
  signal?: AbortSignal;
}

/** Appends the ordered media blocks recorded by the desktop-pet World. */
export function appendSayMedia(doc: Document, parent: HTMLElement, blocks: readonly SayMediaBlock[], options: SayMediaOptions): void {
  for (const block of blocks) {
    if (block.type === 'text') {
      parent.append(options.textNode(block.text, block.mood));
      continue;
    }
    if (block.type === 'image') {
      parent.append(options.imageNode(block));
      continue;
    }

    const player = doc.createElement('audio');
    player.className = 'chat-audio';
    player.controls = true;
    player.preload = 'metadata';
    player.src = options.blobUrl(block.ref);
    player.setAttribute('aria-label', block.name ?? options.voiceLabel);
    const saved = options.positions.get(block.ref);
    player.addEventListener('timeupdate', () => {
      options.positions.set(block.ref, { time: player.currentTime, playing: !player.paused });
    }, { signal: options.signal });
    player.addEventListener('play', () => {
      options.positions.set(block.ref, { time: player.currentTime, playing: true });
    }, { signal: options.signal });
    player.addEventListener('pause', () => {
      options.positions.set(block.ref, { time: player.currentTime, playing: false });
    }, { signal: options.signal });
    if (saved && (saved.time > 0 || saved.playing)) {
      player.addEventListener('loadedmetadata', () => {
        player.currentTime = Math.min(saved.time, Number.isFinite(player.duration) ? player.duration : saved.time);
        if (saved.playing) void player.play().catch(() => {});
      }, { once: true, signal: options.signal });
    } else if (!options.autoPlayed.has(block.ref)) {
      options.autoPlayed.add(block.ref);
      player.addEventListener('canplay', () => { void player.play().catch(() => {}); }, { once: true, signal: options.signal });
    }
    parent.append(player);
  }
}
