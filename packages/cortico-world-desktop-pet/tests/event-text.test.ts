import { describe, expect, it } from 'vitest';
import { escapeDesktopMessage } from '../src/event-text.ts';

describe('escapeDesktopMessage', () => {
  it('escapes event markers in user-authored text while preserving other text', () => {
    expect(escapeDesktopMessage('hello [typed] and [touch]')).toBe('hello \\[typed] and \\[touch]');
  });
});
