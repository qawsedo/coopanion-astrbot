import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('AstrBot-owned Persona and Memory startup', () => {
  it('starts with AstrBot unavailable, removes local Memory, and keeps Core data and the Memory page', async () => {
    const root = mkdtempSync(join(tmpdir(), 'coopanion-astrbot-authority-'));
    roots.push(root);
    const home = join(root, 'home');
    const deploy = join(home, 'companion');
    const data = join(deploy, 'data');
    mkdirSync(join(deploy, 'workspace', 'notes'), { recursive: true });
    mkdirSync(join(deploy, 'prompts'), { recursive: true });
    mkdirSync(data, { recursive: true });
    mkdirSync(join(home, 'providers', 'bridge'), { recursive: true });
    writeFileSync(join(deploy, 'deployment.json'), JSON.stringify({ bot: 'cormini' }));
    writeFileSync(join(deploy, 'config.json'), JSON.stringify({
      language: 'zh', activeProvider: 'bridge', paths: { memory: 'workspace', data: 'data' },
      web: { port: 0 }, companion: { telemetry: false, autoUpdate: false },
    }));
    writeFileSync(join(deploy, '.env'), 'BRIDGE_TOKEN=test-token\n');
    writeFileSync(join(home, 'providers', 'bridge', 'config.json'), JSON.stringify({
      kind: 'astrbot', baseUrl: 'http://127.0.0.1:1/v1', secret: 'BRIDGE_TOKEN', spec: { model: 'astrbot' },
    }));
    writeFileSync(join(deploy, 'workspace', 'notes', 'old.md'), 'old local memory');
    writeFileSync(join(deploy, 'prompts', 'ORIENTATION.md'), 'old persona prompt');
    writeFileSync(join(data, 'preserved.jsonl'), 'runtime record\n');

    const child = spawn(process.execPath, ['--import', 'tsx', join(repo, 'core', 'boot.ts')], {
      cwd: repo,
      env: { ...process.env, CORTICO_HOME: home, CORTICO_EXTENSIONS_DIR: join(data, 'extensions'), COOPANION_SYSTEM_LANGUAGE: 'zh' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (chunk) => { stdout += chunk; });
    child.stderr!.on('data', (chunk) => { stderr += chunk; });
    const messages: Array<Record<string, unknown>> = [];
    child.on('message', (message) => messages.push(message as Record<string, unknown>));
    const timeout = setTimeout(() => child.kill('SIGKILL'), 30_000);
    try {
      await new Promise<void>((resolve, reject) => {
        const ready = (message: Record<string, unknown>) => {
          if (message.type === 'companion:ready') { child.off('message', ready); resolve(); }
        };
        child.on('message', ready);
        child.once('exit', (code) => reject(new Error(`Core exited before ready (${code})\n${stderr}\n${stdout}`)));
      });
      const ready = messages.find((message) => message.type === 'companion:ready')!;
      const manifestResponse = await fetch(`http://127.0.0.1:${ready.port}/api/webui/manifest`);
      const manifest = await manifestResponse.json() as { providers?: Array<{ id?: string }> };
      child.send({ type: 'companion:shutdown' });
      const [code] = await once(child, 'exit') as [number | null];

      expect(code, stderr).toBe(0);
      expect(messages.some((message) => message.type === 'companion:ready')).toBe(true);
      expect(existsSync(join(deploy, 'workspace'))).toBe(false);
      expect(existsSync(join(deploy, 'prompts', 'ORIENTATION.md'))).toBe(false);
      expect(readFileSync(join(data, 'preserved.jsonl'), 'utf8')).toBe('runtime record\n');
      expect(manifest.providers?.some((page) => page.id === 'memory:astrbot')).toBe(true);
    } finally {
      clearTimeout(timeout);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  });
});
