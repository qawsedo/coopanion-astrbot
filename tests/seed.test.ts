import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultRegion, endpointName, firstVendor } from 'cortico-provider-coo/src/vendors.ts';
import { CONSOLE } from 'cortico/worlds/console/definition.ts';
import { DEPLOYMENT, seed } from '../core/seed.ts';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;

describe('first-run seed', () => {
  it('creates app configuration and avatar without creating a local Memory workspace', () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-seed-no-memory-'));

    seed(home, 'zh');

    expect(read(join(home, DEPLOYMENT, 'config.json'))).toHaveProperty('language', 'zh');
    expect(readFileSync(join(home, DEPLOYMENT, 'avatar.png')).subarray(1, 4).toString()).toBe('PNG');
    expect(() => readFileSync(join(home, DEPLOYMENT, 'workspace', 'CONSTITUTION.md'))).toThrow();
  });

  it('creates the deployment in its language and the endpoint of the first service without a key', () => {
    for (const language of ['zh', 'en'] as const) {
      const home = mkdtempSync(join(tmpdir(), 'cc-seed-'));
      const vendor = firstVendor(language), endpoint = endpointName(vendor, defaultRegion(language));
      seed(home, language);
      expect(read(join(home, DEPLOYMENT, 'deployment.json'))).toEqual({ bot: 'cormini' });
      expect(read(join(home, DEPLOYMENT, 'config.json'))).toMatchObject({ activeProvider: endpoint, language });
      // the next start, in another system language, leaves a new install's language and computer-use asking as seeded
      seed(home, language === 'zh' ? 'en' : 'zh');
      expect(read(join(home, DEPLOYMENT, 'config.json'))).toMatchObject({ language, worlds: { 'desktop-pet': { cua: { permission: 'ask-once' } } } });
      expect(read(join(home, 'providers', endpoint, 'config.json'))).toMatchObject({ kind: 'coo', secret: vendor.secret, spec: { model: vendor.model } });
      expect(() => readFileSync(join(home, DEPLOYMENT, 'workspace'))).toThrow();
      expect(readFileSync(join(home, DEPLOYMENT, 'avatar.png')).subarray(1, 4).toString()).toBe('PNG');
    }
  });

  it('reads a config.json saved with a UTF-8 byte order mark and CRLF line ends', () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-seed-'));
    mkdirSync(join(home, DEPLOYMENT));
    writeFileSync(join(home, DEPLOYMENT, 'config.json'), `﻿${JSON.stringify({ language: 'ja' }, null, 2).replaceAll('\n', '\r\n')}`);
    seed(home, 'zh');
    expect(read(join(home, DEPLOYMENT, 'config.json'))).toHaveProperty('language', 'ja');
  });

  it('leaves endpoints of the deepseek module as they are on a restart', () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-seed-'));
    seed(home, 'zh');
    const endpoint = join(home, 'providers', 'mine', 'config.json');
    mkdirSync(join(home, 'providers', 'mine'));
    writeFileSync(endpoint, JSON.stringify({ kind: 'deepseek', baseUrl: 'http://x' }));
    seed(home, 'zh');
    expect(read(endpoint)).toEqual({ kind: 'deepseek', baseUrl: 'http://x' });
  });

  it('leaves files the operator already has', () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-seed-'));
    seed(home, 'zh');
    const cfg = join(home, DEPLOYMENT, 'config.json');
    writeFileSync(cfg, JSON.stringify({ displayName: 'mine' }));
    const constitution = join(home, DEPLOYMENT, 'workspace', 'CONSTITUTION.md');
    mkdirSync(join(home, DEPLOYMENT, 'workspace'), { recursive: true });
    writeFileSync(constitution, '# 我自己写的');
    seed(home, 'zh');
    // a config from before new installs got a computer-use `permission` keeps the default it had
    expect(read(cfg)).toEqual({ displayName: 'mine', worlds: { 'desktop-pet': { cua: { permission: 'ask-each-turn' } } } });
    expect(readFileSync(constitution, 'utf8')).toBe('# 我自己写的');
  });

  it('moves computer use from its own World into the desktop pet, whether it was on and how it asks included', () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-seed-'));
    seed(home, 'zh');
    const cfg = join(home, DEPLOYMENT, 'config.json');
    const cua = { enabled: true, permission: 'never-ask', grantMinutes: 90, screenshot: { quality: 60 } };
    writeFileSync(cfg, JSON.stringify({ displayName: 'mine', worlds: { cua, 'desktop-pet': { roam: 'off' } } }));
    seed(home, 'zh');
    expect(read(cfg)).toEqual({ displayName: 'mine', worlds: { 'desktop-pet': { roam: 'off', cua } } });
    // an old config without its asking level keeps the default it had then
    writeFileSync(cfg, JSON.stringify({ worlds: { cua: { enabled: true } } }));
    seed(home, 'zh');
    expect(read(cfg)).toEqual({ worlds: { 'desktop-pet': { cua: { enabled: true, permission: 'ask-each-turn' } } } });
  });

  it('moves the terminal World, its prompt override and the console log level to the names Cortico 0.2.0 gave them', () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-seed-'));
    seed(home, 'zh');
    const deploy = join(home, DEPLOYMENT);
    const cfg = join(deploy, 'config.json');
    const pet = { cua: { permission: 'ask-once' } };
    writeFileSync(cfg, JSON.stringify({ worlds: { terminal: { enabled: true, pin: '123456' }, 'desktop-pet': pet }, logging: { file: 'debug', console: 'warn' } }));
    mkdirSync(join(deploy, 'worlds', 'terminal'), { recursive: true });
    writeFileSync(join(deploy, 'worlds', 'terminal', 'ENV_PROMPT.md'), 'mine');
    seed(home, 'zh');
    expect(read(cfg)).toEqual({ worlds: { 'desktop-pet': pet, [CONSOLE.id]: { enabled: true, pin: '123456' } }, logging: { file: 'debug', stdout: 'warn' } });
    expect(readFileSync(join(deploy, 'worlds', CONSOLE.id, 'ENV_PROMPT.md'), 'utf8')).toBe('mine');
    // a key already under the new name wins over the old one
    writeFileSync(cfg, JSON.stringify({ worlds: { terminal: { enabled: true, pin: '' }, [CONSOLE.id]: { pin: '654321' }, 'desktop-pet': pet }, logging: { console: 'warn', stdout: 'error' } }));
    seed(home, 'zh');
    expect(read(cfg)).toEqual({ worlds: { [CONSOLE.id]: { enabled: true, pin: '654321' }, 'desktop-pet': pet }, logging: { stdout: 'error' } });
  });
});
