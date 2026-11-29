import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Persona } from 'cortico/core/types.ts';
import { AstrBot } from '../core/astrbot-persona.ts';

const dirs: string[] = [];
const memoryDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'astrbot-persona-'));
  dirs.push(dir);
  return join(dir, 'legacy-workspace');
};

afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('AstrBot Persona', () => {
  it('provides Cortico one event session without initializing local Memory', () => {
    const path = memoryDir();
    const persona = new AstrBot({ memoryDir: path });

    expect(persona.memoryDir).toBe(path);
    expect(existsSync(path)).toBe(false);
    expect(persona.declareSessions()).toEqual([
      expect.objectContaining({ persistent: true, receivesEvents: true, tools: expect.any(Function) }),
    ]);
    expect(persona.declareSessions()[0]!.tools()).toEqual([]);
  });

  it('adds no local Persona or Memory content to requests or WebUI', async () => {
    const persona: Persona = new AstrBot({ memoryDir: memoryDir() });

    await expect(persona.systemSegments({ now: new Date(0), timezone: 'UTC', worlds: [] })).resolves.toEqual([]);
    expect(persona.webUi?.('zh')).toBeUndefined();
    expect(persona.promptVarValues).toBeUndefined();
  });

  it('does not persist Persona-owned binary attachments', () => {
    const persona = new AstrBot({ memoryDir: memoryDir() });

    expect(persona.blobs.get('mem:missing')).toBeNull();
    expect(persona.blobs.list()).toEqual([]);
    expect(() => persona.blobs.put('image.png', new Uint8Array([1]), 'image/png')).toThrow(/persistent Memory/i);
  });
});
